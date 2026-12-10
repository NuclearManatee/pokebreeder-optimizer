import { MockBreederEngine } from '@pokebreeder/core';
import type { BreederEnginePort, CatalogItem, CatalogKind, ProgressEvent, TerminalFieldDescriptor, TerminalPreset } from '@pokebreeder/core';
import { probeMockBootCapabilities, type BootCapabilities } from './boot-capabilities';
import type { BrainExecutionProfile as _BrainExecutionProfile } from './types';
import { buildMemoryOverview, type MemoryOverview } from '../engine/memory-overview';
/** App cache keys only; never settings, reduced-motion, or OPFS artifacts. */
const CACHE_KEY_PREFIX = 'pokebreeder_cache_';

export type BrainExecutionProfile = _BrainExecutionProfile;

export interface CreateWebEngineOptions {
  safeGuard?: boolean;
}

/**
 * Real Eyes runtime identity + storage state, exposed so the UI (status strip,
 * `?diag=1` readouts) and the wasm E2E can distinguish the Worker/WASM engine
 * from the mock and assert OPFS vs in-memory degradation (R2-B08b-2/-4).
 */
export interface EyesRuntimeStatus {
  engineKind: 'worker' | 'mock';
  /** `'ram'` is the B08a mock-only mode; workers resolve `'opfs' | 'in-memory'`. */
  storageMode: 'opfs' | 'in-memory' | 'ram';
  /** Preflight warnings (MULTI_TAB_DETECTED, EPHEMERAL_RAM_STORE, …). */
  preflightWarnings: readonly string[];
  /** True when the DB was reused from OPFS (no hydration); null until a boot reports it. */
  cacheHit: boolean | null;
  /** Boot lifecycle so the UI never shows a storage readout before preflight resolved. */
  state: 'idle' | 'booting' | 'ready' | 'failed';
}

/**
 * Web-side engine port. All DSL/Cypher/solver internals stay inside
 * MockBreederEngine; React only ever sees this interface (domain-ui-decoupling §2.3).
 */
export interface WebEnginePort extends BreederEnginePort {
  getCapabilities(): BootCapabilities;
  getBrainProfile(): BrainExecutionProfile;
  /** Optional so injected test engines never have to fake runtime state. */
  getEyesRuntimeStatus?(): EyesRuntimeStatus;
  clearAllCache(): Promise<void>;
  /**
   * Boot-only MEM-A readiness path (UX spec item 1): the mock's in-memory
   * solver is immediately ready, so this resolves without any solve.
   */
  bootMemory(): Promise<void>;
  /** Optional app-local overview (Egg Group aggregate); absent on engines without MEMORY. */
  getMemoryOverview?(signal?: AbortSignal): Promise<MemoryOverview>;
}

/** Deterministic small overview for the in-memory mock (no seed, no Cypher). */
const MOCK_OVERVIEW = buildMemoryOverview(
  [
    { slug: 'monster', name: 'Monster' },
    { slug: 'water1', name: 'Water 1' },
    { slug: 'field', name: 'Field' },
    { slug: 'ditto', name: 'Ditto' },
  ],
  [
    { a: 'monster', b: 'water1', families: 2 },
    { a: 'monster', b: 'field', families: 1 },
    { a: 'water1', b: 'field', families: 1 },
  ]
);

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

export function safeStorage(which: 'local' | 'session'): Storage | null {
  try {
    if (which === 'local' && typeof localStorage !== 'undefined') return localStorage;
    if (which === 'session' && typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    // Access can throw on opaque origins; there is nothing to clear then.
  }
  return null;
}

export function removeCacheKeys(storage: Storage | null): void {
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
  const capabilities = probeMockBootCapabilities({ safeGuard: options.safeGuard });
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
    getEyesRuntimeStatus: (): EyesRuntimeStatus => ({
      engineKind: 'mock',
      storageMode: capabilities.storageMode,
      preflightWarnings: [],
      cacheHit: null,
      state: 'ready',
    }),
    async clearAllCache(): Promise<void> {
      removeCacheKeys(safeStorage('local'));
      removeCacheKeys(safeStorage('session'));
    },
    // In-memory mock solver: no seed download, no worker boot — ready on demand.
    async bootMemory(): Promise<void> {},
    async getMemoryOverview(): Promise<MemoryOverview> {
      return MOCK_OVERVIEW;
    },
  };
}
