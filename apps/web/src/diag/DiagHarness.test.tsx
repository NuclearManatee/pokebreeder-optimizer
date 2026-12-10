// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BootCapabilities, BrainExecutionProfile, EyesPreflightResult } from '../infra/types';
import { UNMOUNT_ACK_TIMEOUT_MS } from './DiagHarness';

vi.mock('../infra/preflight', () => ({
  probeBootCapabilities: vi.fn(async () => CAPS),
  preflightEyes: vi.fn(async () => EYES),
  preflightBrain: vi.fn(),
}));
vi.mock('../infra/webgpuGuard', () => ({
  probeWebGpu: vi.fn(async () => ({ status: 'unavailable' })),
  blacklistGpu: vi.fn((storage?: { setItem(k: string, v: string): void }) => {
    storage?.setItem('pokebreeder_gpu_blacklisted', '1');
  }),
  WEBGPU_WATCHDOG_MS: 15_000,
  WEBGPU_WATCHDOG_MIN_MS: 12_000,
}));
vi.mock('../infra/r2Client', () => ({
  headAsset: vi.fn(async () => ({ url: '', etag: null, sizeBytes: 10, acceptRangesBytes: true })),
}));
vi.mock('../infra/manifest', () => ({ loadManifest: vi.fn(async () => MANIFEST) }));
vi.mock('../infra/opfsStreamer', () => ({ readSeedCacheState: vi.fn() }));

import { readSeedCacheState } from '../infra/opfsStreamer';
import { preflightBrain } from '../infra/preflight';
import { DiagHarness } from './DiagHarness';

const preflightBrainMock = vi.mocked(preflightBrain);

const CAPS: BootCapabilities = {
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
  connectionHint: { effectiveType: null, downlinkMbps: null, saveData: false },
  previousBrainCrash: false,
  gpuBlacklisted: false,
  hasAudioContext: false,
  hasSpeechSynthesis: false,
  hasSpeechRecognition: false,
};

const EYES: EyesPreflightResult = {
  opfsAvailable: true,
  tabLockAcquired: true,
  relateStorageMode: 'opfs',
  quotaBytes: 5_000_000_000,
  usageBytes: 123_456,
  warnings: [],
};

const MANIFEST = {
  database: {
    seed: {
      url: 'https://r2.test/bucket/db/pokedex-seed-bbbbbbbbbbbb.json.gz',
      filename: 'pokedex-seed-bbbbbbbbbbbb.json.gz',
      sizeBytes: 375_268,
      sha256: 'b'.repeat(64),
    },
  },
  models: {
    brain_plus: {
      display_name: 'Brain Plus',
      base_model: 'Qwen/Qwen3.5-0.8B',
      training_run_id: 'run-pilot',
      eval_id: 'eval-pilot',
      variants: {
        q4_k_m: {
          url: 'https://r2.test/models/brain-q4_k_m.gguf',
          filename: 'brain-q4_k_m-cccccccccccc.gguf',
          quant: 'Q4_K_M',
          sizeBytes: 533_000_000,
          sha256: 'c'.repeat(64),
          recommendedMinRamMb: 2048,
          targetTier: 'desktop_default',
        },
        q4_k_s: null,
        q3_k_m: {
          url: 'https://r2.test/models/brain-q3_k_m.gguf',
          filename: 'brain-q3_k_m-dddddddddddd.gguf',
          quant: 'Q3_K_M',
          sizeBytes: 470_000_000,
          sha256: 'd'.repeat(64),
          recommendedMinRamMb: 2048,
          targetTier: 'ios_experimental',
        },
      },
    },
  },
} as never;

const FULL_PROFILE = {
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
} as unknown as BrainExecutionProfile;

const SAFE_GUARD_PROFILE = {
  ...FULL_PROFILE,
  tier: 'SAFE_GUARD',
  requiresUserOptIn: true,
  optInReasons: ['ios'],
  backend: 'wasm-simd',
  wllamaConfig: {
    n_ctx: 768,
    n_batch: 128,
    n_threads: 2,
    kvCacheType: 'q8_0',
    disablePromptCache: true,
    enableThinking: false,
  },
  pauseGraphDuringInference: true,
} as unknown as BrainExecutionProfile;

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  messages: unknown[] = [];
  terminated = false;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: unknown): void {
    this.messages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  receive(data: unknown): void {
    this.onmessage?.({ data });
  }
}

const readCacheStateMock = vi.mocked(readSeedCacheState);

function lastWorker(): FakeWorker {
  const worker = FakeWorker.instances.at(-1);
  if (!worker) throw new Error('no worker created');
  return worker;
}

