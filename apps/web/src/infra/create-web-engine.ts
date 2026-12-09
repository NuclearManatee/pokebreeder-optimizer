import { MockBreederEngine } from '@pokebreeder/core';
import type { BreederEnginePort, CatalogItem, CatalogKind, ProgressEvent, TerminalFieldDescriptor, TerminalPreset } from '@pokebreeder/core';
import { probeBootCapabilities, type BootCapabilities } from './boot-capabilities';

/** App cache keys only; never settings, reduced-motion, or OPFS artifacts. */
const CACHE_KEY_PREFIX = 'pokebreeder_cache_';

/**
 * Mirrors domain-infra-wasm-r2 §2.3. Defined here because the shared L0
 * `infra/types.ts` has not published this name yet; structurally identical,
 * so it stays assignable when that export lands.
 */
export interface BrainExecutionProfile {
  tier: 'FULL' | 'CONSERVATIVE' | 'SAFE_GUARD';
  canRunLocally: boolean;
  requiresUserOptIn: boolean;
  optInReasons: string[];
  r2Reachable: boolean;
  supportsRangeResume: boolean;
  cacheState: 'ready' | 'partial' | 'none';
  resumeOffsetBytes: number;
  hasEnoughQuota: boolean;
  modelVariant: 'q4_k_m' | 'q3_k_m';
  backend: 'webgpu' | 'wasm-simd' | 'wasm-compat';
  webgpuStatus: 'hardware' | 'software-rejected' | 'unavailable' | 'blacklisted';
  wllamaConfig: {
    n_ctx: number;
    n_batch: number;
    n_threads: number;
    kvCacheType: 'f16' | 'q8_0';
    disablePromptCache: true;
    enableThinking: false;
  };
  pauseGraphDuringInference: boolean;
}

export interface CreateWebEngineOptions {
  safeGuard?: boolean;
}

/**
 * Web-side engine port. All DSL/Cypher/solver internals stay inside
 * MockBreederEngine; React only ever sees this interface (domain-ui-decoupling §2.3).
 */
export interface WebEnginePort extends BreederEnginePort {
  getCapabilities(): BootCapabilities;
  getBrainProfile(): BrainExecutionProfile;
  clearAllCache(): Promise<void>;
}

/**
 * B08a has no wllama worker and no R2 weights. The profile is honestly
 * "brain unavailable" while remaining structurally compatible with the
 * domain-infra-wasm-r2 §2.3 `BrainExecutionProfile` contract.
 */
export function createMockBrainProfile(safeGuard = false): BrainExecutionProfile {
  return {
    tier: safeGuard ? 'SAFE_GUARD' : 'FULL',
    canRunLocally: false,
    requiresUserOptIn: true,
    optInReasons: ['Local Brain weights are not wired in the B08a mock build.'],
    r2Reachable: false,
    supportsRangeResume: false,
    cacheState: 'none',
    resumeOffsetBytes: 0,
    hasEnoughQuota: false,
    modelVariant: 'q4_k_m',
    backend: 'wasm-simd',
    webgpuStatus: 'unavailable',
    wllamaConfig: {
      n_ctx: 768,
      n_batch: 128,
      n_threads: 1,
      kvCacheType: 'q8_0',
      disablePromptCache: true,
      enableThinking: false,
    },
    pauseGraphDuringInference: false,
  };
}

function safeStorage(which: 'local' | 'session'): Storage | null {
  try {
    if (which === 'local' && typeof localStorage !== 'undefined') return localStorage;
    if (which === 'session' && typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    // Access can throw on opaque origins; there is nothing to clear then.
  }
  return null;
}

function removeCacheKeys(storage: Storage | null): void {
  if (!storage) return;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(CACHE_KEY_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch {
      // Best-effort: a blocked removal must not reject the whole clear.
    }
  }
}

export function createWebEngine(options: CreateWebEngineOptions = {}): WebEnginePort {
  const mock = new MockBreederEngine({ safeGuard: options.safeGuard ?? false });
  const capabilities = probeBootCapabilities({ safeGuard: options.safeGuard });
  const brainProfile = createMockBrainProfile(capabilities.safeGuard);

  return {
    getTerminalSchema: (): TerminalFieldDescriptor[] => mock.getTerminalSchema(),
    getPresets: (): TerminalPreset[] => mock.getPresets(),
    searchCatalog: (kind: CatalogKind, query: string, limit?: number): Promise<CatalogItem[]> =>
      mock.searchCatalog(kind, query, limit),
    solveStructured: (query, settings, signal) => mock.solveStructured(query, settings, signal),
    askNaturalLanguage: (prompt, opts, signal) => mock.askNaturalLanguage(prompt, opts, signal),
    runReadOnlyCypher: (cypher: string, signal?: AbortSignal): Promise<unknown> =>
      mock.runReadOnlyCypher(cypher, signal),
    subscribeProgress: (cb: (ev: ProgressEvent) => void): (() => void) => mock.subscribeProgress(cb),

    getCapabilities: (): BootCapabilities => capabilities,
    getBrainProfile: (): BrainExecutionProfile => brainProfile,
    async clearAllCache(): Promise<void> {
      removeCacheKeys(safeStorage('local'));
      removeCacheKeys(safeStorage('session'));
    },
  };
}
