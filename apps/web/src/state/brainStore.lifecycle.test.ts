// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BrainExecutionProfile, BootCapabilities } from '../infra/types';
import type { Manifest } from '../infra/manifest';
import { preflightBrain } from '../infra/preflight';
import { BrainStore, resolveR2BaseUrl } from './brainStore';

function caps(overrides: Partial<BootCapabilities> = {}): BootCapabilities {
  return {
    isIOS: false,
    isAndroid: false,
    isSafariDesktop: false,
    isFirefox: false,
    isBrave: false,
    isInAppWebView: false,
    isIframe: false,
    crossOriginIsolated: true,
    hasSharedArrayBuffer: true,
    hasWasmSimd: true,
    deviceMemoryGB: 8,
    hardwareConcurrency: 8,
    connectionHint: { effectiveType: '4g', downlinkMbps: 10, saveData: false },
    previousBrainCrash: false,
    gpuBlacklisted: false,
    hasAudioContext: true,
    hasSpeechSynthesis: true,
    hasSpeechRecognition: false,
    ...overrides,
  };
}

function profile(overrides: Partial<BrainExecutionProfile> = {}): BrainExecutionProfile {
  return {
    tier: 'FULL',
    canRunLocally: true,
    requiresUserOptIn: false,
    optInReasons: [],
    r2Reachable: true,
    supportsRangeResume: true,
    cacheState: 'none',
    resumeOffsetBytes: 0,
    hasEnoughQuota: true,
    modelVariant: 'q4_k_m',
    backend: 'wasm-simd',
    webgpuStatus: 'unavailable',
    wllamaConfig: {
      n_ctx: 2048,
      n_batch: 512,
      n_threads: 4,
      kvCacheType: 'f16',
      disablePromptCache: true,
      enableThinking: false,
    },
    pauseGraphDuringInference: false,
    ...overrides,
  };
}

function variant(filename: string, seed: string) {
  return {
    url: `https://r2.test/poke-breeder-test/models/${filename}`,
    filename,
    quant: 'Q4_K_M' as const,
    sizeBytes: 1000,
    sha256: seed.repeat(64).slice(0, 64),
    recommendedMinRamMb: 4096,
    targetTier: 'desktop_default' as const,
  };
}

function manifest(withQ3 = false): Manifest {
  return {
    database: {
      seed: {
        url: 'https://r2.test/poke-breeder-test/db/pokedex-seed-934a990f8078.json.gz',
        filename: 'pokedex-seed-934a990f8078.json.gz',
        sizeBytes: 100,
        sha256: 'a'.repeat(64),
        compression: 'gzip',
        uncompressedSizeBytes: 200,
        domainPerimeter: 'strict-gen9-scarlet-violet',
      },
    },
    models: {
      silly_brain: {
        display_name: 'Silly',
        base_model: 'Qwen/Qwen3.5-0.8B',
        variants: { q4_k_m: variant('silly.gguf', 'a') },
      },
      brain_plus: {
        display_name: 'Plus',
        base_model: 'Qwen/Qwen3.5-0.8B',
        training_run_id: 'train-20261209T100759Z-pilot',
        eval_id: 'eval-20261209T100759Z-pilot',
        variants: {
          q4_k_m: variant('plus.gguf', 'b'),
          q4_k_s: null,
          q3_k_m: withQ3
            ? {
                ...variant('plus-q3.gguf', 'c'),
                quant: 'Q3_K_M' as const,
                targetTier: 'ios_experimental' as const,
              }
            : null,
        },
      },
    },
  } as unknown as Manifest;
}

