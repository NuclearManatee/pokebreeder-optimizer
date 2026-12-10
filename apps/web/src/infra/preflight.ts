import { clampHardwareConcurrency, resolveDeviceTier, resolveThreadCount } from './tiering';
import type { BootCapabilities, BrainExecutionProfile, EyesPreflightResult } from './types';
import { headAsset } from './r2Client';
import { isGpuBlacklisted, probeWebGpu, type WebGpuStatus } from './webgpuGuard';
import type { WebGpuProbeDeps } from './webgpuGuard';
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
  // domain-infra-wasm-r2 §3.1: the spec token set is
  // `Discord|Slack|LinkedInApp|Twitter|FBAN|Instagram|wv` plus WhatsApp.
  // R2-B07a1-8: `\bwv\b` covers `; wv)`, `;wv)` and a trailing bare `wv`
  // (real Android WebView UA shapes) without matching `wv` inside a word.
  return /Discord|Slack|LinkedInApp|Twitter|FBAN|Instagram|WhatsApp|\bwv\b/i.test(env.userAgent);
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
  if (!isWebLocksAvailable(deps)) {
    // R2-B07a1-11: no Web Locks API ⇒ no single-writer guarantee. Degrade
    // before touching the OPFS probe or opening any writable handle.
    warnings.push('LOCKS_UNAVAILABLE');
    const { quotaBytes, usageBytes } = await (deps.estimate ?? estimateStorage)(deps);
    return {
      opfsAvailable: false,
      tabLockAcquired: false,
      relateStorageMode: 'in-memory',
      quotaBytes,
      usageBytes,
      warnings,
    };
  }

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

// ---------------------------------------------------------------------------
// Stage 3: Brain preflight
// ---------------------------------------------------------------------------

export interface BrainModelMeta {
  url?: string;
  filename?: string;
  sizeBytes?: number;
  sha256?: string;
  quant?: 'Q4_K_M' | 'Q4_K_S' | 'Q3_K_M';
  recommendedMinRamMb?: number;
  targetTier?: string;
}

export interface BrainPreflightDeps {
  head?: typeof headAsset;
  estimate?: typeof estimateStorage;
  r2BaseUrl?: string;
  webgpu?: WebGpuProbeDeps['gpu'];
  webgpuStatus?: WebGpuStatus;
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined;
  sessionStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined;
  readCacheState?: (root: unknown, filename: string) => Promise<{ ready: boolean; partBytes: number }>;
  root?: unknown;
  /** Storage source for the quota estimate (falls back to navigator.storage). */
  storage?: StorageGuardDeps['storage'];
  r2Reachable?: boolean;
  supportsRangeResume?: boolean;
  cacheState?: 'ready' | 'partial' | 'none';
  resumeOffsetBytes?: number;
  hasEnoughQuota?: boolean;
  fetchImpl?: typeof fetch;
}

/** R2-B07a2-12: one typed options object — no runtime argument sniffing. */
export interface BrainPreflightOptions extends BrainPreflightDeps {
  caps?: BootCapabilities;
  modelMeta?: BrainModelMeta;
}

function isCapsArgument(value: BrainPreflightOptions | BootCapabilities): value is BootCapabilities {
  return typeof value === 'object' && value !== null && 'crossOriginIsolated' in value;
}

