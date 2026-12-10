/**
 * Dedicated wllama v4.0 worker (B07a2 D1). Enforces disablePromptCache (cache_prompt=false),
 * enable_thinking=False (chat_template_kwargs), GBNF hook, AbortController, sentinel
 * transitions, the WebGPU watchdog, and clearAllCache().
 *
 * R2-B07a2-2: every load path is verified against the manifest `sizeBytes`/`sha256`.
 * There is no fallback to unverified URL bytes — the only sources are the verified
 * OPFS `.ready` file and the opfsStreamer stream (which verifies size + GGUF magic +
 * SHA-256 before promoting `.part` to `.ready`).
 *
 * R2-B07a2-3: the dedicated worker has no `sessionStorage`; it only posts `sentinel`
 * transitions and the main thread persists them around the real load.
 */

import {
  Wllama,
  type ChatCompletionChunk,
  type ChatCompletionMessage,
  type ChatCompletionParams,
  type ChatCompletionResponse,
  type LoadModelParams,
  type StreamParams,
} from '@wllama/wllama';
import wllamaWasmUrl from '@wllama/wllama/esm/wasm/wllama.wasm?url';

import { createWebGpuWatchdog, type WebGpuWatchdogOptions } from '../webgpuGuard';
import {
  createOpfsSeedDeps,
  GGUF_MAGIC,
  purgeStaleGgufFiles,
  SEED_DIR,
  streamSeed,
  type Sha256Factory,
  type Sha256Hasher,
  type SeedStreamDeps,
} from '../opfsStreamer';
import { fetchRange, headAsset, type AssetHead } from '../r2Client';
import type {
  BrainDownloadParams,
  BrainLoadParams,
  BrainWorkerScope,
  BrainWorkerToMain,
  MainToBrainWorker,
} from './wllama.protocol';

/** Structural subset of the wllama v4 API the worker uses (typed, no casts). */
export interface WllamaLike {
  loadModel(blobs: Blob[], params?: LoadModelParams): Promise<void>;
  createChatCompletion(options: ChatCompletionParams & { stream?: false }): Promise<ChatCompletionResponse>;
  createChatCompletion(options: ChatCompletionParams & StreamParams<ChatCompletionChunk>): Promise<void>;
  exit(): Promise<void>;
  cacheManager: { clear(): Promise<void> };
}

export interface BrainWorkerDeps {
  post(message: BrainWorkerToMain): void;
  createWllama(): WllamaLike;
  opsRoot(): Promise<FileSystemDirectoryHandle>;
  head?: (url: string) => Promise<AssetHead>;
  fetchRange?: typeof fetchRange;
  streamSeed?: typeof streamSeed;
  createOpfsSeedDeps?: typeof createOpfsSeedDeps;
  createSha256?: Sha256Factory;
  watchdogTimers?: Pick<WebGpuWatchdogOptions, 'setTimeoutFn' | 'clearTimeoutFn'>;
}

export interface BrainWorkerController {
  handleMessage(message: MainToBrainWorker): Promise<void>;
}

async function defaultSha256(): Promise<Sha256Hasher> {
  const { createSHA256 } = await import('hash-wasm');
  const hasher = await createSHA256();
  return {
    update: (data: Uint8Array) => hasher.update(data),
    digest: () => hasher.digest('hex'),
  };
}

/**
 * Verifies model bytes against the manifest entry: exact size, GGUF magic and
 * SHA-256 (R2-B07a2-2). Throws before any `loadModel` call on mismatch.
 */
async function verifyModelFile(file: Blob, expected: Pick<BrainLoadParams, 'sizeBytes' | 'sha256'>, createSha256: Sha256Factory): Promise<void> {
  if (file.size !== expected.sizeBytes) {
    throw new Error(`MODEL_INTEGRITY: size mismatch — expected ${expected.sizeBytes}, got ${file.size}`);
  }
  const head = new Uint8Array(await file.slice(0, GGUF_MAGIC.length).arrayBuffer());
  if (GGUF_MAGIC.some((byte, i) => head[i] !== byte)) {
    throw new Error('MODEL_INTEGRITY: file is not a GGUF (bad magic header)');
  }
  const hasher = await createSha256();
  const chunk = 4 * 1024 * 1024;
  for (let at = 0; at < file.size; at += chunk) {
    const end = Math.min(at + chunk, file.size);
    hasher.update(new Uint8Array(await file.slice(at, end).arrayBuffer()));
  }
  const digest = hasher.digest().toLowerCase();
  if (digest !== expected.sha256.toLowerCase()) {
    throw new Error(`MODEL_INTEGRITY: SHA-256 mismatch — expected ${expected.sha256}, got ${digest}`);
  }
}