async function renderBootedHarness(): Promise<FakeWorker> {
  const utils = render(
    <StrictMode>
      <DiagHarness />
    </StrictMode>,
  );
  await waitFor(() => expect(FakeWorker.instances.length).toBeGreaterThan(0), { timeout: 5_000 });
  const worker = lastWorker();
  await act(async () => {
    worker.receive({ type: 'ready', storageMode: 'opfs', seedHash12: 'bbbbbbbbbbbb', hydrated: true, cacheHit: false });
    await Promise.resolve();
  });
  await waitFor(() => expect(screen.getByTestId('diag-eyes-status').textContent).toBe('ready'));
  void utils;
  return worker;
}

describe('DiagHarness', () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubEnv('VITE_R2_PUBLIC_URL', 'https://r2.test/bucket');
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker);
    window.sessionStorage.clear();
    window.localStorage.clear();
    preflightBrainMock.mockReset();
    // jsdom has no OPFS; the harness only needs a getDirectory() for the
    // post-abort orphan reconciliation.
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: async () => ({}) },
      configurable: true,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'storage');
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('boots under the StrictMode double-mount (R2-B07a1-5)', async () => {
    await renderBootedHarness();
    expect(screen.getByTestId('diag-eyes-storage').textContent).toBe('opfs');
  });

  it('unmount posts abort first and terminates only after the worker ack (B07a1-M5 / R2-B07a1-9)', async () => {
    const utils = await import('@testing-library/react').then((rtl) =>
      rtl.render(
        <StrictMode>
          <DiagHarness />
        </StrictMode>,
      ),
    );
    await waitFor(() => expect(FakeWorker.instances.length).toBeGreaterThan(0), { timeout: 5_000 });
    const worker = lastWorker();
    await act(async () => {
      worker.receive({ type: 'ready', storageMode: 'opfs', seedHash12: 'bbbbbbbbbbbb', hydrated: true, cacheHit: false });
      await Promise.resolve();
    });

    vi.useFakeTimers();
    act(() => {
      utils.unmount();
    });
    expect(worker.terminated).toBe(false);
    const abortIndex = worker.messages.findIndex((m) => (m as { type?: string }).type === 'abort');
    expect(abortIndex).toBeGreaterThanOrEqual(0);
    expect(worker.messages.some((m) => (m as { type?: string }).type === 'close')).toBe(false);

    await act(async () => {
      worker.receive({ type: 'aborted' });
      await Promise.resolve();
    });
    expect(worker.messages.some((m) => (m as { type?: string }).type === 'close')).toBe(true);
    expect(worker.terminated).toBe(false);

    await act(async () => {
      worker.receive({ type: 'closed' });
      await Promise.resolve();
    });
    expect(worker.terminated).toBe(true);
  });

  it('falls back to terminate after the bounded ack timeout (R2-B07a1-9)', async () => {
    const utils = await import('@testing-library/react').then((rtl) =>
      rtl.render(
        <StrictMode>
          <DiagHarness />
        </StrictMode>,
      ),
    );
    await waitFor(() => expect(FakeWorker.instances.length).toBeGreaterThan(0), { timeout: 5_000 });
    const worker = lastWorker();
    vi.useFakeTimers();
    act(() => {
      utils.unmount();
    });
    expect(worker.terminated).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNMOUNT_ACK_TIMEOUT_MS);
    });
    expect(worker.terminated).toBe(true);
  });

  it('counts orphans by .part existence once the worker acknowledges the abort (R2-B07a1-4)', async () => {
    readCacheStateMock.mockResolvedValue({ partBytes: 0, partExists: false, ready: false, marker: null, orphans: 0 });
    const worker = await renderBootedHarness();

    act(() => {
      screen.getByTestId('diag-abort-download').click();
    });
    expect(worker.messages.at(-1)).toMatchObject({ type: 'abort' });
    await act(async () => {
      worker.receive({ type: 'aborted' });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('diag-opfs-orphans').textContent).toBe('0'));
    expect(readCacheStateMock).toHaveBeenCalledTimes(1);
  });

  it('counts a zero-byte leftover .part as one orphan (R2-B07a1-4)', async () => {
    readCacheStateMock.mockResolvedValue({ partBytes: 0, partExists: true, ready: false, marker: null, orphans: 0 });
    const worker = await renderBootedHarness();
    act(() => {
      screen.getByTestId('diag-abort-download').click();
    });
    await act(async () => {
      worker.receive({ type: 'aborted' });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('diag-opfs-orphans').textContent).toBe('1'));
  });

  it('surfaces OPFS read errors as unknown instead of a false-pass 0 (R2-B07a1-4)', async () => {
    readCacheStateMock.mockRejectedValue(new Error('getDirectory failed'));
    const worker = await renderBootedHarness();
    act(() => {
      screen.getByTestId('diag-abort-download').click();
    });
    await act(async () => {
      worker.receive({ type: 'aborted' });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('diag-opfs-orphans').textContent).toBe('unknown'));
  });

  it('displays OPFS quota, usage, availability and lock status (R2-B07a1-15)', async () => {
    await renderBootedHarness();
    expect(screen.getByTestId('diag-opfs-quota').textContent).toBe('5000000000');
    expect(screen.getByTestId('diag-opfs-usage').textContent).toBe('123456');
    expect(screen.getByTestId('diag-opfs-available').textContent).toBe('true');
    expect(screen.getByTestId('diag-lock-acquired').textContent).toBe('true');
  });
});