/** @deprecated positional form kept only for the B09a `brainStore.ts` caller; use the options object. */
export async function preflightBrain(caps: BootCapabilities, modelMeta?: BrainModelMeta, deps?: BrainPreflightDeps): Promise<BrainExecutionProfile>;
export async function preflightBrain(options: BrainPreflightOptions): Promise<BrainExecutionProfile>;
export async function preflightBrain(
  first: BrainPreflightOptions | BootCapabilities,
  second?: BrainModelMeta,
  third?: BrainPreflightDeps,
): Promise<BrainExecutionProfile> {
  const options: BrainPreflightOptions = isCapsArgument(first)
    ? { caps: first, modelMeta: second, ...third }
    : first;
  let caps = options.caps;
  let modelMeta = options.modelMeta ?? {};
  const deps = options;
  if (!caps) caps = await probeBootCapabilities(readBrowserEnvironment());

  const tier = resolveDeviceTier(caps);

  // WebGPU status
  let webgpuStatus: WebGpuStatus;
  const storage = deps.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (deps.webgpuStatus) {
    webgpuStatus = deps.webgpuStatus;
  } else if (isGpuBlacklisted(storage)) {
    webgpuStatus = 'blacklisted';
  } else {
    const probe = await probeWebGpu({ gpu: deps.webgpu, localStorage: storage });
    webgpuStatus = probe.status;
  }
  const backend: BrainExecutionProfile['backend'] =
    webgpuStatus === 'hardware' ? 'webgpu' : caps.hasWasmSimd ? 'wasm-simd' : 'wasm-compat';

  // Opt-in reasons
  const optInReasons: string[] = [];
  if (caps.isIOS) optInReasons.push('ios');
  if (caps.isInAppWebView) optInReasons.push('in-app-webview');
  if (caps.previousBrainCrash) optInReasons.push('previous-crash');
  if (caps.isAndroid && (caps.deviceMemoryGB == null || caps.deviceMemoryGB <= 4)) optInReasons.push('android-low-memory');
  if (caps.connectionHint?.saveData) optInReasons.push('save-data');
  const requiresUserOptIn =
    caps.isIOS ||
    caps.isInAppWebView ||
    caps.previousBrainCrash ||
    (caps.isAndroid && (caps.deviceMemoryGB == null || (caps.deviceMemoryGB ?? 0) <= 4)) ||
    (caps.connectionHint?.saveData ?? false);

  // R2 reachability
  let r2Reachable = deps.r2Reachable;
  let supportsRangeResume = deps.supportsRangeResume;
  const baseUrl = deps.r2BaseUrl;
  if (r2Reachable === undefined || supportsRangeResume === undefined) {
    if (baseUrl) {
      try {
        const head = await (deps.head ?? headAsset)(`${baseUrl.replace(/\/+$/, '')}/manifest.json`, {
          fetchImpl: deps.fetchImpl,
          timeoutMs: 5_000,
        });
        if (r2Reachable === undefined) r2Reachable = true;
        if (supportsRangeResume === undefined) supportsRangeResume = head.acceptRangesBytes;
      } catch {
        if (r2Reachable === undefined) r2Reachable = false;
        if (supportsRangeResume === undefined) supportsRangeResume = false;
      }
    } else {
      if (r2Reachable === undefined) r2Reachable = false;
      if (supportsRangeResume === undefined) supportsRangeResume = false;
    }
  }

  // Cache state
  let cacheState = deps.cacheState;
  let resumeOffsetBytes = deps.resumeOffsetBytes;
  const filename = modelMeta.filename;
  if (cacheState === undefined || resumeOffsetBytes === undefined) {
    if (deps.readCacheState && filename) {
      try {
        const st = await deps.readCacheState(deps.root, filename);
        cacheState = st.ready ? 'ready' : st.partBytes > 0 ? 'partial' : 'none';
        resumeOffsetBytes = st.ready ? 0 : st.partBytes;
      } catch {
        cacheState = cacheState ?? 'none';
        resumeOffsetBytes = resumeOffsetBytes ?? 0;
      }
    } else {
      cacheState = cacheState ?? 'none';
      resumeOffsetBytes = resumeOffsetBytes ?? 0;
    }
  }

  // Quota (R2-B07a2-10): only the missing bytes count against the 1.3x
  // headroom, and unknown size/quota fails conservatively instead of passing.
  let hasEnoughQuota = deps.hasEnoughQuota;
  if (hasEnoughQuota === undefined) {
    const sizeBytes = modelMeta.sizeBytes;
    if (cacheState === 'ready') {
      // Fully cached: no download will run, so storage headroom is not needed.
      hasEnoughQuota = true;
    } else if (sizeBytes == null) {
      hasEnoughQuota = false;
    } else {
      const missingBytes = Math.max(0, sizeBytes - (resumeOffsetBytes ?? 0));
      const est = await (deps.estimate ?? estimateStorage)({ storage: deps.storage });
      const quota = est.quotaBytes;
      const usage = est.usageBytes;
      if (quota == null || usage == null) {
        hasEnoughQuota = false;
      } else {
        hasEnoughQuota = quota - usage >= missingBytes * 1.3;
      }
    }
  }

  const nThreads = resolveThreadCount(caps, tier);
  let n_ctx: number;
  let n_batch: number;
  let kvCacheType: 'f16' | 'q8_0';
  if (tier === 'FULL') {
    n_ctx = 2048;
    n_batch = 512;
    kvCacheType = 'f16';
  } else if (tier === 'CONSERVATIVE') {
    n_ctx = 1024;
    n_batch = 128;
    kvCacheType = 'q8_0';
  } else {
    n_ctx = 768;
    n_batch = 128;
    kvCacheType = 'q8_0';
  }

  const modelVariant: BrainExecutionProfile['modelVariant'] =
    modelMeta.quant === 'Q3_K_M' ? 'q3_k_m' : 'q4_k_m';

  const profile: BrainExecutionProfile = {
    tier,
    // R2-B07a2-10: canRunLocally honours the quota gate, and a device without
    // a cached model cannot run locally when R2 is unreachable either.
    canRunLocally: (hasEnoughQuota ?? true) && (cacheState === 'ready' || (r2Reachable ?? false)),
    requiresUserOptIn,
    optInReasons,
    r2Reachable: r2Reachable ?? false,
    supportsRangeResume: supportsRangeResume ?? false,
    cacheState: cacheState ?? 'none',
    resumeOffsetBytes: resumeOffsetBytes ?? 0,
    hasEnoughQuota: hasEnoughQuota ?? true,
    modelVariant,
    backend,
    webgpuStatus,
    wllamaConfig: {
      n_ctx,
      n_batch,
      n_threads: nThreads,
      kvCacheType,
      disablePromptCache: true,
      enableThinking: false,
    },
    pauseGraphDuringInference: tier !== 'FULL',
  };
  return profile;
}