export function createBrainWorkerController(deps: BrainWorkerDeps): BrainWorkerController {
  const post = deps.post;
  const head = deps.head ?? headAsset;
  const fetchRangeImpl = deps.fetchRange ?? fetchRange;
  const streamSeedImpl = deps.streamSeed ?? streamSeed;
  const createOpfsSeedDepsImpl = deps.createOpfsSeedDeps ?? createOpfsSeedDeps;
  const createSha256 = deps.createSha256 ?? defaultSha256;

  // R2-B07a2-15: an exited Wllama instance is not reusable — every exit() is
  // followed by a fresh instance from the factory.
  let current: WllamaLike = deps.createWllama();
  let loaded = false;

  // GGUF streaming state (single download at a time, shared by pause/abort).
  let downloadController: AbortController | null = null;
  const downloadPause = { requested: false };
  let downloadGeneration = 0;
  // Serializes downloads so a Resume click during an active stream never opens
  // two sync access handles on the same .part file.
  let downloadChain: Promise<void> = Promise.resolve();

  const abortControllers = new Map<number, AbortController>();

  /** Reads the committed `.ready` GGUF from OPFS (never re-fetches it). */
  async function openModelFile(filename: string): Promise<File> {
    const root = await deps.opsRoot();
    const seedDir = await root.getDirectoryHandle(SEED_DIR, { create: false });
    const handle = await seedDir.getFileHandle(filename);
    return handle.getFile();
  }

  async function loadModelFromBlob(blob: Blob, config: BrainLoadParams['config']): Promise<void> {
    await current.loadModel([blob], {
      n_ctx: config.n_ctx,
      n_batch: config.n_batch,
      n_threads: config.n_threads,
      cache_type_k: config.kvCacheType,
      cache_type_v: config.kvCacheType,
    });
  }

  /** Shared sentinel + watchdog wrapper around a real model load. */
  async function bootModel(load: () => Promise<void>, watchdogMs?: number): Promise<void> {
    post({ type: 'sentinel', state: 'loading' });
    let timedOut = false;
    const watchdog =
      watchdogMs && watchdogMs > 0
        ? createWebGpuWatchdog({
            timeoutMs: watchdogMs,
            setTimeoutFn: deps.watchdogTimers?.setTimeoutFn,
            clearTimeoutFn: deps.watchdogTimers?.clearTimeoutFn,
            onTimeout: () => {
              timedOut = true;
              // domain-infra-wasm-r2 §3.1/§4: a stalled GPU/WASM load is
              // terminal — abort/exit, recreate the instance, and let the
              // main thread blacklist the GPU and recover on CPU WASM.
              void (async () => {
                try {
                  await current.exit();
                } catch {
                  /* ignore */
                }
                current = deps.createWllama();
              })();
              loaded = false;
              post({ type: 'sentinel', state: 'crashed' });
              post({
                type: 'error',
                code: 'GPU_WATCHDOG',
                message: 'WebGPU/WASM watchdog timeout — recovering on CPU WASM',
              });
            },
          })
        : null;
    watchdog?.start();
    try {
      await load();
      watchdog?.cancel();
      if (timedOut) return; // ignore the late result of the aborted load
      loaded = true;
      post({ type: 'sentinel', state: 'ready' });
      post({ type: 'loaded', ok: true });
    } catch (err) {
      watchdog?.cancel();
      if (timedOut) return; // ignore the late failure of the aborted load
      post({ type: 'sentinel', state: 'crashed' });
      post({ type: 'loaded', ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * Verified stream of the GGUF through opfsStreamer (Range 206 + If-Range,
   * `.part` -> `.ready`, size + magic + SHA-256 verification). The streamer
   * owns the download per the recorded B07a2 decision; wllama never fetches
   * the model URL itself, so no unverified bytes can enter `loadModel`.
   */
  async function streamVerifiedModel(params: BrainLoadParams, signal: AbortSignal, pause: { requested: boolean }): Promise<void> {
    const root = await deps.opsRoot();
    // Model switch GC: purge stale GGUF hashes before streaming the target tier.
    try {
      const seedDir = await root.getDirectoryHandle(SEED_DIR, { create: true });
      await purgeStaleGgufFiles(seedDir, params.filename);
    } catch {
      // No seed directory yet: nothing stale to purge.
    }
    const base: Omit<SeedStreamDeps, 'openPart' | 'promote' | 'remove'> = {
      head: (url) => head(url),
      fetchRange: (url, options) => fetchRangeImpl(url, options),
      createSha256,
      signal,
      pause,
      magic: GGUF_MAGIC,
      progress: (state) => {
        post({
          type: 'progress',
          event: {
            stage: 'model_streaming',
            bytesLoaded: state.bytesLoaded,
            bytesTotal: state.bytesTotal,
            message: state.resumedFrom > 0 ? `resumed at ${state.resumedFrom}` : 'streaming',
          },
        });
      },
    };
    const streamDeps = await createOpfsSeedDepsImpl(root, base);
    await streamSeedImpl(
      { url: params.modelUrl, filename: params.filename, sizeBytes: params.sizeBytes, sha256: params.sha256 },
      streamDeps,
    );
  }

  /**
   * The one verified load path, shared by `load` and `download`:
   * a cached `.ready` file is size/magic/SHA verified, otherwise the model is
   * streamed and verified before `loadModel` ever sees the bytes.
   */
  async function loadVerified(params: BrainLoadParams, signal: AbortSignal, pause: { requested: boolean }): Promise<void> {
    let file: File | null = null;
    try {
      const cached = await openModelFile(params.filename);
      await verifyModelFile(cached, params, createSha256);
      file = cached;
    } catch (err) {
      // Missing, stale or corrupt cache: fall through to the verified stream.
      // A verification failure is NOT silent — if the stream cannot supply
      // verified bytes either, the error surfaces below.
      if (err instanceof Error && err.message.startsWith('MODEL_INTEGRITY')) {
        post({ type: 'progress', event: { stage: 'model_streaming', bytesLoaded: 0, bytesTotal: params.sizeBytes, message: `cache rejected: ${err.message}` } });
        // A rejected `.ready` means the cached bytes belong to another artifact
        // (same contract-addressed filename, new weights). Any sibling `.part`
        // may be a mix of both versions, so resuming it would only reproduce the
        // mismatch: purge both and stream cleanly from offset 0.
        try {
          const root = await deps.opsRoot();
          const seedDir = await root.getDirectoryHandle(SEED_DIR, { create: false });
          await purgeStaleGgufFiles(seedDir, '');
        } catch {
          // No seed directory: nothing stale to purge.
        }
      }
      file = null;
    }
    if (!file) {
      await streamVerifiedModel(params, signal, pause);
      file = await openModelFile(params.filename);
      // Defence in depth: the promoted file is re-verified against the manifest.
      await verifyModelFile(file, params, createSha256);
    }
    await loadModelFromBlob(file, params.config);
  }

  async function runModelMessage(params: BrainLoadParams): Promise<void> {
    downloadController = new AbortController();
    downloadPause.requested = false;
    try {
      await bootModel(
        () => loadVerified(params, downloadController!.signal, downloadPause),
        params.watchdogMs,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string })?.code ?? 'DOWNLOAD_ERROR';
      post({ type: 'error', code, message });
    } finally {
      downloadController = null;
    }
  }

  function enqueueDownload(params: BrainDownloadParams): void {
    downloadGeneration += 1;
    const generation = downloadGeneration;
    downloadChain = downloadChain
      .then(() => (generation === downloadGeneration ? runModelMessage(params) : undefined))
      .catch(() => {});
  }

  async function handleInfer(msg: Extract<MainToBrainWorker, { type: 'infer' }>): Promise<void> {
    if (!loaded) {
      post({ type: 'error', id: msg.id, code: 'MODEL_NOT_LOADED', message: 'Model not loaded' });
      return;
    }
    const controller = new AbortController();
    abortControllers.set(msg.id, controller);
    const messages: ChatCompletionMessage[] = msg.system
      ? [
          { role: 'system', content: msg.system },
          { role: 'user', content: msg.prompt },
        ]
      : [{ role: 'user', content: msg.prompt }];
    // wllama v4 ChatCompletionParams: `penalty_repeat` (SamplingParams), not
    // the llama.cpp CLI name. cache_prompt: false is the disablePromptCache
    // invariant and chat_template_kwargs carries enable_thinking=False.
    const base: ChatCompletionParams = {
      messages,
      temperature: msg.temperature ?? 0,
      max_tokens: msg.max_tokens ?? 160,
      grammar: msg.grammar,
      penalty_repeat: msg.repeat_penalty,
      cache_prompt: false,
      chat_template_kwargs: { enable_thinking: false },
      abortSignal: controller.signal,
    };
    try {
      if (msg.stream) {
        let full = '';
        const streamOptions: ChatCompletionParams & StreamParams<ChatCompletionChunk> = {
          ...base,
          stream: true,
          onData: (chunk) => {
            const text = chunk.choices?.[0]?.delta?.content ?? '';
            if (text) {
              full += text;
              post({ type: 'token', id: msg.id, text });
            }
          },
        };
        await current.createChatCompletion(streamOptions);
        post({ type: 'done', id: msg.id, text: full });
      } else {
        const result = await current.createChatCompletion({ ...base, stream: false });
        const text = result.choices[0]?.message?.content ?? '';
        post({ type: 'done', id: msg.id, text });
      }
    } catch (err) {
      if (controller.signal.aborted) {
        post({ type: 'error', id: msg.id, code: 'ABORTED', message: 'Aborted' });
      } else {
        post({
          type: 'error',
          id: msg.id,
          code: 'INFERENCE_ERROR',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      abortControllers.delete(msg.id);
    }
  }

  async function handleClearCache(): Promise<void> {
    try {
      await current.cacheManager.clear();
    } catch {
      /* ignore */
    }
    try {
      await current.exit();
    } catch {
      /* ignore */
    }
    // R2-B07a2-15: never keep using an exited instance.
    current = deps.createWllama();
    loaded = false;
    // R2-B07a2-8: the streamed GGUF `.ready`/`.part` files live in SEED_DIR
    // alongside the RelateDB seed; purge them together with the wllama cache
    // (empty active name => every *.gguf / *.gguf.part goes).
    try {
      const root = await deps.opsRoot();
      const seedDir = await root.getDirectoryHandle(SEED_DIR, { create: false });
      await purgeStaleGgufFiles(seedDir, '');
    } catch {
      // No seed directory: nothing to purge.
    }
    post({ type: 'cleared' });
  }

  return {
    async handleMessage(message: MainToBrainWorker): Promise<void> {
      switch (message.type) {
        case 'load':
          await runModelMessage(message.params);
          break;
        case 'download':
          enqueueDownload(message.params);
          break;
        case 'pause':
          downloadPause.requested = true;
          break;
        case 'infer':
          await handleInfer(message);
          break;
        case 'abort':
          downloadGeneration += 1; // queued resumes after an abort are stale
          downloadController?.abort();
          if (message.id !== undefined) {
            abortControllers.get(message.id)?.abort();
          } else {
            for (const c of abortControllers.values()) c.abort();
          }
          break;
        case 'clearCache':
          await handleClearCache();
          break;
        case 'close':
          for (const c of abortControllers.values()) c.abort();
          abortControllers.clear();
          post({ type: 'closed' });
          break;
      }
    },
  };
}

// Production wiring: a dedicated worker has no `sessionStorage`; sentinel
// transitions are posted to the main thread, which owns the persistence.
// The wiring only runs inside a real worker scope so test/main-thread imports
// of this module never construct the wllama runtime.
function inWorkerScope(): boolean {
  try {
    // `WorkerGlobalScope` is only a global in worker contexts (TS's DOM lib
    // does not declare it, hence the lookup instead of a bare identifier).
    return typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope === 'function';
  } catch {
    return false;
  }
}

if (inWorkerScope()) {
  const scope = self as unknown as BrainWorkerScope;
  const controller = createBrainWorkerController({
    post: (message) => scope.postMessage(message),
    createWllama: () =>
      new Wllama({ default: wllamaWasmUrl }, { parallelDownloads: 1 }) as unknown as WllamaLike,
    opsRoot: async () => {
      const storage = (navigator as unknown as { storage?: StorageManager }).storage;
      if (!storage?.getDirectory) throw new Error('OPFS unavailable in worker');
      return storage.getDirectory();
    },
  });
  scope.addEventListener('message', (event: MessageEvent<MainToBrainWorker>) => {
    void controller.handleMessage(event.data);
  });
}
