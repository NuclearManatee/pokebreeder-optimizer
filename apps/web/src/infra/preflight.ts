import { clampHardwareConcurrency } from './tiering';
import type { BootCapabilities, EyesPreflightResult } from './types';
import {
  acquireStorageLock,
  estimateStorage,
  isWebLocksAvailable,
  probeOpfsWrite,
  type StorageGuardDeps,
} from './storageGuard';

/** Minimal v128.const module: validates only when the engine supports WASM SIMD. */
export const MINIMAL_SIMD_MODULE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0,
  1, 5, 1, 96, 0, 1, 123,
  3, 2, 1, 0,
  10, 22, 1, 20, 0, 253, 12,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  11,
]);

export interface BootEnvironment {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  crossOriginIsolated: boolean;
  hasSharedArrayBuffer: boolean;
  validateWasm(bytes: Uint8Array): boolean;
  deviceMemory: number | undefined | null;
  hardwareConcurrency: number | undefined;
  connection?: { effectiveType?: string; downlink?: number; saveData?: boolean } | undefined;
  sessionStorage?: Pick<Storage, 'getItem'> | undefined;
  localStorage?: Pick<Storage, 'getItem'> | undefined;
  isIframe: boolean;
  hasAudioContext: boolean;
  hasSpeechSynthesis: boolean;
  hasSpeechRecognition: boolean;
  brave?: { isBrave(): Promise<boolean> } | undefined;
}

/** Reads the real browser globals; kept separate so unit tests inject plain objects. */
export function readBrowserEnvironment(): BootEnvironment {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  const win = typeof window === 'undefined' ? undefined : window;
  const speechRecognition =
    typeof win !== 'undefined' &&
    ('SpeechRecognition' in win || 'webkitSpeechRecognition' in (win as unknown as Record<string, unknown>));

  return {
    userAgent: nav?.userAgent ?? '',
    platform: nav?.platform ?? '',
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    crossOriginIsolated: typeof self !== 'undefined' && self.crossOriginIsolated === true,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    validateWasm: (bytes) => WebAssembly.validate(bytes as unknown as BufferSource),
    deviceMemory: (nav as unknown as { deviceMemory?: number } | undefined)?.deviceMemory ?? null,
    hardwareConcurrency: nav?.hardwareConcurrency,
    connection: (nav as unknown as { connection?: BootEnvironment['connection'] } | undefined)?.connection,
    sessionStorage: typeof sessionStorage === 'undefined' ? undefined : sessionStorage,
    localStorage: typeof localStorage === 'undefined' ? undefined : localStorage,
    isIframe: typeof win !== 'undefined' && win.self !== win.top,
    hasAudioContext: typeof win !== 'undefined' && 'AudioContext' in win,
    hasSpeechSynthesis: typeof win !== 'undefined' && 'speechSynthesis' in win,
    hasSpeechRecognition: speechRecognition,
    brave: (nav as unknown as { brave?: { isBrave(): Promise<boolean> } } | undefined)?.brave,
  };
}

export function detectIOS(env: Pick<BootEnvironment, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
  return (
    /iPhone|iPad|iPod/i.test(env.userAgent) ||
    (env.platform === 'MacIntel' && env.maxTouchPoints > 1)
  );
}

export function detectAndroid(env: Pick<BootEnvironment, 'userAgent'>): boolean {
  return /Android/i.test(env.userAgent);
}

export function detectSafariDesktop(env: Pick<BootEnvironment, 'userAgent'>): boolean {
  return /Macintosh/i.test(env.userAgent) && /Safari/i.test(env.userAgent) && !/Chrome|Chromium|Edg|Firefox/i.test(env.userAgent);
}

export function detectInAppWebView(env: Pick<BootEnvironment, 'userAgent'>): boolean {
  return /Discord|Slack|LinkedInApp|Twitter|FBAN|Instagram|; wv\)| wv /i.test(env.userAgent);
}

/** Stage 1: synchronous capability snapshot, zero network, target < 50 ms. */
export async function probeBootCapabilities(env: BootEnvironment = readBrowserEnvironment()): Promise<BootCapabilities> {
  const isBrave = env.brave ? await env.brave.isBrave().catch(() => false) : false;

  return {
    isIOS: detectIOS(env),
    isAndroid: detectAndroid(env),
    isSafariDesktop: detectSafariDesktop(env),
    isFirefox: /Firefox/i.test(env.userAgent),
    isBrave,
    isInAppWebView: detectInAppWebView(env),
    isIframe: env.isIframe,
    crossOriginIsolated: env.crossOriginIsolated,
    hasSharedArrayBuffer: env.hasSharedArrayBuffer,
    hasWasmSimd: env.validateWasm(MINIMAL_SIMD_MODULE),
    deviceMemoryGB: env.deviceMemory ?? null,
    hardwareConcurrency: clampHardwareConcurrency(env.hardwareConcurrency),
    connectionHint: {
      effectiveType: env.connection?.effectiveType ?? null,
      downlinkMbps: env.connection?.downlink ?? null,
      saveData: env.connection?.saveData ?? false,
    },
    previousBrainCrash: env.sessionStorage?.getItem('brain_boot_state') === 'loading',
    gpuBlacklisted: env.localStorage?.getItem('pokebreeder_gpu_blacklisted') === '1',
    hasAudioContext: env.hasAudioContext,
    hasSpeechSynthesis: env.hasSpeechSynthesis,
    hasSpeechRecognition: env.hasSpeechRecognition,
  };
}

export interface EyesPreflightDeps extends StorageGuardDeps {
  acquireLock?: typeof acquireStorageLock;
  probeOpfs?: typeof probeOpfsWrite;
  estimate?: typeof estimateStorage;
}

/**
 * Stage 2: storage lock + OPFS probe, target < 100 ms (excluding lock retries).
 * On contention or restricted storage Eyes degrades to in-memory, never crashes.
 */
export async function preflightEyes(
  caps: BootCapabilities,
  deps: EyesPreflightDeps = {},
): Promise<EyesPreflightResult> {
  const warnings: string[] = [];
  if (!caps.crossOriginIsolated) warnings.push('NOT_CROSS_ORIGIN_ISOLATED');
  if (!isWebLocksAvailable(deps)) warnings.push('LOCKS_UNAVAILABLE');

  const lock = await (deps.acquireLock ?? acquireStorageLock)(deps);
  if (!lock.acquired) {
    warnings.push('MULTI_TAB_DETECTED');
    return {
      opfsAvailable: false,
      tabLockAcquired: false,
      relateStorageMode: 'in-memory',
      quotaBytes: null,
      usageBytes: null,
      warnings,
    };
  }

  const probe = await (deps.probeOpfs ?? probeOpfsWrite)(deps);
  const { quotaBytes, usageBytes } = await (deps.estimate ?? estimateStorage)(deps);

  if (!probe.available) {
    if (probe.reason === 'SECURITY_ERROR') warnings.push('INCOGNITO_EPHEMERAL_MODE');
    if (probe.reason === 'QUOTA_EXCEEDED') warnings.push('QUOTA_EXCEEDED');
    warnings.push('EPHEMERAL_RAM_STORE');
    lock.release();
    return {
      opfsAvailable: false,
      tabLockAcquired: true,
      relateStorageMode: 'in-memory',
      quotaBytes,
      usageBytes,
      warnings,
    };
  }

  return {
    opfsAvailable: true,
    tabLockAcquired: true,
    relateStorageMode: 'opfs',
    quotaBytes,
    usageBytes,
    warnings,
  };
}
