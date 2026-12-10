import type { BootCapabilities as PlatformBootCapabilities } from './types';
import { REDUCED_MOTION_STORAGE_KEY } from '../state/session-contract';

/**
 * B08a mock boot probe. We deliberately report `storageMode: 'ram'` and never
 * open OPFS, a WebGL/WebGPU context, or instantiate WASM (domain-infra-wasm-r2
 * §2.3, step-b08a §2.1). Unknown hardware capabilities stay `unknown` rather
 * than being guessed from a UA string.
 */
export type StorageMode = 'ram' | 'opfs';
export type FeatureProbe = 'unknown' | 'available' | 'unavailable';

export interface DisabledFeature {
  readonly enabled: false;
  readonly reason: string;
}

export interface BootCapabilities extends PlatformBootCapabilities {
  readonly storageMode: StorageMode;
  readonly webgpu: FeatureProbe;
  readonly wasmSimd: FeatureProbe;
  readonly safeGuard: boolean;
  readonly reducedMotion: boolean;
  readonly voice: DisabledFeature;
  readonly ears: DisabledFeature;
}

export interface ProbeBootCapabilitiesOptions {
  safeGuard?: boolean;
  storageMode?: StorageMode;
}

function readUrlSafeGuardFlag(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      return new URLSearchParams(window.location.search).get('safeguard') === '1';
    }
  } catch {
    // Opaque origin / storage-disabled contexts: fall through to false.
  }
  return false;
}

function readReducedMotion(): boolean {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(REDUCED_MOTION_STORAGE_KEY) === '1') {
      return true;
    }
  } catch {
    // Storage may be blocked; matchMedia is the fallback signal.
  }
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  } catch {
    // Older engines may throw on unsupported media queries.
  }
  return false;
}

/** Synchronous (< 50 ms), zero-network capability snapshot for the mock build. */
export function probeMockBootCapabilities(options: ProbeBootCapabilitiesOptions = {}): BootCapabilities {
  const scope = typeof self !== 'undefined' ? self : globalThis;
  const crossOriginIsolated = (scope as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
  const safeGuard = options.safeGuard ?? readUrlSafeGuardFlag();

  return {
    // Platform fields (infra/types.ts) — honest mock defaults.
    isIOS: false,
    isAndroid: false,
    isSafariDesktop: false,
    isFirefox: false,
    isBrave: false,
    isInAppWebView: false,
    isIframe: false,
    crossOriginIsolated,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    hasWasmSimd: false,
    deviceMemoryGB: null,
    hardwareConcurrency: 1,
    connectionHint: { effectiveType: null, downlinkMbps: null, saveData: false },
    previousBrainCrash: false,
    gpuBlacklisted: false,
    hasAudioContext: false,
    hasSpeechSynthesis: false,
    hasSpeechRecognition: false,

    // B08a-specific readouts.
    storageMode: options.storageMode ?? 'ram',
    webgpu: 'unknown',
    wasmSimd: 'unknown',
    safeGuard,
    reducedMotion: readReducedMotion(),
    voice: { enabled: false, reason: 'Voice output is Phase 3 hardware; disabled in the B08a mock build.' },
    ears: { enabled: false, reason: 'Field mic is Phase 3 hardware; disabled in the B08a mock build.' },
  };
}

/**
 * R2-B07a2-16: the platform probe lives in `preflight.ts` (async, reads real
 * browser globals); this synchronous B08a mock probe keeps its old name as a
 * deprecated alias so the B08a/B09a consumers can migrate without a
 * cross-session rename.
 * @deprecated Use `probeMockBootCapabilities`.
 */
export const probeBootCapabilities = probeMockBootCapabilities;
