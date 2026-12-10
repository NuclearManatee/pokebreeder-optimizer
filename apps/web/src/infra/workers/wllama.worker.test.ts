import { describe, expect, it } from 'vitest';
import { createSHA256 } from 'hash-wasm';

import { GGUF_MAGIC, SEED_DIR, type Sha256Hasher } from '../opfsStreamer';
import type { AssetHead } from '../r2Client';
import type { BrainLoadParams, BrainWorkerToMain, MainToBrainWorker } from './wllama.protocol';
import { createBrainWorkerController, type BrainWorkerDeps, type WllamaLike } from './wllama.worker';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Minimal but real GGUF payload: magic header + deterministic body. */
function buildGgufBytes(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(GGUF_MAGIC, 0);
  for (let i = GGUF_MAGIC.length; i < size; i += 1) bytes[i] = i & 0xff;
  return bytes;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const hasher = await createSHA256();
  hasher.update(bytes);
  return hasher.digest('hex');
}

const sha256Factory = async (): Promise<Sha256Hasher> => {
  const hasher = await createSHA256();
  return { update: (data) => hasher.update(data), digest: () => hasher.digest('hex') };
};

/** Lets assertions observe settled async state without real timers. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await Promise.resolve();
}

function expectInstance(instance: FakeWllama | undefined): FakeWllama {
  if (!instance) throw new Error('no wllama instance was created');
  return instance;
}

function expectPresent<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a recorded value');
  return value;
}

// ---------------------------------------------------------------------------
// In-memory OPFS double
// ---------------------------------------------------------------------------

class FakeSyncAccessHandle {
  constructor(private readonly file: FakeFileHandle) {}
  getSize(): number {
    return this.file.bytes.length;
  }
  read(buffer: ArrayBufferView, options?: { at?: number }): number {
    const at = options?.at ?? 0;
    const target = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const src = this.file.bytes.subarray(at, at + target.length);
    target.set(src);
    return src.length;
  }
  write(buffer: ArrayBufferView, options?: { at?: number }): number {
    const at = options?.at ?? 0;
    const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    if (at + data.length > this.file.bytes.length) {
      const grown = new Uint8Array(at + data.length);
      grown.set(this.file.bytes, 0);
      this.file.bytes = grown;
    }
    this.file.bytes.set(data, at);
    return data.length;
  }
  flush(): void {}
  truncate(size: number): void {
    const next = new Uint8Array(size);
    next.set(this.file.bytes.subarray(0, Math.min(size, this.file.bytes.length)), 0);
    this.file.bytes = next;
  }
  close(): void {}
}

class FakeFileHandle {
  kind = 'file' as const;
  bytes: Uint8Array;
  constructor(
    public name: string,
    bytes: Uint8Array,
    private readonly parent: FakeDirHandle,
  ) {
    this.bytes = bytes;
  }
  async getFile(): Promise<File> {
    return new File([this.bytes.slice()], this.name);
  }
  async createSyncAccessHandle(): Promise<FakeSyncAccessHandle> {
    return new FakeSyncAccessHandle(this);
  }
  async move(newName: string): Promise<void> {
    this.parent.entries.delete(this.name);
    this.name = newName;
    this.parent.entries.set(newName, this);
  }
}

class FakeDirHandle {
  kind = 'directory' as const;
  entries = new Map<string, FakeFileHandle | FakeDirHandle>();

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDirHandle> {
    const existing = this.entries.get(name);
    if (existing instanceof FakeDirHandle) return existing;
    if (options?.create) {
      const dir = new FakeDirHandle();
      this.entries.set(name, dir);
      return dir;
    }
    throw new Error(`NotFoundError: ${name}`);
  }
  async getFileHandle(name: string, options?: { create?: boolean }): Promise<FakeFileHandle> {
    const existing = this.entries.get(name);
    if (existing instanceof FakeFileHandle) return existing;
    if (options?.create) {
      const file = new FakeFileHandle(name, new Uint8Array(0), this);
      this.entries.set(name, file);
      return file;
    }
    throw new Error(`NotFoundError: ${name}`);
  }
  async removeEntry(name: string): Promise<void> {
    this.entries.delete(name);
  }
  async *[Symbol.asyncIterator](): AsyncGenerator<[string, FakeFileHandle | FakeDirHandle]> {
    for (const [name, handle] of [...this.entries]) yield [name, handle];
  }
}

/** Adds a file to a fake directory with real bytes. */
function putFile(dir: FakeDirHandle, name: string, bytes: Uint8Array): void {
  dir.entries.set(name, new FakeFileHandle(name, bytes, dir));
}

