// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import type { BrainExecutionProfile, BootCapabilities } from '../../infra/types';
import type { Manifest } from '../../infra/manifest';
import { preflightBrain } from '../../infra/preflight';
import { BrainStore } from '../../state/brainStore';
import { BrainActivationCard } from './BrainActivationCard';

function caps(): BootCapabilities {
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
    sizeBytes: 534_701_920,
    sha256: seed.repeat(64).slice(0, 64),
    recommendedMinRamMb: 4096,
    targetTier: 'desktop_default' as const,
  };
}

function manifest(): Manifest {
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
        variants: { q4_k_m: variant('plus.gguf', 'b'), q4_k_s: null, q3_k_m: null },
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
            data: { type: 'progress', event: { stage: 'model_streaming', bytesLoaded: 500, bytesTotal: 1000 } },
          })
        );
      }, 0);
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'loaded', ok: true } }));
      }, 1);
    }
  }

  terminate(): void {}
}

function makeStore(options: { worker?: FakeWorker; preflightImpl?: typeof preflightBrain } = {}) {
  const worker = options.worker ?? new FakeWorker();
  const store = new BrainStore({
    workerFactory: () => worker as unknown as Worker,
    preflight: options.preflightImpl ?? (async () => profile()),
    capabilities: caps(),
    manifest: manifest(),
    r2BaseUrl: 'https://r2.test/poke-breeder-test',
    sessionStorage,
    localStorage,
    estimate: async () => ({ quotaBytes: 8_000_000_000, usageBytes: 0 }),
  });
  return { store, worker };
}

async function settle(fn: () => Promise<void>): Promise<void> {
  await act(async () => {
    await fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe('B09a · BrainActivationCard', () => {
  it('renders EJECTED and posts no download until the user boots', async () => {
    const user = userEvent.setup();
    const { store, worker } = makeStore();
    render(<BrainActivationCard store={store} />);

    expect(screen.getByTestId('brain-status').textContent).toBe('EJECTED');
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);

    await user.click(screen.getByTestId('brain-insert'));
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(1);
  });

  it('lays out Options as model choice, explanation, then [ INSERT AND BOOT ]', () => {
    const { store } = makeStore();
    render(<BrainActivationCard store={store} />);

    const group = screen.getByRole('group', { name: 'Brain model tier' });
    const explanation = screen.getByTestId('brain-model-explanation');
    const insert = screen.getByRole('button', { name: '[ INSERT AND BOOT ]' });
    expect(group.compareDocumentPosition(explanation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(explanation.compareDocumentPosition(insert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('[ INSERT & BOOT MODULE ]')).toBeNull();
  });

  it('cold tier selection is local: no download, no purge; INSERT then downloads the chosen model only', async () => {
    const user = userEvent.setup();
    const { store, worker } = makeStore();
    render(<BrainActivationCard store={store} />);

    await user.click(screen.getByTestId('brain-switch-silly'));
    expect(screen.getByTestId('brain-switch-silly').getAttribute('aria-pressed')).toBe('true');
    expect(worker.posted).toHaveLength(0);
    expect(store.getSnapshot().tier).toBe('plus');
    expect(screen.queryByTestId('brain-purge-notice')).toBeNull();

    await user.click(screen.getByTestId('brain-insert'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const downloads = worker.posted.filter((m) => m.type === 'download');
    expect(downloads).toHaveLength(1);
    expect(downloads[0].params.filename).toBe('silly.gguf');
    expect(store.getSnapshot().tier).toBe('silly');
    expect(screen.queryByTestId('brain-purge-notice')).toBeNull();
  });

  it('keeps the same-tier online model: INSERT is disabled and selection never purges it', async () => {
    const user = userEvent.setup();
    const { store, worker } = makeStore();
    await settle(() => store.activate());
    render(<BrainActivationCard store={store} />);

    expect((screen.getByTestId('brain-insert') as HTMLButtonElement).disabled).toBe(true);
    const before = worker.posted.length;
    await user.click(screen.getByTestId('brain-switch-plus'));
    expect(worker.posted.length).toBe(before);
    expect(store.getSnapshot().status).toBe('online');
  });

  it('renders Mobile Guard on SAFE_GUARD with stay/boot-anyway actions', async () => {
    const { store, worker } = makeStore({
      preflightImpl: (async () => profile({ tier: 'SAFE_GUARD', requiresUserOptIn: true })) as typeof preflightBrain,
    });
    await settle(() => store.activate());
    render(<BrainActivationCard store={store} />);

    expect(screen.getByTestId('brain-mobile-guard')).toBeTruthy();
    expect(screen.getByTestId('mobile-guard-stay')).toBeTruthy();
    expect(screen.getByTestId('mobile-guard-boot')).toBeTruthy();
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(0);
  });

  it('shows progress with ABORT and then a RESUMABLE control', async () => {
    const user = userEvent.setup();
    const worker = new FakeWorker();
    worker.autoComplete = false;
    const { store } = makeStore({ worker });

    await settle(() => store.activate());
    act(() => {
      worker.onmessage?.(
        new MessageEvent('message', {
          data: { type: 'progress', event: { stage: 'model_streaming', bytesLoaded: 500, bytesTotal: 1000 } },
        })
      );
    });
    render(<BrainActivationCard store={store} />);

    expect(screen.getByTestId('brain-progress')).toBeTruthy();
    await user.click(screen.getByTestId('brain-abort'));
    expect(worker.posted.some((m) => m.type === 'pause')).toBe(true);
    expect(screen.getByTestId('brain-resume')).toBeTruthy();
  });

  it('keeps the loading bar visible while the model warms up', async () => {
    const worker = new FakeWorker();
    worker.autoComplete = false;
    const { store } = makeStore({ worker });
    await settle(() => store.activate());

    act(() => {
      worker.onmessage?.(new MessageEvent('message', { data: { type: 'sentinel', state: 'loading' } }));
    });
    render(<BrainActivationCard store={store} />);

    expect(screen.getByTestId('brain-status').textContent).toBe('WARMING');
    expect(screen.getByTestId('brain-progress')).toBeTruthy();
  });

  it('replaces a loaded model only on INSERT, with the OPFS purge notice', async () => {
    const user = userEvent.setup();
    const { store, worker } = makeStore();
    await settle(() => store.activate());
    render(<BrainActivationCard store={store} />);
    expect(screen.getByTestId('brain-status').textContent).toBe('ONLINE');

    // Keep the download pending so the purge notice is still on screen.
    worker.autoComplete = false;
    const downloadsBefore = worker.posted.filter((m) => m.type === 'download').length;
    await user.click(screen.getByTestId('brain-switch-silly'));
    expect(screen.queryByTestId('brain-purge-notice')).toBeNull();
    expect(worker.posted.filter((m) => m.type === 'download')).toHaveLength(downloadsBefore);

    await user.click(screen.getByTestId('brain-insert'));
    expect(screen.getByTestId('brain-purge-notice').textContent).toBe('Purging stale OPFS model hash...');
    expect(worker.posted.filter((m) => m.type === 'download').at(-1)?.params.filename).toBe('silly.gguf');
  });
});
