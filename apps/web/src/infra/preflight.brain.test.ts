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
    const p = await preflightBrain(caps(), { sizeBytes: 100 });
    expect(p.tier).toBe('FULL');
    expect(p.wllamaConfig.n_ctx).toBe(2048);
    expect(p.wllamaConfig.disablePromptCache).toBe(true);
    expect(p.wllamaConfig.enableThinking).toBe(false);
  });

  it('iOS => SAFE_GUARD, n_ctx 768 floor', async () => {
    const p = await preflightBrain(caps({ isIOS: true }), { sizeBytes: 100 });
    expect(p.tier).toBe('SAFE_GUARD');
    expect(p.wllamaConfig.n_ctx).toBe(768);
    expect(p.requiresUserOptIn).toBe(true);
  });

  it('deviceMemory undefined on desktop with 4+ cores => FULL', async () => {
    const p = await preflightBrain(caps({ deviceMemoryGB: null }), { sizeBytes: 100 });
    expect(p.tier).toBe('FULL');
  });

  it('Android <=4GB => SAFE_GUARD', async () => {
    const p = await preflightBrain(caps({ isAndroid: true, deviceMemoryGB: 4 }), { sizeBytes: 100 });
    expect(p.tier).toBe('SAFE_GUARD');
  });

  it('quota 1.3x rejection', async () => {
    const p = await preflightBrain(caps(), { sizeBytes: 1000 }, {
      estimate: async () => ({ quotaBytes: 1100, usageBytes: 0 }),
    });
    expect(p.hasEnoughQuota).toBe(false);
  });

  it('quota 1.3x acceptance', async () => {
    const p = await preflightBrain(caps(), { sizeBytes: 1000 }, {
      estimate: async () => ({ quotaBytes: 2000, usageBytes: 0 }),
    });
    expect(p.hasEnoughQuota).toBe(true);
  });

  it('previous crash sets requiresUserOptIn', async () => {
    const p = await preflightBrain(caps({ previousBrainCrash: true }), { sizeBytes: 100 });
    expect(p.requiresUserOptIn).toBe(true);
    expect(p.optInReasons).toContain('previous-crash');
  });

  it('crash-sentinel previousBrainCrash blocks (profile requires opt-in)', async () => {
    const p = await preflightBrain(caps({ previousBrainCrash: true }), { sizeBytes: 100 });
    expect(p.requiresUserOptIn).toBe(true);
  });
});