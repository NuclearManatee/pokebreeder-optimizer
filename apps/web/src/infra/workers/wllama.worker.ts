/**
 * Dedicated wllama v4.0 worker (B07a2 D1). Enforces disablePromptCache (cache_prompt=false),
 * enable_thinking=False (chat_template_kwargs), GBNF hook, AbortController, crash-sentinel
 * transitions, WebGPU watchdog, and clearAllCache().
 */

import { Wllama } from '@wllama/wllama';
import wllamaWasmUrl from '@wllama/wllama/esm/wasm/wllama.wasm?url';

import { markCrashed, markLoading, markReady } from '../crashSentinel';
import { createOpfsSeedDeps, GGUF_MAGIC, purgeStaleGgufFiles, SEED_DIR, streamSeed } from '../opfsStreamer';
import { fetchRange, headAsset } from '../r2Client';
import type {
  BrainDownloadParams,
  BrainLoadParams,
  BrainWllamaConfig,
  BrainWorkerToMain,
  MainToBrainWorker,
} from './wllama.protocol';

declare const self: {
  postMessage(message: BrainWorkerToMain): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<MainToBrainWorker>) => void): void;
};

const scope = self as unknown as {
  postMessage(message: BrainWorkerToMain): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<MainToBrainWorker>) => void): void;
};

function ss(): Storage | null {
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    /* ignore */
  }
  return null;
}

function post(message: BrainWorkerToMain): void {
  scope.postMessage(message);
}

const wllama = new Wllama({
  default: wllamaWasmUrl,
});

const abortControllers = new Map<number, AbortController>();
let loaded = false;

// GGUF streaming state (single download at a time, shared by pause/abort).
let downloadController: AbortController | null = null;
const downloadPause = { requested: false };
let downloadGeneration = 0;
// Serializes downloads so a Resume click during an active stream never opens
// two sync access handles on the same .part file.
let downloadChain: Promise<void> = Promise.resolve();

function enqueueDownload(params: BrainDownloadParams): void {
  downloadGeneration += 1;
  const generation = downloadGeneration;
  downloadChain = downloadChain
    .then(() => (generation === downloadGeneration ? handleDownload(params) : undefined))
    .catch(() => {});
}

async function sha256Hasher() {
  const { createSHA256 } = await import('hash-wasm');
  const hasher = await createSHA256();
  return {
    update: (data: Uint8Array) => hasher.update(data),
    digest: () => hasher.digest('hex'),
  };
}

async function opsRoot(): Promise<FileSystemDirectoryHandle> {
  const storage = (navigator as unknown as { storage?: StorageManager }).storage;
  if (!storage?.getDirectory) throw new Error('OPFS unavailable in worker');
  return storage.getDirectory();
}

/** Reads the committed `.ready` GGUF from OPFS (never re-fetches it). */
async function openModelFile(filename: string): Promise<File> {
  const root = await opsRoot();
  const seedDir = await root.getDirectoryHandle(SEED_DIR, { create: false });
  const handle = await seedDir.getFileHandle(filename);
  return handle.getFile();
}

async function loadModelFromBlob(blob: Blob, config: BrainWllamaConfig): Promise<void> {
  if (loaded) {
    try {
      await wllama.exit();
    } catch {
      /* ignore */
    }
    loaded = false;
  }
  await wllama.loadModel([blob], {
    n_ctx: config.n_ctx,
    n_batch: config.n_batch,
    n_threads: config.n_threads,
    cache_type_k: config.kvCacheType,
    cache_type_v: config.kvCacheType,
  });
  loaded = true;
}

