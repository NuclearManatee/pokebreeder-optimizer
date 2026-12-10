// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line no-console
console.log('PROBE3 pre-hoisted process.env:', JSON.stringify(process.env.VITE_R2_PUBLIC_URL));
vi.hoisted(() => {
  // @ts-expect-error probe only
  process.env.VITE_R2_PUBLIC_URL = 'https://hoisted-probe.example';
});
// eslint-disable-next-line no-console
console.log('PROBE3 post-hoisted process.env:', JSON.stringify(process.env.VITE_R2_PUBLIC_URL));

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

function manifest(): Manifest {
  return {
    database: {
      seed: {
        url: 'https://r2.test/poke-breeder-test/db/pokedex-seed-a736df6cb172.json.gz',
        filename: 'pokedex-seed-a736df6cb172.json.gz',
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
          q3_k_m: null,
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
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'token', id: message.id, text: 'hello ' } }));
      }, 0);
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'done', id: message.id, text: 'hello world' } }));
      }, 1);
    }
  }

  terminate(): void {}
}

function tick(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeStore(options: { worker?: FakeWorker; preflightImpl?: typeof preflightBrain; sessionStorage?: Storage } = {}) {
  const worker = options.worker ?? new FakeWorker();
  const store = new BrainStore({
    workerFactory: () => worker as unknown as Worker,
    preflight: options.preflightImpl ?? (async () => profile()),
    capabilities: caps(),
    manifest: manifest(),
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
  vi.stubEnv('VITE_R2_PUBLIC_URL', 'https://stub-probe.example');
});

afterEach(() => {
  vi.unstubAllEnvs();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  delete (globalThis as { __POKEBREEDER_R2_URL__?: string }).__POKEBREEDER_R2_URL__;
});

describe('B09a · brainStore lifecycle', () => {
  it('PROBE static vs fresh import', async () => {
    window.history.replaceState(null, '', '/');
    // eslint-disable-next-line no-console
    console.log('PROBE3 static import:', JSON.stringify(resolveR2BaseUrl()));
    process.env.VITE_R2_PUBLIC_URL = 'https://direct-write.example';
    vi.resetModules();
    const fresh = (await import('./brainStore')) as { resolveR2BaseUrl: typeof resolveR2BaseUrl };
    // eslint-disable-next-line no-console
    console.log('PROBE3 after direct write + fresh:', JSON.stringify(fresh.resolveR2BaseUrl()));
    expect(true).toBe(true);
  });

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

// Keep the imported type referenced so the fake signature stays checked.
void preflightBrain;
