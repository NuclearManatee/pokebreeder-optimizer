/**
 * Platform-level types owned by B07a1. They mirror domain-infra-wasm-r2 §2.3
 * exactly; Brain-only fields are added by B07a2 in a separate profile type.
 */

export type DeviceTier = 'FULL' | 'CONSERVATIVE' | 'SAFE_GUARD';

export type RelateStorageMode = 'opfs' | 'in-memory';

export interface ConnectionHint {
  effectiveType: string | null;
  downlinkMbps: number | null;
  saveData: boolean;
}

/** Synchronous capability snapshot gathered with zero network access (< 50 ms). */
export interface BootCapabilities {
  isIOS: boolean;
  isAndroid: boolean;
  isSafariDesktop: boolean;
  isFirefox: boolean;
  isBrave: boolean;
  isInAppWebView: boolean;
  isIframe: boolean;
  crossOriginIsolated: boolean;
  hasSharedArrayBuffer: boolean;
  hasWasmSimd: boolean;
  deviceMemoryGB: number | null;
  hardwareConcurrency: number;
  connectionHint: ConnectionHint;
  previousBrainCrash: boolean;
  gpuBlacklisted: boolean;
  hasAudioContext: boolean;
  hasSpeechSynthesis: boolean;
  hasSpeechRecognition: boolean;
}

/** Stage-2 storage result (< 100 ms) from the OPFS probe + Web Locks guard. */
export interface EyesPreflightResult {
  opfsAvailable: boolean;
  tabLockAcquired: boolean;
  relateStorageMode: RelateStorageMode;
  quotaBytes: number | null;
  usageBytes: number | null;
  warnings: string[];
}

export type PreflightWarning =
  | 'INCOGNITO_EPHEMERAL_MODE'
  | 'MULTI_TAB_DETECTED'
  | 'LOCKS_UNAVAILABLE'
  | 'EPHEMERAL_RAM_STORE'
  | 'QUOTA_EXCEEDED'
  | 'NOT_CROSS_ORIGIN_ISOLATED';
