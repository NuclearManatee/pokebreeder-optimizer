import { describe, expect, it } from 'vitest';

import { clampHardwareConcurrency, resolveDeviceTier, resolveThreadCount } from './tiering';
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

describe('resolveDeviceTier', () => {
  it('desktop + isolated + 4+ cores + 8 GB => FULL', () => {
    expect(resolveDeviceTier(caps())).toBe('FULL');
  });

  it('desktop deviceMemory undefined (macOS Safari / Firefox) => FULL when isolated with 4+ cores', () => {
    expect(resolveDeviceTier(caps({ deviceMemoryGB: null, isSafariDesktop: true }))).toBe('FULL');
    expect(resolveDeviceTier(caps({ deviceMemoryGB: null, isFirefox: true }))).toBe('FULL');
  });

  it('desktop deviceMemory undefined with < 4 cores => CONSERVATIVE', () => {
    expect(resolveDeviceTier(caps({ deviceMemoryGB: null, hardwareConcurrency: 2 }))).toBe('CONSERVATIVE');
  });

  it('desktop without cross-origin isolation => CONSERVATIVE', () => {
    expect(resolveDeviceTier(caps({ crossOriginIsolated: false }))).toBe('CONSERVATIVE');
  });

  it('memory-constrained desktop (< 8 GB) => CONSERVATIVE, never SAFE_GUARD', () => {
    expect(resolveDeviceTier(caps({ deviceMemoryGB: 4 }))).toBe('CONSERVATIVE');
  });

  it('iOS always => SAFE_GUARD regardless of memory', () => {
    expect(resolveDeviceTier(caps({ isIOS: true, deviceMemoryGB: 16, hardwareConcurrency: 8 }))).toBe('SAFE_GUARD');
  });

  it('in-app WebView => SAFE_GUARD', () => {
    expect(resolveDeviceTier(caps({ isInAppWebView: true }))).toBe('SAFE_GUARD');
  });

  it('Android with deviceMemory undefined (Firefox Android) => SAFE_GUARD', () => {
    expect(resolveDeviceTier(caps({ isAndroid: true, deviceMemoryGB: null }))).toBe('SAFE_GUARD');
  });

  it('Android <= 4 GB => SAFE_GUARD', () => {
    expect(resolveDeviceTier(caps({ isAndroid: true, deviceMemoryGB: 4 }))).toBe('SAFE_GUARD');
  });

  it('Android >= 6 GB => CONSERVATIVE', () => {
    expect(resolveDeviceTier(caps({ isAndroid: true, deviceMemoryGB: 6 }))).toBe('CONSERVATIVE');
    expect(resolveDeviceTier(caps({ isAndroid: true, deviceMemoryGB: 8 }))).toBe('CONSERVATIVE');
  });
});

describe('resolveThreadCount', () => {
  it('is 1 without cross-origin isolation (no SharedArrayBuffer)', () => {
    expect(resolveThreadCount(caps({ crossOriginIsolated: false, hasSharedArrayBuffer: false }))).toBe(1);
  });

  it('is 2 on iOS and guarded tiers', () => {
    expect(resolveThreadCount(caps({ isIOS: true }))).toBe(2);
    expect(resolveThreadCount(caps({ isAndroid: true, deviceMemoryGB: 4 }))).toBe(2);
  });

  it('is min(6, cores) on FULL desktop', () => {
    expect(resolveThreadCount(caps({ hardwareConcurrency: 8 }))).toBe(6);
    expect(resolveThreadCount(caps({ hardwareConcurrency: 4 }))).toBe(4);
  });
});

describe('clampHardwareConcurrency', () => {
  it('defaults to 2 and clamps to 1..8', () => {
    expect(clampHardwareConcurrency(undefined)).toBe(2);
    expect(clampHardwareConcurrency(0)).toBe(2);
    expect(clampHardwareConcurrency(1)).toBe(1);
    expect(clampHardwareConcurrency(32)).toBe(8);
  });
});
