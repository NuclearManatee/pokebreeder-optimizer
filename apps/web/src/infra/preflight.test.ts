import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MINIMAL_SIMD_MODULE,
  detectInAppWebView,
  detectIOS,
  preflightEyes,
  probeBootCapabilities,
  type BootEnvironment,
} from './preflight';
import type { BootCapabilities } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
});

function env(overrides: Partial<BootEnvironment> = {}): BootEnvironment {
  return {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36',
    platform: 'Win32',
    maxTouchPoints: 0,
    crossOriginIsolated: true,
    hasSharedArrayBuffer: true,
    validateWasm: () => true,
    deviceMemory: 8,
    hardwareConcurrency: 8,
    connection: { effectiveType: '4g', downlink: 12, saveData: false },
    isIframe: false,
    hasAudioContext: true,
    hasSpeechSynthesis: true,
    hasSpeechRecognition: false,
    ...overrides,
  };
}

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
    connectionHint: { effectiveType: null, downlinkMbps: null, saveData: false },
    previousBrainCrash: false,
    gpuBlacklisted: false,
    hasAudioContext: true,
    hasSpeechSynthesis: true,
    hasSpeechRecognition: false,
    ...overrides,
  };
}

const opfsOk = {
  locks: { request: async () => undefined },
  acquireLock: async () => ({ acquired: true, release: vi.fn() }),
  probeOpfs: async () => ({ available: true }),
  estimate: async () => ({ quotaBytes: 1_000, usageBytes: 100 }),
};