/** Shared sentinel + watchdog wrapper around a real model load. */
async function bootModel(load: () => Promise<void>, watchdogMs = 30_000): Promise<void> {
  markLoading(ss());
  post({ type: 'sentinel', state: 'loading' });
  let timedOut = false;
  const watchdogTimer = setTimeout(() => {
    timedOut = true;
    // domain-infra-wasm-r2 §3.1/§4: a stalled GPU/WASM load is terminal, not a warning.
    void wllama.exit().catch(() => {});
    loaded = false;
    post({ type: 'sentinel', state: 'crashed' });
    post({ type: 'error', code: 'WASM_TRAP', message: 'WebGPU/WASM watchdog timeout' });
  }, watchdogMs);
  try {
    await load();
    clearTimeout(watchdogTimer);
    if (timedOut) return;
    markReady(ss());
    post({ type: 'sentinel', state: 'ready' });
    post({ type: 'loaded', ok: true });
  } catch (err) {
    clearTimeout(watchdogTimer);
    if (timedOut) return;
    markCrashed(ss());
    post({ type: 'sentinel', state: 'crashed' });
    post({ type: 'loaded', ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Streams the GGUF through opfsStreamer (Range 206 + If-Range, `.part` -> `.ready`,
 * SHA-256 verify) per the recorded B07a2 decision: wllama's CacheManager exposes
 * no resumable `.part` offset, so the explicit streamer owns the download. Once
 * promoted, the OPFS file is loaded directly (no second fetch).
 */
async function handleDownload(params: BrainDownloadParams): Promise<void> {
  downloadController = new AbortController();
  downloadPause.requested = false;
  try {
    const root = await opsRoot();
    // Model switch GC: purge stale GGUF hashes before streaming the target tier.
    try {
      const seedDir = await root.getDirectoryHandle(SEED_DIR, { create: true });
      await purgeStaleGgufFiles(seedDir, params.filename);
    } catch {
      // No seed directory yet: nothing stale to purge.
    }

    // Already committed in OPFS for this tier: reuse it instead of re-streaming
    // (tier switch on identical weights, or a reload). Size + magic are cheap
    // guards against a stale file under the same name.
    try {
      const cached = await openModelFile(params.filename);
      if (cached.size !== params.sizeBytes) throw new Error('Cached GGUF size mismatch');
      const magic = new Uint8Array(await cached.slice(0, GGUF_MAGIC.length).arrayBuffer());
      if (GGUF_MAGIC.some((byte, i) => magic[i] !== byte)) throw new Error('Cached GGUF magic mismatch');
      await bootModel(() => loadModelFromBlob(cached, params.config));
      return;
    } catch {
      // Not cached (or stale): stream it below.
    }

    const deps = await createOpfsSeedDeps(root, {
      head: (url) => headAsset(url),
      fetchRange: (url, options) => fetchRange(url, options),
      createSha256: sha256Hasher,
      signal: downloadController.signal,
      pause: downloadPause,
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
    });
    await streamSeed(
      { url: params.modelUrl, filename: params.filename, sizeBytes: params.sizeBytes, sha256: params.sha256 },
      deps,
    );
    const file = await openModelFile(params.filename);
    await bootModel(() => loadModelFromBlob(file, params.config));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: string })?.code ?? 'DOWNLOAD_ERROR';
    post({ type: 'error', code, message });
  } finally {
    downloadController = null;
  }
}

async function handleLoad(params: BrainLoadParams): Promise<void> {
  await bootModel(async () => {
    try {
      const file = await openModelFile(params.filename);
      await loadModelFromBlob(file, params.config);
    } catch {
      // No OPFS copy yet: fall back to the manifest URL (range/cache handled by wllama).
      await wllama.loadModelFromUrl(params.modelUrl, {
        useCache: true,
        parallelDownloads: params.parallelDownloads ?? 1,
        n_threads: params.config.n_threads,
        n_ctx: params.config.n_ctx,
        n_batch: params.config.n_batch,
        cache_type_k: params.config.kvCacheType,
        cache_type_v: params.config.kvCacheType,
      } as never);
      loaded = true;
    }
  });
}

async function handleInfer(msg: Extract<MainToBrainWorker, { type: 'infer' }>): Promise<void> {
  if (!loaded) {
    post({ type: 'error', id: msg.id, code: 'MODEL_NOT_LOADED', message: 'Model not loaded' });
    return;
  }
  const controller = new AbortController();
  abortControllers.set(msg.id, controller);
  const messages = msg.system
    ? [
        { role: 'system' as const, content: msg.system },
        { role: 'user' as const, content: msg.prompt },
      ]
    : [{ role: 'user' as const, content: msg.prompt }];
  const base = {
    messages,
    temperature: msg.temperature ?? 0,
    max_tokens: msg.max_tokens ?? 160,
    grammar: msg.grammar,
    repeat_penalty: msg.repeat_penalty,
    cache_prompt: false,
    chat_template_kwargs: { enable_thinking: false },
    abortSignal: controller.signal,
  };
  try {
    if (msg.stream) {
      let full = '';
      await wllama.createChatCompletion({
        ...base,
        stream: true,
        onData: (chunk: { choices?: Array<{ delta?: { content?: string | null } }> }) => {
          const text = chunk.choices?.[0]?.delta?.content ?? '';
          if (text) {
            full += text;
            post({ type: 'token', id: msg.id, text });
          }
        },
      } as never);
      post({ type: 'done', id: msg.id, text: full });
    } else {
      const result = await wllama.createChatCompletion({ ...base, stream: false } as never);
      const text =
        (result as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0]?.message
          ?.content ?? '';
      post({ type: 'done', id: msg.id, text });
    }
  } catch (err) {
    if (controller.signal.aborted) {
      post({ type: 'error', id: msg.id, code: 'ABORTED', message: 'Aborted' });
    } else {
      post({ type: 'error', id: msg.id, code: 'INFERENCE_ERROR', message: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    abortControllers.delete(msg.id);
  }
}

async function handleClearCache(): Promise<void> {
  try {
    await wllama.cacheManager.clear();
  } catch {
    /* ignore */
  }
  try {
    await wllama.exit();
  } catch {
    /* ignore */
  }
  loaded = false;
  post({ type: 'cleared' });
}

scope.addEventListener('message', (event: MessageEvent<MainToBrainWorker>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'load':
      void handleLoad(msg.params);
      break;
    case 'download':
      enqueueDownload(msg.params);
      break;
    case 'pause':
      downloadPause.requested = true;
      break;
    case 'infer':
      void handleInfer(msg);
      break;
    case 'abort':
      downloadGeneration += 1; // queued resumes after an abort are stale
      downloadController?.abort();
      if (msg.id !== undefined) {
        abortControllers.get(msg.id)?.abort();
      } else {
        for (const c of abortControllers.values()) c.abort();
      }
      break;
    case 'clearCache':
      void handleClearCache();
      break;
    case 'close':
      for (const c of abortControllers.values()) c.abort();
      abortControllers.clear();
      post({ type: 'closed' });
      break;
  }
});