// ---------------------------------------------------------------------------
// Fake Wllama
// ---------------------------------------------------------------------------

class FakeWllama {
  readonly loadModelCalls: Blob[][] = [];
  readonly completionCalls: Array<Record<string, unknown>> = [];
  exits = 0;
  cacheManagerClears = 0;
  private loadImpl: () => Promise<void> = async () => {};

  setLoadImpl(impl: () => Promise<void>): void {
    this.loadImpl = impl;
  }

  async loadModel(blobs: Blob[]): Promise<void> {
    this.loadModelCalls.push(blobs);
    await this.loadImpl();
  }
  async createChatCompletion(options: Record<string, unknown>): Promise<unknown> {
    this.completionCalls.push(options);
    if (options.stream === true) return undefined;
    return { choices: [{ message: { content: 'ok' } }] };
  }
  async exit(): Promise<void> {
    this.exits += 1;
  }
  cacheManager = {
    clear: async () => {
      this.cacheManagerClears += 1;
    },
  };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const MODEL_BYTES = buildGgufBytes(64);
const MODEL_SHA = await sha256Hex(MODEL_BYTES);
const MODEL_NAME = 'brain-q4_k_m-000000000000.gguf';

function loadParams(overrides: Partial<BrainLoadParams> = {}): BrainLoadParams {
  return {
    modelUrl: 'https://r2.test/models/brain-q4_k_m.gguf',
    filename: MODEL_NAME,
    sizeBytes: MODEL_BYTES.length,
    sha256: MODEL_SHA,
    config: { n_ctx: 2048, n_batch: 512, n_threads: 4, kvCacheType: 'f16' },
    ...overrides,
  };
}

interface Env {
  root: FakeDirHandle;
  instances: FakeWllama[];
  posted: BrainWorkerToMain[];
  armed: Map<number, () => void>;
  handleMessage(message: MainToBrainWorker): Promise<void>;
  handleLoad(overrides?: Partial<BrainLoadParams>): Promise<void>;
}

function makeEnv(
  depsOverrides: Partial<BrainWorkerDeps> = {},
  loadOverrides: Partial<BrainLoadParams> = {},
): Env {
  const root = new FakeDirHandle();
  const instances: FakeWllama[] = [];
  const posted: BrainWorkerToMain[] = [];
  const armed = new Map<number, () => void>();
  let timerId = 0;

  const deps: BrainWorkerDeps = {
    post: (message) => posted.push(message),
    createWllama: () => {
      const instance = new FakeWllama();
      instances.push(instance);
      return instance as unknown as WllamaLike;
    },
    opsRoot: async () => root as unknown as FileSystemDirectoryHandle,
    head: async (url: string): Promise<AssetHead> => ({
      url,
      etag: '"v1"',
      sizeBytes: MODEL_BYTES.length,
      acceptRangesBytes: true,
    }),
    fetchRange: async (url, { offset }) => ({
      response: new Response(MODEL_BYTES.slice(offset)),
      restarted: false,
    }),
    createSha256: sha256Factory,
    watchdogTimers: {
      setTimeoutFn: (cb, ms) => {
        const id = timerId++;
        armed.set(ms, cb);
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: (id) => {
        armed.delete(id as unknown as number);
      },
    },
    ...depsOverrides,
  };

  const controller = createBrainWorkerController(deps);

  return {
    root,
    instances,
    posted,
    armed,
    handleMessage: async (message) => {
      await controller.handleMessage(message);
    },
    handleLoad: async (overrides = {}) => {
      await controller.handleMessage({ type: 'load', params: { ...loadParams(loadOverrides), ...overrides } });
    },
  };
}

describe('wllama worker controller', () => {
  describe('R2-B07a2-2 · verified model loads', () => {
    it('streams, SHA-verifies and loads the OPFS .ready file (no unverified URL bytes)', async () => {
      const env = makeEnv();
      await env.handleLoad();

      const first = expectInstance(env.instances[0]);
      const loadCalls = first.loadModelCalls;
      expect(loadCalls.length).toBe(1);
      const blob = expectPresent(loadCalls[0])[0]!;
      expect(blob.size).toBe(MODEL_BYTES.length);
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(MODEL_BYTES);
      expect(env.posted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'sentinel', state: 'loading' }),
          expect.objectContaining({ type: 'sentinel', state: 'ready' }),
          expect.objectContaining({ type: 'loaded', ok: true }),
        ]),
      );
    });

    it('reuses an existing verified .ready file without touching the network', async () => {
      const env = makeEnv({
        // Any fetch attempt fails the test: the cached file must be reused.
        head: async () => {
          throw new Error('network must not be used for a verified cache hit');
        },
      });
      const seedDir = await env.root.getDirectoryHandle(SEED_DIR, { create: true });
      putFile(seedDir, MODEL_NAME, MODEL_BYTES);

      await env.handleLoad();

      expect(expectInstance(env.instances[0]).loadModelCalls).toHaveLength(1);
      expect(env.posted.some((m) => m.type === 'loaded' && m.ok)).toBe(true);
    });

    it('verifies cached files larger than one hashing chunk (multi-chunk SHA-256)', async () => {
      const large = buildGgufBytes(4 * 1024 * 1024 + 64);
      const largeSha = await sha256Hex(large);
      const env = makeEnv({
        head: async () => {
          throw new Error('cached file must not touch the network');
        },
      });
      const seedDir = await env.root.getDirectoryHandle(SEED_DIR, { create: true });
      putFile(seedDir, MODEL_NAME, large);

      await env.handleLoad({ sizeBytes: large.length, sha256: largeSha });

      expect(env.posted.some((m) => m.type === 'loaded' && m.ok)).toBe(true);
      expect(expectInstance(env.instances[0]).loadModelCalls).toHaveLength(1);
    });

    it('purges a rejected .ready and its sibling .part before re-streaming clean', async () => {
      const env = makeEnv();
      const seedDir = await env.root.getDirectoryHandle(SEED_DIR, { create: true });
      const corrupt = MODEL_BYTES.slice();
      corrupt[10] = (corrupt[10] ?? 0) ^ 0xff;
      putFile(seedDir, MODEL_NAME, corrupt);
      putFile(seedDir, `${MODEL_NAME}.part`, corrupt.slice(0, 16));

      await env.handleLoad();

      const ready = await seedDir.getFileHandle(MODEL_NAME);
      const bytes = new Uint8Array(await (await ready.getFile()).arrayBuffer());
      expect(bytes).toEqual(MODEL_BYTES);
      await expect(seedDir.getFileHandle(`${MODEL_NAME}.part`)).rejects.toThrow();
      expect(env.posted.some((m) => m.type === 'loaded' && m.ok)).toBe(true);
    });

    it('rejects a corrupt cached .ready file instead of loading unverified bytes', async () => {
      const env = makeEnv({
        // Network is down too: the only safe outcome is a surfaced error.
        head: async () => {
          throw new Error('R2 unreachable');
        },
        fetchRange: async () => {
          throw new Error('R2 unreachable');
        },
      });
      const seedDir = await env.root.getDirectoryHandle(SEED_DIR, { create: true });
      const corrupt = MODEL_BYTES.slice();
      corrupt[10] = (corrupt[10] ?? 0) ^ 0xff;
      putFile(seedDir, MODEL_NAME, corrupt);

      await env.handleLoad();

      expect(env.instances.every((w) => w.loadModelCalls.length === 0)).toBe(true);
      expect(env.posted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'sentinel', state: 'crashed' }),
          expect.objectContaining({ type: 'loaded', ok: false }),
        ]),
      );
    });
  });

  describe('R2-B07a2-4 / R2-DELTA-3 · WebGPU watchdog', () => {
    it('aborts on watchdog timeout, recreates the instance, and ignores late results', async () => {
      const env = makeEnv();
      const first = expectInstance(env.instances[0]);
      let releaseFirst!: () => void;
      const firstLoad = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      first.setLoadImpl(() => firstLoad);

      const running = env.handleLoad({ watchdogMs: 12_000 });
      expect(env.armed.has(12_000)).toBe(true); // domain window: 12–15 s

      env.armed.get(12_000)!(); // watchdog fires mid-load
      await settle();

      expect(first.exits).toBe(1); // in-flight load aborted/exited
      expect(env.instances.length).toBe(2); // instance recreated after exit
      expect(env.posted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'sentinel', state: 'crashed' }),
          expect.objectContaining({ type: 'error', code: 'GPU_WATCHDOG' }),
        ]),
      );

      releaseFirst(); // late result arrives after the watchdog
      await running;
      await settle();

      const lateReady = env.posted.filter(
        (m) => m.type === 'loaded' || (m.type === 'sentinel' && m.state === 'ready'),
      );
      expect(lateReady).toHaveLength(0); // late results ignored

      // Model is not usable after a watchdog abort.
      await env.handleMessage({ type: 'infer', id: 1, prompt: 'hi' });
      expect(env.posted).toContainEqual(expect.objectContaining({ type: 'error', code: 'MODEL_NOT_LOADED' }));
    });

    it('does not arm the watchdog for CPU-only loads (no watchdogMs)', async () => {
      const env = makeEnv();
      await env.handleLoad();
      expect(env.armed.size).toBe(0);
      expect(env.posted.some((m) => m.type === 'loaded' && m.ok)).toBe(true);
    });
  });

  describe('R2-B07a2-8 / R2-B07a2-15 · cache clearing and instance lifecycle', () => {
    it('Clear Brain Cache purges streamed GGUF .ready/.part together with the wllama cache', async () => {
      const env = makeEnv();
      const seedDir = await env.root.getDirectoryHandle(SEED_DIR, { create: true });
      putFile(seedDir, MODEL_NAME, MODEL_BYTES);
      putFile(seedDir, `${MODEL_NAME}.part`, MODEL_BYTES.slice(0, 8));
      putFile(seedDir, 'brain-q3_k_m-oldhash.gguf', MODEL_BYTES);
      putFile(seedDir, 'pokedex-seed-aaaaaaaaaaaa.json.gz', new Uint8Array([1, 2, 3]));

      await env.handleMessage({ type: 'clearCache' });

      await expect(seedDir.getFileHandle(MODEL_NAME)).rejects.toThrow();
      await expect(seedDir.getFileHandle(`${MODEL_NAME}.part`)).rejects.toThrow();
      await expect(seedDir.getFileHandle('brain-q3_k_m-oldhash.gguf')).rejects.toThrow();
      // The RelateDB seed is not part of the Brain cache.
      expect((await seedDir.getFileHandle('pokedex-seed-aaaaaaaaaaaa.json.gz')).bytes.length).toBe(3);

      const instance = expectInstance(env.instances[0]);
      expect(instance.cacheManagerClears).toBe(1);
      expect(instance.exits).toBe(1);
      expect(env.instances.length).toBe(2); // recreated after exit()
      expect(env.posted).toContainEqual({ type: 'cleared' });
    });
  });

  describe('R2-B07a2-13 · typed completion options', () => {
    it('maps repeat_penalty to the wllama v4 penalty_repeat field without casts', async () => {
      const env = makeEnv();
      await env.handleLoad();
      await env.handleMessage({
        type: 'infer',
        id: 7,
        prompt: 'hello',
        repeat_penalty: 1.15,
        temperature: 0.2,
        max_tokens: 32,
      });

      const completions = expectInstance(env.instances[0]).completionCalls;
      expect(completions).toHaveLength(1);
      const options = expectPresent(completions[0]);
      expect(options.penalty_repeat).toBe(1.15);
      expect(options).not.toHaveProperty('repeat_penalty');
      expect(options.cache_prompt).toBe(false);
      expect(options.chat_template_kwargs).toEqual({ enable_thinking: false });
      expect(env.posted).toContainEqual(expect.objectContaining({ type: 'done', id: 7, text: 'ok' }));
    });
  });
});