describe('UA detection', () => {
  it('detects iOS from UA and from iPadOS desktop-class Safari', () => {
    expect(detectIOS({ userAgent: 'Mozilla/5.0 (iPhone) Mobile', platform: 'iPhone', maxTouchPoints: 5 })).toBe(true);
    expect(detectIOS({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(detectIOS({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
  });

  it('detects in-app WebViews', () => {
    expect(detectInAppWebView({ userAgent: 'Mozilla/5.0 Discord/230.0 Mobile Safari/537.36' })).toBe(true);
    expect(detectInAppWebView({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel) Chrome/140 Mobile' })).toBe(false);
  });

  it('matches the full spec token set: WhatsApp and every `wv` form (R2-B07a1-8)', () => {
    // Real Android WebView UA variants.
    expect(
      detectInAppWebView({
        userAgent:
          'Mozilla/5.0 (Linux; Android 5.1.1; SM-G928F Build/LMY47X; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/43.0.2357.121 Mobile Safari/537.36',
      }),
    ).toBe(true);
    // No space before `wv)` — missed by the old `; wv\)` pattern.
    expect(
      detectInAppWebView({
        userAgent:
          'Mozilla/5.0 (Linux; Android 9; SM-A505FN Build/PPR1.180610.011;wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/74.0.3729.136 Mobile Safari/537.36',
      }),
    ).toBe(true);
    // Trailing bare `wv` token — missed by the old ` wv ` pattern.
    expect(
      detectInAppWebView({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36 wv',
      }),
    ).toBe(true);
    // WhatsApp is named by domain-infra-wasm-r2 §3.1.
    expect(
      detectInAppWebView({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.6045.163 Mobile WhatsApp/2.23.24.14 Safari/537.36',
      }),
    ).toBe(true);
  });

  it('does not match `wv` embedded inside a larger token', () => {
    expect(
      detectInAppWebView({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel) Chrome/140 Mobile WVOffice/2.0' }),
    ).toBe(false);
  });
});

describe('probeBootCapabilities', () => {
  it('maps the environment into BootCapabilities with clamped cores', async () => {
    const result = await probeBootCapabilities(env({ hardwareConcurrency: 64, deviceMemory: 16 }));
    expect(result.hardwareConcurrency).toBe(8);
    expect(result.deviceMemoryGB).toBe(16);
    expect(result.hasWasmSimd).toBe(true);
    expect(result.crossOriginIsolated).toBe(true);
  });

  it('treats a missing deviceMemory API as null, never as zero', async () => {
    const result = await probeBootCapabilities(env({ deviceMemory: undefined }));
    expect(result.deviceMemoryGB).toBeNull();
  });

  it('reads Brave, crash-sentinel and GPU-blacklist signals', async () => {
    const result = await probeBootCapabilities(
      env({
        brave: { isBrave: async () => true },
        sessionStorage: { getItem: (key) => (key === 'brain_boot_state' ? 'loading' : null) },
        localStorage: { getItem: (key) => (key === 'pokebreeder_gpu_blacklisted' ? '1' : null) },
      }),
    );
    expect(result.isBrave).toBe(true);
    expect(result.previousBrainCrash).toBe(true);
    expect(result.gpuBlacklisted).toBe(true);
  });

  it('detects real WASM SIMD support with the shipped probe module', () => {
    // Node 22 supports SIMD, so this asserts the byte sequence is a valid module
    // instead of a malformed one that always returns false.
    expect(WebAssembly.validate(MINIMAL_SIMD_MODULE)).toBe(true);
  });

  it('is network-free (no fetch dependency) and fast', async () => {
    const started = performance.now();
    await probeBootCapabilities(env());
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe('preflightEyes', () => {
  it('uses OPFS when the lock and probe succeed', async () => {
    await expect(preflightEyes(caps(), opfsOk)).resolves.toEqual({
      opfsAvailable: true,
      tabLockAcquired: true,
      relateStorageMode: 'opfs',
      quotaBytes: 1_000,
      usageBytes: 100,
      warnings: [],
    });
  });

  it('degrades a second tab to in-memory and warns', async () => {
    const result = await preflightEyes(caps(), {
      ...opfsOk,
      acquireLock: async () => ({ acquired: false, release: vi.fn() }),
    });
    expect(result.relateStorageMode).toBe('in-memory');
    expect(result.tabLockAcquired).toBe(false);
    expect(result.warnings).toContain('MULTI_TAB_DETECTED');
  });

  it('degrades incognito OPFS denial to in-memory, releases the lock and warns', async () => {
    const release = vi.fn();
    const result = await preflightEyes(caps(), {
      ...opfsOk,
      acquireLock: async () => ({ acquired: true, release }),
      probeOpfs: async () => ({ available: false, reason: 'SECURITY_ERROR' as const }),
    });
    expect(result.relateStorageMode).toBe('in-memory');
    expect(result.warnings).toEqual(expect.arrayContaining(['INCOGNITO_EPHEMERAL_MODE', 'EPHEMERAL_RAM_STORE']));
    expect(release).toHaveBeenCalled();
  });

  it('warns when not cross-origin isolated', async () => {
    const result = await preflightEyes(caps({ crossOriginIsolated: false }), opfsOk);
    expect(result.warnings).toContain('NOT_CROSS_ORIGIN_ISOLATED');
  });

  it('degrades to in-memory without touching OPFS when Web Locks are unavailable (R2-B07a1-11)', async () => {
    // Hermeticity: Node >= 21 (root `npm test` runs the `node` environment)
    // exposes a real `navigator.locks`, so the "unavailable" case must hide it
    // explicitly instead of relying on the runtime lacking the API.
    vi.stubGlobal('navigator', { ...navigator, locks: undefined });
    const probeOpfs = vi.fn(async () => ({ available: true }));
    const acquireLock = vi.fn(async () => ({ acquired: true, release: vi.fn() }));
    const result = await preflightEyes(caps(), {
      probeOpfs,
      acquireLock,
      estimate: async () => ({ quotaBytes: 10, usageBytes: 1 }),
    });
    expect(result).toMatchObject({
      opfsAvailable: false,
      tabLockAcquired: false,
      relateStorageMode: 'in-memory',
    });
    expect(result.warnings).toEqual(['LOCKS_UNAVAILABLE']);
    expect(probeOpfs).not.toHaveBeenCalled();
    expect(acquireLock).not.toHaveBeenCalled();
  });
});