class FakeWorker {
  onmessage: ((event: MessageEvent<any>) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  posted: any[] = [];
  autoComplete = true;
  /** R2-DELTA-14: hold infer messages so tests drive completion order manually. */
  deferInfer = false;

  postMessage(message: any): void {
    this.posted.push(message);
    if (message.type === 'download' && this.autoComplete) {
      setTimeout(() => {
        this.onmessage?.(
          new MessageEvent('message', {
            data: {
              type: 'progress',
              event: { stage: 'model_streaming', bytesLoaded: 500, bytesTotal: 1000 },
            },
          })
        );
      }, 0);
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'sentinel', state: 'loading' } }));
      }, 1);
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'sentinel', state: 'ready' } }));
      }, 2);
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'loaded', ok: true } }));
      }, 3);
    } else if (message.type === 'infer') {
      if (this.deferInfer) return;
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'token', id: message.id, text: 'hello ' } }));
      }, 0);
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'done', id: message.id, text: 'hello world' } }));
      }, 1);
    }
  }

  /** Test helper: deliver an arbitrary worker→main message for a given id. */
  emit(data: any): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }

  terminate(): void {}
}

function tick(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeStore(
  options: {
    worker?: FakeWorker;
    preflightImpl?: typeof preflightBrain;
    sessionStorage?: Storage;
    capabilities?: BootCapabilities;
  } = {},
  manifestOptions: { withQ3?: boolean } = {},
) {
  const worker = options.worker ?? new FakeWorker();
  const store = new BrainStore({
    workerFactory: () => worker as unknown as Worker,
    preflight: options.preflightImpl ?? (async () => profile()),
    capabilities: options.capabilities ?? caps(),
    manifest: manifest(manifestOptions.withQ3),
    r2BaseUrl: 'https://r2.test/poke-breeder-test',
    sessionStorage: options.sessionStorage ?? sessionStorage,
    localStorage,
    estimate: async () => ({ quotaBytes: 8_000_000_000, usageBytes: 0 }),
  });
  return { store, worker };
}

beforeEach(() => {
  // Hermeticity (C00 baseline repair): the root-wide vitest run loads the root
  // `.env.local`, which may set VITE_R2_PUBLIC_URL. `resolveR2BaseUrl()` falls
  // back to that value when `?r2=` is invalid, which would break the
  // loopback/lookalike rejection assertions below. Delete the ambient value so
  // every test only sees the resolution paths it exercises. `undefined` deletes
  // the variable (vitest 3); stubbing '' would keep the fallback truthy-empty.
  vi.stubEnv('VITE_R2_PUBLIC_URL', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  delete (globalThis as { __POKEBREEDER_R2_URL__?: string }).__POKEBREEDER_R2_URL__;
});

describe('B09a · brainStore lifecycle', () => {
  it('resolves the ?r2= dev pilot origin', () => {
    window.history.replaceState(null, '', '/?r2=http://127.0.0.1:4174/');
    expect(resolveR2BaseUrl()).toBe('http://127.0.0.1:4174');
  });

  it('accepts localhost and IPv6 loopback', () => {
    window.history.replaceState(null, '', '/?r2=http://localhost:4174');
    expect(resolveR2BaseUrl()).toBe('http://localhost:4174');
    window.history.replaceState(null, '', '/?r2=http://[::1]:4174');
    expect(resolveR2BaseUrl()).toBe('http://[::1]:4174');
  });

  it('rejects non-loopback, non-http and lookalike hosts from the URL', () => {
    for (const value of [
      'https://evil.example',
      'https://127.0.0.1:4174.evil.example',
      'http://a\\@evil.example',
      'javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'ftp://127.0.0.1:4174',
    ]) {
      window.history.replaceState(null, '', `/?r2=${encodeURIComponent(value)}`);
      expect(resolveR2BaseUrl(), value).toBeUndefined();
    }
  });

  it('prefers an explicit dep and the injected runtime override over ?r2=', () => {
    window.history.replaceState(null, '', '/?r2=http://127.0.0.1:4174');
    expect(resolveR2BaseUrl('http://127.0.0.1:9999/')).toBe('http://127.0.0.1:9999');

    (globalThis as { __POKEBREEDER_R2_URL__?: string }).__POKEBREEDER_R2_URL__ = 'https://r2.test/poke-breeder-test/';
    expect(resolveR2BaseUrl()).toBe('https://r2.test/poke-breeder-test');
  });

  it('never touches the worker before activation (lazy 0 MB)', () => {
    let created = 0;
    const worker = new FakeWorker();
    // eslint-disable-next-line no-new
    new BrainStore({
      workerFactory: () => {
        created += 1;
        return worker as unknown as Worker;
      },
      manifest: manifest(),
    });

    expect(created).toBe(0);
    expect(worker.posted).toHaveLength(0);
  });

  it('SAFE_GUARD shows Mobile Guard instead of auto-downloading', async () => {
    const { store, worker } = makeStore({
      preflightImpl: (async () => profile({ tier: 'SAFE_GUARD', requiresUserOptIn: true })) as typeof preflightBrain,
    });

    await store.activate();

    expect(store.getSnapshot().status).toBe('safe-guard');
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);

    store.stayGuided();
    expect(store.getSnapshot().status).toBe('ejected');
  });

  it('Crash-Sentinel blocks auto-load after a previous loading state', async () => {
    sessionStorage.setItem('brain_boot_state', 'loading');
    const { store, worker } = makeStore();

    await store.activate();

    expect(store.getSnapshot().status).toBe('safe-guard');
    expect(store.getSnapshot().previousCrash).toBe(true);
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);
  });

  it('[ BOOT ANYWAY ] proceeds after the sentinel block', async () => {
    sessionStorage.setItem('brain_boot_state', 'loading');
    const { store, worker } = makeStore();

    await store.activate();
    await store.bootAnyway();
    await tick();

    expect(worker.posted.filter((m) => m.type === 'download').length).toBeGreaterThan(0);
  });

  it('activate downloads the active tier, tracks progress and reaches ONLINE', async () => {
    const { store, worker } = makeStore();

    await store.activate();
    await tick();

    const download = worker.posted.find((m) => m.type === 'download');
    expect(download.params.filename).toBe('plus.gguf');
    expect(download.params.config.n_ctx).toBe(2048);
    expect(store.getSnapshot().progress?.bytesLoaded).toBe(500);
    expect(store.getSnapshot().status).toBe('online');
  });

  it('tier switch purges the stale OPFS hash and streams the other tier', async () => {
    const { store, worker } = makeStore();
    await store.activate();
    await tick();

    const switching = store.switchTier('silly');
    expect(store.getSnapshot().notice).toBe('Purging stale OPFS model hash...');
    await switching;
    await tick();

    const downloads = worker.posted.filter((m) => m.type === 'download');
    expect(downloads).toHaveLength(2);
    expect(downloads[1].params.filename).toBe('silly.gguf');
    expect(store.getSnapshot().tier).toBe('silly');
  });

  it('cooperative pause keeps the download resumable', async () => {
    const worker = new FakeWorker();
    worker.autoComplete = false;
    const { store } = makeStore({ worker });

    await store.activate();
    expect(store.getSnapshot().status).toBe('downloading');

    store.pauseDownload();
    expect(worker.posted.some((m) => m.type === 'pause')).toBe(true);
    expect(store.getSnapshot().status).toBe('resumable');
  });

  it('BrainLlmPort streams tokens and returns the final text', async () => {
    const { store } = makeStore();
    await store.activate();
    await tick();

    const tokens: string[] = [];
    const text = await store.createLlmPort().generate({
      system: 'sys',
      prompt: 'user',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
      onToken: (chunk) => tokens.push(chunk),
    });

    expect(text).toBe('hello world');
    expect(tokens).toEqual(['hello ']);
  });

  it('rejects an already-aborted generation without posting infer', async () => {
    const { store, worker } = makeStore();
    await store.activate();
    await tick();
    const controller = new AbortController();
    controller.abort();

    await expect(
      store.createLlmPort().generate({
        system: 'sys',
        prompt: 'user',
        maxTokens: 32,
        temperature: 0,
        disablePromptCache: true,
        enableThinking: false,
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.posted.filter((m) => m.type === 'infer')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// C14 · R2-DELTA-1 / R2-DELTA-2 / R2-DELTA-14
// ---------------------------------------------------------------------------

function safeGuardProfile(): BrainExecutionProfile {
  return profile({
    tier: 'SAFE_GUARD',
    requiresUserOptIn: true,
    optInReasons: ['ios'],
    wllamaConfig: {
      n_ctx: 768,
      n_batch: 128,
      n_threads: 2,
      kvCacheType: 'q8_0',
      disablePromptCache: true,
      enableThinking: false,
    },
  });
}

describe('C14 · R2-DELTA-1 · model variant from the execution profile/tier', () => {
  it('SAFE_GUARD confirmed opt-in downloads Q3_K_M with the documented Q3 config', async () => {
    const { store, worker } = makeStore(
      {
        capabilities: caps({ isIOS: true }),
        preflightImpl: (async () => safeGuardProfile()) as typeof preflightBrain,
      },
      { withQ3: true },
    );

    await store.activate();
    expect(store.getSnapshot().status).toBe('safe-guard');
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);

    await store.bootAnyway();
    await tick();

    const download = worker.posted.find((m) => m.type === 'download');
    expect(download.params.filename).toBe('plus-q3.gguf');
    expect(download.params.config).toMatchObject({
      n_ctx: 768,
      n_threads: 2,
      kvCacheType: 'q8_0',
    });
  });

  it('falls back to Q4_K_M when the manifest carries no Q3_K_M variant', async () => {
    const { store, worker } = makeStore({
      capabilities: caps({ isIOS: true }),
      preflightImpl: (async () => safeGuardProfile()) as typeof preflightBrain,
    });

    await store.activate();
    await store.bootAnyway();
    await tick();

    const download = worker.posted.find((m) => m.type === 'download');
    expect(download.params.filename).toBe('plus.gguf');
  });

  it('never selects Q3_K_M without the confirmed SAFE_GUARD opt-in', async () => {
    const { store, worker } = makeStore({}, { withQ3: true });

    // FULL desktop + bootAnyway (sentinel-style bypass) is NOT the Q3 opt-in.
    await store.activate();
    await store.bootAnyway();
    await tick();

    const download = worker.posted.find((m) => m.type === 'download');
    expect(download.params.filename).toBe('plus.gguf');

    // SAFE_GUARD device without the opt-in never downloads at all.
    const guarded = makeStore(
      {
        capabilities: caps({ isIOS: true }),
        preflightImpl: (async () => safeGuardProfile()) as typeof preflightBrain,
      },
      { withQ3: true },
    );
    await guarded.store.activate();
    expect(guarded.store.getSnapshot().status).toBe('safe-guard');
    expect(guarded.worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);
  });
});

describe('C14 · R2-DELTA-2 · hard resource gates (bootAnyway never bypasses them)', () => {
  it('insufficient quota stops before any download, even through bootAnyway', async () => {
    const { store, worker } = makeStore({
      preflightImpl: (async () =>
        profile({ hasEnoughQuota: false, canRunLocally: false })) as typeof preflightBrain,
    });

    await store.activate();
    await store.bootAnyway();
    await tick();

    expect(store.getSnapshot().status).toBe('error');
    expect(store.getSnapshot().error?.code).toBe('OOM_GUARD');
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);
  });

  it('unknown quota/usage fails conservatively through the real preflight math', async () => {
    const worker = new FakeWorker();
    const store = new BrainStore({
      workerFactory: () => worker as unknown as Worker,
      preflight: preflightBrain, // real implementation, real quota math
      capabilities: caps(),
      manifest: manifest(),
      // No r2BaseUrl ⇒ preflight skips the HEAD probe (no network in tests).
      sessionStorage,
      localStorage,
      estimate: async () => ({ quotaBytes: null, usageBytes: null }),
    });

    await store.activate();
    await store.bootAnyway();

    expect(store.getSnapshot().status).toBe('error');
    expect(store.getSnapshot().error?.code).toBe('OOM_GUARD');
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);
  });

  it('canRunLocally=false (R2 unreachable, nothing cached) stops with an Eyes fallback, even through bootAnyway', async () => {
    const { store, worker } = makeStore({
      preflightImpl: (async () =>
        profile({ hasEnoughQuota: true, canRunLocally: false, r2Reachable: false })) as typeof preflightBrain,
    });

    await store.activate();
    await store.bootAnyway();
    await tick();

    expect(store.getSnapshot().status).toBe('error');
    expect(store.getSnapshot().error?.code).toBe('R2_UNREACHABLE');
    expect(store.getSnapshot().error?.message.toLowerCase()).toContain('eyes');
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);
  });

  it('bootAnyway still bypasses the non-hard SAFE_GUARD/crash-sentinel prompt', async () => {
    sessionStorage.setItem('brain_boot_state', 'loading');
    const { store, worker } = makeStore();

    await store.activate();
    expect(store.getSnapshot().status).toBe('safe-guard');

    await store.bootAnyway();
    await tick();

    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(1);
    expect(store.getSnapshot().status).toBe('online');
  });
});

describe('C14 · R2-DELTA-14 · concurrent inference state', () => {
  it('a first completion does not clear a still-running inference', async () => {
    const worker = new FakeWorker();
    worker.deferInfer = true;
    const { store } = makeStore({ worker });

    const p1 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'one',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
    });
    const p2 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'two',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
    });

    expect(store.getSnapshot().inferring).toBe(true);

    worker.emit({ type: 'done', id: 1, text: 'first' });
    await expect(p1).resolves.toBe('first');
    expect(store.getSnapshot().inferring).toBe(true); // second turn still running

    worker.emit({ type: 'done', id: 2, text: 'second' });
    await expect(p2).resolves.toBe('second');
    expect(store.getSnapshot().inferring).toBe(false);
  });

  it('a first rejection does not clear a still-running inference either', async () => {
    const worker = new FakeWorker();
    worker.deferInfer = true;
    const { store } = makeStore({ worker });

    const p1 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'one',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
    });
    const p2 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'two',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
    });

    worker.emit({ type: 'error', id: 1, code: 'INFERENCE_ERROR', message: 'boom' });
    await expect(p1).rejects.toMatchObject({ message: 'boom' });
    expect(store.getSnapshot().inferring).toBe(true);

    worker.emit({ type: 'done', id: 2, text: 'second' });
    await expect(p2).resolves.toBe('second');
    expect(store.getSnapshot().inferring).toBe(false);
  });

  it('streams tokens per request — concurrent turns never interleave output', async () => {
    const worker = new FakeWorker();
    worker.deferInfer = true;
    const { store } = makeStore({ worker });

    const tokens1: string[] = [];
    const tokens2: string[] = [];
    const p1 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'one',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
      onToken: (chunk) => tokens1.push(chunk),
    });
    const p2 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'two',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
      onToken: (chunk) => tokens2.push(chunk),
    });

    worker.emit({ type: 'token', id: 1, text: 'A1 ' });
    worker.emit({ type: 'token', id: 2, text: 'B1 ' });
    worker.emit({ type: 'token', id: 1, text: 'A2 ' });
    worker.emit({ type: 'token', id: 2, text: 'B2 ' });
    worker.emit({ type: 'done', id: 1, text: 'A1 A2' });
    worker.emit({ type: 'done', id: 2, text: 'B1 B2' });

    await expect(p1).resolves.toBe('A1 A2');
    await expect(p2).resolves.toBe('B1 B2');

    // Each collector saw only its own chunks.
    expect(tokens1).toEqual(['A1 ', 'A2 ']);
    expect(tokens2).toEqual(['B1 ', 'B2 ']);
    // The store-level stream shows the latest request's text, never a mix.
    expect(store.getSnapshot().streamingText).toBe('B1 B2 ');
  });

  it('hardAbort stops every in-flight inference at once', async () => {
    const worker = new FakeWorker();
    worker.deferInfer = true;
    const { store } = makeStore({ worker });

    const p1 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'one',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
    });
    const p2 = store.createLlmPort().generate({
      system: 'sys',
      prompt: 'two',
      maxTokens: 32,
      temperature: 0,
      disablePromptCache: true,
      enableThinking: false,
    });

    store.hardAbort();
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' });
    expect(store.getSnapshot().inferring).toBe(false);
    expect(worker.posted.filter((m) => m.type === 'abort').length).toBeGreaterThanOrEqual(2);
  });
});

// Keep the imported type referenced so the fake signature stays checked.
void preflightBrain;