describe('DiagHarness crash sentinel (C13c / R2-B07a2-3)', () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubEnv('VITE_R2_PUBLIC_URL', 'https://r2.test/bucket');
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker);
    window.sessionStorage.clear();
    window.localStorage.clear();
    preflightBrainMock.mockReset();
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: async () => ({}) },
      configurable: true,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'storage');
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('resolves a prior loading state on boot and surfaces the blocked guard', async () => {
    window.sessionStorage.setItem('brain_boot_state', 'loading');
    await renderBootedHarness();
    await waitFor(() =>
      expect(screen.getByTestId('diag-crash-sentinel').textContent).toContain('crashed'),
    );
    // resolveCrashSentinel transitioned the stale 'loading' to 'crashed'.
    expect(window.sessionStorage.getItem('brain_boot_state')).toBe('crashed');
    expect(screen.getByTestId('crash-sentinel-block')).toBeTruthy();
  });

  it('persists loading → ready from the main thread around a real load', async () => {
    preflightBrainMock.mockResolvedValue(FULL_PROFILE);
    await renderBootedHarness();
    act(() => {
      screen.getByTestId('diag-test-brain').click();
    });
    const brain = await waitFor(() => {
      const worker = FakeWorker.instances.at(-1)!;
      if (!worker.messages.some((m) => (m as { type?: string }).type === 'load')) {
        throw new Error('brain load not posted yet');
      }
      return worker;
    });
    expect(window.sessionStorage.getItem('brain_boot_state')).toBe('loading');
    await act(async () => {
      brain.receive({ type: 'loaded', ok: true });
      await Promise.resolve();
    });
    expect(window.sessionStorage.getItem('brain_boot_state')).toBe('ready');
    expect(screen.getByTestId('diag-crash-sentinel').textContent).toBe('ok');
  });

  it('persists loading → crashed on a failed load and blocks auto-retry', async () => {
    preflightBrainMock.mockResolvedValue(FULL_PROFILE);
    await renderBootedHarness();
    act(() => {
      screen.getByTestId('diag-test-brain').click();
    });
    const brain = await waitFor(() => {
      const worker = FakeWorker.instances.at(-1)!;
      if (!worker.messages.some((m) => (m as { type?: string }).type === 'load')) {
        throw new Error('brain load not posted yet');
      }
      return worker;
    });
    await act(async () => {
      brain.receive({ type: 'loaded', ok: false, error: 'MODEL_INTEGRITY' });
      await Promise.resolve();
    });
    expect(window.sessionStorage.getItem('brain_boot_state')).toBe('crashed');
    await waitFor(() =>
      expect(screen.getByTestId('diag-crash-sentinel').textContent).toContain('crashed'),
    );
  });

  it('re-posts a watchdog-errored load once on CPU WASM and blacklists the GPU (R2-B07a2-4)', async () => {
    preflightBrainMock.mockResolvedValue({ ...FULL_PROFILE, backend: 'webgpu' });
    await renderBootedHarness();
    act(() => {
      screen.getByTestId('diag-test-brain').click();
    });
    const brain = await waitFor(() => {
      const worker = FakeWorker.instances.at(-1)!;
      if (!worker.messages.some((m) => (m as { type?: string }).type === 'load')) {
        throw new Error('brain load not posted yet');
      }
      return worker;
    });
    expect(brain.messages).toContainEqual(
      expect.objectContaining({ type: 'load', params: expect.objectContaining({ watchdogMs: 15_000 }) }),
    );

    await act(async () => {
      brain.receive({ type: 'error', code: 'GPU_WATCHDOG', message: 'watchdog timeout' });
      await Promise.resolve();
    });

    expect(window.localStorage.getItem('pokebreeder_gpu_blacklisted')).toBe('1');
    const loads = brain.messages.filter((m) => (m as { type?: string }).type === 'load');
    expect(loads).toHaveLength(2);
    expect(loads[1]).toMatchObject({ params: { watchdogMs: 0 } });

    // A second watchdog error must not loop the recovery.
    await act(async () => {
      brain.receive({ type: 'error', code: 'GPU_WATCHDOG', message: 'watchdog timeout again' });
      await Promise.resolve();
    });
    expect(brain.messages.filter((m) => (m as { type?: string }).type === 'load')).toHaveLength(2);
    expect(screen.getByTestId('diag-brain-status').textContent).toContain('gpu-watchdog');
  });
});

