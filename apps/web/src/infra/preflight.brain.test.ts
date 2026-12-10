import { describe, expect, it, vi } from 'vitest';

import { preflightBrain } from './preflight';
import type { BootCapabilities } from './types';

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

describe('preflightBrain tier matrix', () => {
  it('desktop isolated 8GB => FULL, n_ctx 2048', async () => {
    const p = await preflightBrain({ caps: caps(), modelMeta: { sizeBytes: 100 }, estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }) });
    expect(p.tier).toBe('FULL');
    expect(p.wllamaConfig.n_ctx).toBe(2048);
    expect(p.wllamaConfig.disablePromptCache).toBe(true);
    expect(p.wllamaConfig.enableThinking).toBe(false);
  });

  it('iOS => SAFE_GUARD, n_ctx 768 floor', async () => {
    const p = await preflightBrain({ caps: caps({ isIOS: true }), modelMeta: { sizeBytes: 100 }, estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }) });
    expect(p.tier).toBe('SAFE_GUARD');
    expect(p.wllamaConfig.n_ctx).toBe(768);
    expect(p.requiresUserOptIn).toBe(true);
  });

  it('deviceMemory undefined on desktop with 4+ cores => FULL', async () => {
    const p = await preflightBrain({ caps: caps({ deviceMemoryGB: null }), modelMeta: { sizeBytes: 100 }, estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }) });
    expect(p.tier).toBe('FULL');
  });

  it('Android <=4GB => SAFE_GUARD', async () => {
    const p = await preflightBrain({ caps: caps({ isAndroid: true, deviceMemoryGB: 4 }), modelMeta: { sizeBytes: 100 }, estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }) });
    expect(p.tier).toBe('SAFE_GUARD');
  });

  it('quota 1.3x rejection', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { sizeBytes: 1000 },
      estimate: async () => ({ quotaBytes: 1100, usageBytes: 0 }),
    });
    expect(p.hasEnoughQuota).toBe(false);
  });

  it('quota 1.3x acceptance', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { sizeBytes: 1000 },
      estimate: async () => ({ quotaBytes: 2000, usageBytes: 0 }),
    });
    expect(p.hasEnoughQuota).toBe(true);
  });

  it('previous crash sets requiresUserOptIn', async () => {
    const p = await preflightBrain({ caps: caps({ previousBrainCrash: true }), modelMeta: { sizeBytes: 100 }, estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }) });
    expect(p.requiresUserOptIn).toBe(true);
    expect(p.optInReasons).toContain('previous-crash');
  });

  it('crash-sentinel previousBrainCrash blocks (profile requires opt-in)', async () => {
    const p = await preflightBrain({ caps: caps({ previousBrainCrash: true }), modelMeta: { sizeBytes: 100 }, estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }) });
    expect(p.requiresUserOptIn).toBe(true);
  });
});

describe('R2-B07a2-10 · quota from missing bytes, conservative on unknown', () => {
  it('counts only the missing bytes of a partially resumed download', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { filename: 'brain.gguf', sizeBytes: 1000 },
      readCacheState: async () => ({ ready: false, partBytes: 600 }),
      estimate: async () => ({ quotaBytes: 600, usageBytes: 0 }),
    });
    // missing = 1000 - 600 = 400; 600 >= 400 * 1.3 (520) => pass
    expect(p.cacheState).toBe('partial');
    expect(p.resumeOffsetBytes).toBe(600);
    expect(p.hasEnoughQuota).toBe(true);
  });

  it('rejects a partial resume without 1.3x headroom on the missing bytes', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { filename: 'brain.gguf', sizeBytes: 1000 },
      readCacheState: async () => ({ ready: false, partBytes: 600 }),
      estimate: async () => ({ quotaBytes: 500, usageBytes: 0 }),
    });
    expect(p.hasEnoughQuota).toBe(false);
  });

  it('a fully cached model needs no download quota', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { filename: 'brain.gguf', sizeBytes: 1000 },
      readCacheState: async () => ({ ready: true, partBytes: 0 }),
      estimate: async () => ({ quotaBytes: 10, usageBytes: 1000 }),
    });
    expect(p.cacheState).toBe('ready');
    expect(p.hasEnoughQuota).toBe(true);
  });

  it('fails conservatively when the model size is unknown', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { filename: 'brain.gguf' },
      estimate: async () => ({ quotaBytes: 1_000_000_000, usageBytes: 0 }),
    });
    expect(p.hasEnoughQuota).toBe(false);
    expect(p.canRunLocally).toBe(false);
  });

  it('fails conservatively when quota/usage is unknown', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { sizeBytes: 1000 },
      estimate: async () => ({ quotaBytes: null, usageBytes: null }),
    });
    expect(p.hasEnoughQuota).toBe(false);
    expect(p.canRunLocally).toBe(false);
  });

  it('canRunLocally is false when nothing is cached and R2 is unreachable', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { filename: 'brain.gguf', sizeBytes: 1000 },
      r2Reachable: false,
      estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }),
    });
    expect(p.hasEnoughQuota).toBe(true);
    expect(p.canRunLocally).toBe(false);
  });

  it('canRunLocally is true from cache even when R2 is unreachable', async () => {
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { filename: 'brain.gguf', sizeBytes: 1000 },
      r2Reachable: false,
      readCacheState: async () => ({ ready: true, partBytes: 0 }),
    });
    expect(p.canRunLocally).toBe(true);
  });
});

describe('R2-B07a2-12 · typed options object (no argument sniffing)', () => {
  it('accepts one options object', async () => {
    const estimate = vi.fn(async () => ({ quotaBytes: 10_000, usageBytes: 0 }));
    const p = await preflightBrain({
      caps: caps(),
      modelMeta: { sizeBytes: 100 },
      estimate,
    });
    expect(p.tier).toBe('FULL');
    expect(estimate).toHaveBeenCalledTimes(1);
  });

  it('defaults to probing the browser environment when caps are omitted', async () => {
    const p = await preflightBrain({ modelMeta: { sizeBytes: 100 }, estimate: async () => ({ quotaBytes: 10_000, usageBytes: 0 }) });
    expect(p.tier).toBeDefined();
  });
});