describe('DiagHarness SAFE_GUARD opt-in (C13c / R2-B07a2-5)', () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubEnv('VITE_R2_PUBLIC_URL', 'https://r2.test/bucket');
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker);
    window.sessionStorage.clear();
    window.localStorage.clear();
    preflightBrainMock.mockReset();
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: async () => ({}) },
      configurable: true,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'storage');
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function safeCaps(): BootCapabilities {
    return { ...CAPS, isIOS: true, deviceMemoryGB: 4, hardwareConcurrency: 2, crossOriginIsolated: false, hasSharedArrayBuffer: false };
  }

  it('does not auto-download on SAFE_GUARD; the confirmed opt-in boots the documented Q3 profile', async () => {
    vi.stubGlobal('Worker', FakeWorker as unknown as typeof Worker);
    // iOS caps must reach the harness: the mocked probe returns CAPS by
    // reference, so mutate it for this scenario.
    Object.assign(CAPS, safeCaps());
    preflightBrainMock.mockResolvedValue(SAFE_GUARD_PROFILE);
    try {
      await renderBootedHarness();
      act(() => {
        screen.getByTestId('diag-test-brain').click();
      });
      await waitFor(() => expect(screen.getByTestId('diag-brain-status').textContent).toBe('mobile-guard'));
      // No brain worker and no download: the Mobile Guard blocks by default.
      const eyesWorkerCount = FakeWorker.instances.length;
      expect(screen.getByTestId('mobile-guard')).toBeTruthy();

      act(() => {
        screen.getByTestId('mobile-guard-boot').click();
      });
      const brain = await waitFor(() => {
        const worker = FakeWorker.instances.at(-1)!;
        if (FakeWorker.instances.length === eyesWorkerCount || !worker.messages.some((m) => (m as { type?: string }).type === 'load')) {
          throw new Error('brain opt-in load not posted yet');
        }
        return worker;
      });
      const load = brain.messages.find((m) => (m as { type?: string }).type === 'load') as {
        params: { filename: string; config: { n_ctx: number; n_threads: number; kvCacheType: string } };
      };
      // domain-infra-wasm-r2 §3.1: explicit opt-in loads Q3_K_M with
      // kvCacheType q8_0, n_threads 2, n_ctx 768.
      expect(load.params.filename).toBe('brain-q3_k_m-dddddddddddd.gguf');
      expect(load.params.config).toMatchObject({ n_ctx: 768, n_threads: 2, kvCacheType: 'q8_0' });
    } finally {
      Object.assign(CAPS, {
        isIOS: false,
        deviceMemoryGB: 8,
        hardwareConcurrency: 8,
        crossOriginIsolated: true,
        hasSharedArrayBuffer: true,
      });
    }
  });

  it('the confirmed opt-in cannot bypass the quota / canRunLocally gates', async () => {
    Object.assign(CAPS, safeCaps());
    preflightBrainMock.mockResolvedValue({
      ...SAFE_GUARD_PROFILE,
      hasEnoughQuota: false,
      canRunLocally: false,
    });
    try {
      await renderBootedHarness();
      act(() => {
        screen.getByTestId('diag-test-brain').click();
      });
      await waitFor(() => expect(screen.getByTestId('diag-brain-status').textContent).toBe('mobile-guard'));
      const countBefore = FakeWorker.instances.length;
      act(() => {
        screen.getByTestId('mobile-guard-boot').click();
      });
      await waitFor(() =>
        expect(screen.getByTestId('diag-brain-status').textContent).toContain('quota-blocked'),
      );
      // No brain worker was ever created: the resource gate holds.
      expect(FakeWorker.instances.length).toBe(countBefore);
      expect(window.sessionStorage.getItem('brain_boot_state')).toBeNull();
    } finally {
      Object.assign(CAPS, {
        isIOS: false,
        deviceMemoryGB: 8,
        hardwareConcurrency: 8,
        crossOriginIsolated: true,
        hasSharedArrayBuffer: true,
      });
    }
  });
});
