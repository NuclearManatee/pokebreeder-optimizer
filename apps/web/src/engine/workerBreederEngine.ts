import {
  DEFAULT_SETTINGS,
  type BreederQueryIR,
  type SessionSettings,
  type BreederEnginePort,
  type EngineErrorCode,
  type EngineTurnResult,
  type ProgressEvent,
  type CatalogItem,
  type CatalogKind,
  type TerminalFieldDescriptor,
  type TerminalPreset,
  type GraphRunner,
  type SolveResponse,
  type QueryExecutionTrace,
  DslParseError,
  deriveEffectiveIr,
  getActiveOverrides,
  selectAbstainMessage,
  formatDsl,
  parseDsl,
  compileQueryToCypher,
  solveBreederQuery,
  mapSolveToTurnResult,
  serializeBrainPayload,
  maxHopsAdjustmentNote,
  TERMINAL_FIELDS,
  TERMINAL_PRESETS,
  searchCatalogItems,
} from '@pokebreeder/core';

import type { ProgressBus } from '@pokebreeder/core';

import dslGbnf from '../../../../contracts/dsl.gbnf?raw';
import promptsContract from '../../../../contracts/prompts.json';

import { probeMockBootCapabilities, type BootCapabilities } from '../infra/boot-capabilities';
import {
  createMockBrainProfile,
  removeCacheKeys,
  safeStorage,
  type BrainExecutionProfile,
  type EyesRuntimeStatus,
  type WebEnginePort,
} from '../infra/create-web-engine';
import { preflightEyes, type EyesPreflightDeps } from '../infra/preflight';
import { loadManifest, type Manifest } from '../infra/manifest';
import { ProgressBusImpl } from '../infra/progressBus';
import { assertReadOnlyCypher } from '../infra/readOnly';
import { releaseStorageLock } from '../infra/storageGuard';
import { InfraError, isInfraError, toInfraError } from '../infra/errors';
import type { MainToWorker, WorkerToMain } from '../infra/workers/relate-protocol';
import {
  buildMemoryOverview,
  OVERVIEW_GROUPS_CYPHER,
  OVERVIEW_MEMBERSHIP_CYPHER,
  OVERVIEW_PAIRS_CYPHER,
  type MemoryOverview,
  type OverviewGroupRow,
  type OverviewMembershipRow,
  type OverviewPairRow,
} from './memory-overview';

/** Shown in every surface that would otherwise boot the seed implicitly. */
export const MEMORY_EJECTED_MESSAGE = 'MEMORY is ejected. Load MEMORY in MODULES before querying.';

// Re-exported so callers/tests can name the options bag.
export interface WorkerBreederEngineOptions {
  r2BaseUrl?: string;
  storageMode?: 'opfs' | 'in-memory';
  safeGuard?: boolean;
  capabilities?: BootCapabilities;
  manifest?: Manifest;
  worker?: Worker;
  workerFactory?: () => Worker;
  progressBus?: ProgressBus;
  autoBoot?: boolean;
  /** Storage-guard injection for `preflightEyes` (tests; defaults to browser globals). */
  preflightDeps?: EyesPreflightDeps;
  /** Local LLM port (wllama worker client in production, a fake in tests). */
  brain?: BrainLlmPort;
}

/** One stateless LLM call. Task A sets `grammar`; Task B streams via `onToken`. */
export interface BrainGenerationRequest {
  system: string;
  prompt: string;
  grammar?: string;
  maxTokens: number;
  temperature: 0;
  repeatPenalty?: number;
  disablePromptCache: true;
  enableThinking: false;
  onToken?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface BrainLlmPort {
  generate(request: BrainGenerationRequest): Promise<string>;
}

/**
 * App-local progress seam (UX spec item 7). The core `BreederEnginePort`
 * contract stays frozen; only `WorkerBreederEngine` exposes the optional
 * `askNaturalLanguageWithProgress` capability.
 */
export type BrainAskPhase = 'task-a' | 'solving' | 'result-ready' | 'task-b';

export interface BrainAskProgress {
  phase: BrainAskPhase;
  /** Populated on `result-ready`: parsed IR + deterministic solver output, before Task B prose. */
  turn?: EngineTurnResult;
}

export type BrainAskProgressListener = (progress: BrainAskProgress) => void;

type BrainProfile = ReturnType<typeof createMockBrainProfile>;

/**
 * Explicit mapping table (R2-B08b-14): worker-side `InfraErrorCode` -> UI
 * `EngineErrorCode`. Documented default: anything unknown (manifest, seed
 * integrity, read-only violation, R2 fetch failure classifying oddly, …)
 * collapses to `WASM_TRAP` so the typed recovery UI always has a class;
 * `R2_UNREACHABLE` is mapped explicitly because fetch failures are the one
 * recovery path with dedicated UI guidance.
 */
const WORKER_CODE_TO_ENGINE: Record<string, EngineErrorCode> = {
  CONTRACT_VERSION_MISMATCH: 'CONTRACT_VERSION_MISMATCH',
  ENTITY_UNRESOLVED: 'ENTITY_UNRESOLVED',
  WASM_TRAP: 'WASM_TRAP',
  OOM_GUARD: 'OOM_GUARD',
  R2_UNREACHABLE: 'R2_UNREACHABLE',
  ABORTED: 'ABORTED',
  MANIFEST_INVALID: 'CONTRACT_VERSION_MISMATCH',
  SEED_INTEGRITY: 'WASM_TRAP',
  READ_ONLY_VIOLATION: 'WASM_TRAP',
  OPFS_UNAVAILABLE: 'WASM_TRAP',
  RANGE_UNSUPPORTED: 'WASM_TRAP',
  INVALID_URL: 'R2_UNREACHABLE',
  PAUSED: 'WASM_TRAP',
};

function mapToEngineErrorCode(code: string): EngineErrorCode {
  return WORKER_CODE_TO_ENGINE[code] ?? 'WASM_TRAP';
}

interface PendingQuery {
  resolve: (rows: unknown[]) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  abortHandler?: () => void;
}

export class WorkerBreederEngine implements WebEnginePort {
  private readonly r2BaseUrl: string;
  private readonly capabilities: BootCapabilities;
  private readonly brainProfile: BrainProfile;
  private readonly bus: ProgressBus;
  private readonly brain: BrainLlmPort | undefined;
  private readonly options: WorkerBreederEngineOptions;

  private worker: Worker | null = null;
  private manifest: Manifest | null = null;
  private storageMode: 'opfs' | 'in-memory';
  /**
   * Boot lifecycle (R2-B08b-8): `failed` is sticky and every query/boot call
   * surfaces the stored typed error instead of sending work into a DB that
   * never opened. `clearAllCache()` returns the engine to `idle`.
   */
  private bootState: 'idle' | 'booting' | 'ready' | 'failed' = 'idle';
  private bootError: EngineErrorCode | null = null;
  private bootErrorMessage: string | null = null;
  private bootPromise: Promise<void> | null = null;
  private bootAwaiter: Promise<void> | null = null;
  private bootResolve: (() => void) | null = null;
  private bootReject: ((err: Error) => void) | null = null;

  /** Preflight warnings persisted for the UI (R2-B08b-4, no silent degradation). */
  private preflightWarnings: string[] = [];
  /** True when the worker reused the committed OPFS seed (ready.cacheHit). */
  private cacheHit: boolean | null = null;

  private readonly pendingQueries = new Map<number, PendingQuery>();
  private queryId = 0;

  private clearResolver: (() => void) | null = null;

  constructor(options: WorkerBreederEngineOptions | string = {}) {
    const opts: WorkerBreederEngineOptions =
      typeof options === 'string' ? { r2BaseUrl: options } : options ?? {};
    this.options = opts;
    this.r2BaseUrl = opts.r2BaseUrl ?? readEnvR2BaseUrl();
    this.capabilities = opts.capabilities ?? probeMockBootCapabilities({ safeGuard: opts.safeGuard });
    const safeGuard = opts.safeGuard ?? this.capabilities.safeGuard;
    this.brainProfile = createMockBrainProfile(safeGuard);
    this.bus = opts.progressBus ?? new ProgressBusImpl();
    this.brain = opts.brain;
    this.storageMode = opts.storageMode ?? 'in-memory';
    if (opts.manifest) this.manifest = opts.manifest;
    if (opts.worker) this.worker = opts.worker;
    if (this.worker) this.attachWorker(this.worker);
    if (opts.autoBoot) this.boot().catch(() => {});
  }

  // WebEnginePort extras
  getCapabilities(): BootCapabilities {
    // R2-B08b-4: the snapshot stays frozen for platform fields, but the
    // storage readout reflects the resolved runtime mode ('ram' is the B08a
    // mock label for the engine's 'in-memory' mode).
    const storageMode = this.storageMode === 'opfs' ? ('opfs' as const) : ('ram' as const);
    return this.capabilities.storageMode === storageMode
      ? this.capabilities
      : { ...this.capabilities, storageMode };
  }
  getBrainProfile(): BrainProfile {
    return this.brainProfile;
  }

  /** Real Eyes runtime identity for the UI status strip and the wasm E2E. */
  getEyesRuntimeStatus(): EyesRuntimeStatus {
    return {
      engineKind: 'worker',
      storageMode: this.storageMode,
      preflightWarnings: [...this.preflightWarnings],
      cacheHit: this.cacheHit,
      state: this.bootState,
    };
  }

  getTerminalSchema(): TerminalFieldDescriptor[] {
    return TERMINAL_FIELDS as TerminalFieldDescriptor[];
  }
  getPresets(): TerminalPreset[] {
    return TERMINAL_PRESETS as TerminalPreset[];
  }
  async searchCatalog(kind: CatalogKind, query: string, limit = 8): Promise<CatalogItem[]> {
    return searchCatalogItems(kind, query, limit);
  }

  subscribeProgress(cb: (ev: ProgressEvent) => void): () => void {
    return this.bus.subscribe(cb);
  }

  private attachWorker(w: Worker): void {
    w.onmessage = (event: MessageEvent<WorkerToMain>) => this.handleWorkerMessage(event.data);
    w.onerror = (event: ErrorEvent) => {
      // R2-B08b-7: a worker crash must never leave promises pending forever.
      this.handleWorkerCrash(event.message);
    };
  }

  /**
   * Worker crash / OOM / termination: reject the boot awaiter and every pending
   * query with WASM_TRAP, drop the worker so a retry can build a fresh one, and
   * mark boot as failed so no query is ever sent into a DB that never opened.
   */
  private handleWorkerCrash(message: string): void {
    const err = new InfraError('WASM_TRAP', message || 'RelateDB worker crashed.');
    for (const pending of this.pendingQueries.values()) {
      pending.reject(err);
    }
    this.pendingQueries.clear();
    this.failBoot('WASM_TRAP', err.message);
    this.bus.emit({ stage: 'error', message: err.message });
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // Already gone.
      }
    }
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.options.workerFactory) {
      const w = this.options.workerFactory();
      this.worker = w;
      this.attachWorker(w);
      return w;
    }
    if (typeof Worker !== 'undefined') {
      try {
        const w = new Worker(new URL('../infra/workers/relate.worker.ts', import.meta.url), { type: 'module' });
        this.worker = w;
        this.attachWorker(w);
        return w;
      } catch {
        return null;
      }
    }
    return null;
  }

  async boot(signal?: AbortSignal): Promise<void> {
    if (this.bootState === 'ready') return;
    if (this.bootState === 'failed') {
      // R2-B08b-8: a failed boot is surfaced consistently; clearing the cache
      // resets the engine to `idle` so an explicit retry is still possible.
      throw new InfraError(
        this.bootError ?? 'WASM_TRAP',
        this.bootErrorMessage ?? 'Engine boot failed.'
      );
    }
    if (this.bootPromise) return this.bootPromise;
    const promise = this.doBoot(signal);
    this.bootPromise = promise;
    try {
      await promise;
    } finally {
      if (this.bootPromise === promise) this.bootPromise = null;
    }
  }

  private async doBoot(signal?: AbortSignal): Promise<void> {
    let resolveBoot!: () => void;
    let rejectBoot!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolveBoot = res;
      rejectBoot = rej;
    });
    this.bootResolve = resolveBoot;
    this.bootReject = rejectBoot;
    this.bootAwaiter = promise;

    try {
      const preflight = await preflightEyes(this.capabilities, this.options.preflightDeps);
      this.preflightWarnings = [...preflight.warnings];
      this.storageMode = (this.options.storageMode ?? preflight.relateStorageMode) as 'opfs' | 'in-memory';
      // R2-B08b-4: in-memory degradation is never silent.
      if (this.storageMode === 'in-memory' && this.preflightWarnings.length > 0) {
        this.bus.emit({
          stage: 'warming_up',
          message: `EPHEMERAL RAM STORE · ${this.preflightWarnings.join(' · ')}`,
        });
      }

      const r2 = this.r2BaseUrl;
      if (!r2) {
        this.failNow('R2_UNREACHABLE', 'No R2 base URL configured for the RelateDB seed.');
      }

      // Load manifest if not provided.
      if (!this.manifest) {
        try {
          this.manifest = await loadManifest(r2);
        } catch (err) {
          const infra = toInfraError(err, 'MANIFEST_INVALID');
          this.failNow(mapToEngineErrorCode(infra.code), infra.message);
        }
      }

      const worker = this.ensureWorker();
      if (!worker) {
        this.failNow('WASM_TRAP', 'RelateDB worker unavailable');
      }

      // R2-B08b-6: thread the signal into boot so an abort during seed
      // hydration actually stops the worker (download + OPFS handles unwind).
      const abortBoot = (): void => {
        worker.postMessage({ type: 'abort' } as MainToWorker);
        this.bootState = 'idle';
        this.bootError = null;
        this.bootErrorMessage = null;
        rejectBoot(new InfraError('ABORTED', 'Boot aborted.'));
        void this.bootAwaiter?.catch(() => {});
        this.bootResolve = null;
        this.bootReject = null;
        this.bootPromise = null;
      };
      if (signal) {
        if (signal.aborted) {
          abortBoot();
          return;
        }
        signal.addEventListener('abort', abortBoot, { once: true });
      }

      const seed = this.manifest.database.seed;
      const bootMsg: MainToWorker = {
        type: 'boot',
        storageMode: this.storageMode,
        seed: { url: seed.url, filename: seed.filename, sizeBytes: seed.sizeBytes, sha256: seed.sha256 },
        manifestSeedSha256: seed.sha256,
        uncompressedSizeBytes: seed.uncompressedSizeBytes,
        r2BaseUrl: r2,
        forceSeedMismatch: false,
      };
      worker.postMessage(bootMsg);

      // Wait for ready/error/trap/aborted.
      await promise;
      if (signal) signal.removeEventListener('abort', abortBoot);
      this.bootState = 'ready';
      this.bootError = null;
      this.bootErrorMessage = null;
      this.bootAwaiter = null;
      this.bus.emit({
        stage: 'ready',
        message:
          this.storageMode === 'in-memory'
            ? `EPHEMERAL RAM STORE · ${this.preflightWarnings.join(' · ') || 'restricted storage'}`
            : 'Eyes Ready',
      });
    } catch (err) {
      // A user-initiated abort keeps the engine retryable (idle); only real
      // failures mark boot as failed. Either way `boot()` must reject so no
      // caller proceeds against an unbooted engine.
      if (!isInfraError(err) || err.code !== 'ABORTED') {
        const infra = toInfraError(err);
        this.failBoot(mapToEngineErrorCode(infra.code), infra.message);
      }
      throw err;
    }
  }

  /** Marks boot failed and throws so `boot()` rejects with the typed error. */
  private failNow(code: EngineErrorCode, message: string): never {
    this.failBoot(code, message);
    throw new InfraError(code, message);
  }

  /** Marks boot as failed and rejects any pending boot awaiter (R2-B08b-8). */
  private failBoot(code: EngineErrorCode, message: string): void {
    this.bootState = 'failed';
    this.bootError = code;
    this.bootErrorMessage = message;
    if (this.bootReject) {
      this.bootReject(new InfraError(code, message));
      // The awaiter is surfaced through boot()'s rejection; never leave the
      // awaiter itself as an unhandled rejection.
      void this.bootAwaiter?.catch(() => {});
    }
    this.bootResolve = null;
    this.bootReject = null;
    this.bootPromise = null;
    this.bootAwaiter = null;
  }

  private handleWorkerMessage(message: WorkerToMain): void {
    if (message.type === 'progress') {
      this.bus.emit(message.event);
      return;
    }
    if (message.type === 'ready') {
      this.storageMode = message.storageMode;
      this.cacheHit = message.cacheHit;
      if (this.bootResolve) {
        this.bootResolve();
        this.bootResolve = null;
        this.bootReject = null;
      }
      return;
    }
    if (message.type === 'result') {
      const pending = this.pendingQueries.get(message.id);
      if (pending) {
        this.pendingQueries.delete(message.id);
        if (pending.abortHandler && pending.signal) {
          pending.signal.removeEventListener('abort', pending.abortHandler);
        }
        pending.resolve(message.rows);
      }
      return;
    }
    if (message.type === 'error') {
      if (typeof message.id === 'number') {
        const pending = this.pendingQueries.get(message.id);
        if (pending) {
          this.pendingQueries.delete(message.id);
          if (pending.abortHandler && pending.signal) {
            pending.signal.removeEventListener('abort', pending.abortHandler);
          }
          pending.reject(new InfraError(mapToEngineErrorCode(message.code), message.message));
        }
        return;
      }
      // boot-level error
      if (this.bootReject) {
        this.failBoot(mapToEngineErrorCode(message.code), message.message);
      } else if (this.bootState !== 'failed') {
        this.bus.emit({ stage: 'error', message: message.message });
      }
      return;
    }
    if (message.type === 'trap') {
      if (typeof message.id === 'number') {
        const pending = this.pendingQueries.get(message.id);
        if (pending) {
          this.pendingQueries.delete(message.id);
          if (pending.abortHandler && pending.signal) {
            pending.signal.removeEventListener('abort', pending.abortHandler);
          }
          pending.reject(new InfraError('WASM_TRAP', message.message));
        }
        return;
      }
      if (this.bootReject) {
        this.failBoot('WASM_TRAP', message.message);
      }
      return;
    }
    if (message.type === 'aborted') {
      // The worker acked a fully unwound boot. If the abort raced ahead of the
      // main-thread listener, settle the boot awaiter here and stay retryable.
      if (this.bootReject) {
        this.bootState = 'idle';
        this.bootError = null;
        this.bootErrorMessage = null;
        this.bootReject(new InfraError('ABORTED', 'Boot aborted.'));
        void this.bootAwaiter?.catch(() => {});
        this.bootResolve = null;
        this.bootReject = null;
        this.bootPromise = null;
      }
      return;
    }
    if (message.type === 'cleared') {
      if (this.clearResolver) {
        this.clearResolver();
        this.clearResolver = null;
      }
      this.bootState = 'idle';
      this.bootPromise = null;
      this.bootAwaiter = null;
      this.bootError = null;
      this.bootErrorMessage = null;
      return;
    }
  }

  /**
   * MEMORY gate: queries may only run once the manual MEMORY boot has started
   * (in flight) or finished. A query on an ejected engine never starts the seed
   * download. A `failed` boot is still routed to its stored typed error.
   */
  private memoryAccessible(): boolean {
    return this.bootState !== 'idle' || this.bootPromise !== null;
  }

  private memoryEjectedTurn(): EngineTurnResult {
    // EngineErrorCode is frozen in core; the message carries the real reason.
    return { kind: 'error', errorCode: 'WASM_TRAP', message: MEMORY_EJECTED_MESSAGE };
  }

  /**
   * Fixed, read-only overview of the Egg Group structure (app-local capability,
   * not part of BreederEnginePort). Two fixed Cypher aggregations; no raw
   * Pokémon nodes and no caller-supplied query text.
   */
  async getMemoryOverview(signal?: AbortSignal): Promise<MemoryOverview> {
    const groupRows = await this.runWorkerQuery(OVERVIEW_GROUPS_CYPHER, undefined, signal);
    const pairRows = await this.runWorkerQuery(OVERVIEW_PAIRS_CYPHER, undefined, signal);
    // Family memberships only power the drill-down association connectors:
    // a failure degrades them, it must never take the whole overview down.
    let membershipRows: unknown[] = [];
    try {
      membershipRows = await this.runWorkerQuery(OVERVIEW_MEMBERSHIP_CYPHER, undefined, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      membershipRows = [];
    }
    const groups: OverviewGroupRow[] = groupRows.map((row) => {
      const record = row as Record<string, unknown>;
      return { slug: String(record.slug ?? ''), name: String(record.name ?? '') };
    });
    const pairs: OverviewPairRow[] = pairRows.map((row) => {
      const record = row as Record<string, unknown>;
      return { a: String(record.a ?? ''), b: String(record.b ?? ''), families: Number(record.families ?? 0) };
    });
    const memberships: OverviewMembershipRow[] = membershipRows.map((row) => {
      const record = row as Record<string, unknown>;
      return { family: String(record.family ?? ''), slug: String(record.slug ?? '') };
    });
    return buildMemoryOverview(groups, pairs, memberships);
  }

  private async runWorkerQuery(cypher: string, params: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<unknown[]> {
    if (signal?.aborted) {
      throw new InfraError('ABORTED', 'Request aborted');
    }
    if (!this.memoryAccessible()) {
      throw new InfraError('MEMORY_EJECTED', MEMORY_EJECTED_MESSAGE);
    }
    await this.boot(signal);
    if (this.bootState === 'failed') {
      throw new InfraError(
        this.bootError ?? 'WASM_TRAP',
        this.bootErrorMessage ?? 'Engine boot failed.'
      );
    }
    const worker = this.worker ?? this.ensureWorker();
    if (!worker) {
      throw new InfraError('R2_UNREACHABLE', 'No worker available');
    }

    const id = ++this.queryId;
    let abortHandler: (() => void) | null = null;
    try {
      return await new Promise<unknown[]>((resolve, reject) => {
        const pending: PendingQuery = {
          resolve: (rows) => resolve(rows as unknown[]),
          reject,
          signal,
        };
        abortHandler = () => {
          this.pendingQueries.delete(id);
          // R2-B08b-6: tell the worker to unwind the in-flight query too.
          worker.postMessage({ type: 'abort' } as MainToWorker);
          reject(new InfraError('ABORTED', 'Request aborted'));
        };
        pending.abortHandler = abortHandler;
        if (signal) signal.addEventListener('abort', abortHandler, { once: true });
        this.pendingQueries.set(id, pending);
        worker.postMessage({ type: 'query', id, cypher, params } as MainToWorker);
      });
    } finally {
      if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
    }
  }

  async runReadOnlyCypher(cypher: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) {
      throw new InfraError('ABORTED', 'Request aborted');
    }
    assertReadOnlyCypher(cypher);
    const rows = await this.runWorkerQuery(cypher, undefined, signal);
    return rows;
  }

  async solveStructured(
    query: BreederQueryIR,
    sessionSettings: SessionSettings = DEFAULT_SETTINGS,
    signal?: AbortSignal
  ): Promise<EngineTurnResult> {
    if (signal?.aborted) {
      return { kind: 'error', errorCode: 'ABORTED', message: 'Request aborted.' };
    }
    if (!this.memoryAccessible()) return this.memoryEjectedTurn();

    try {
      await this.boot(signal);
    } catch (err) {
      const infra = toInfraError(err);
      return { kind: 'error', errorCode: mapToEngineErrorCode(infra.code), message: infra.message };
    }

    if (signal?.aborted) {
      return { kind: 'error', errorCode: 'ABORTED', message: 'Request aborted.' };
    }

    // replicate mock derivation
    const effectiveIR = deriveEffectiveIr(query, sessionSettings);
    const dslText = formatDsl(effectiveIR, sessionSettings);
    const activeOverrides = getActiveOverrides(effectiveIR, sessionSettings);
    const maxHopsAdjustment = maxHopsAdjustmentNote(
      query.constraints.maxHops,
      effectiveIR.constraints.maxHops,
      sessionSettings.maxHops
    );

    this.bus.emit({ stage: 'ir_parsed', message: `Mode: ${effectiveIR.intent}` });

    if (effectiveIR.intent === 'abstain') {
      const reason = effectiveIR.abstainReason ?? 'off_topic';
      this.bus.emit({ stage: 'ready', message: 'Eyes Ready' });
      return {
        kind: 'abstained',
        query: effectiveIR,
        reason,
        staticMessage: selectAbstainMessage(reason, dslText),
        trace: {
          origin: 'guided-terminal',
          dslText,
          cypherQuery: null,
          activeOverrides,
          maxHopsAdjustment,
          timingsMs: { compile: 1, db: 0, solve: 0 },
        },
      };
    }

    try {
      // R2-B08b-12: real measurements — the trace is a user-facing
      // transparency surface, so compile/db/solve are timed, not fabricated.
      const compileStart = nowMs();
      const plan = compileQueryToCypher(effectiveIR);
      const compileMs = Math.round(nowMs() - compileStart);

      let dbMs = 0;
      const solveStart = nowMs();
      const runner: GraphRunner = {
        query: async <T = Record<string, unknown>>(cypher: string, params?: Record<string, unknown>) => {
          const dbStart = nowMs();
          const rows = await this.runWorkerQuery(cypher, params, signal);
          dbMs += nowMs() - dbStart;
          return rows as T[];
        },
      };
      const solve = await solveBreederQuery(effectiveIR, runner);
      const solveMs = Math.round(nowMs() - solveStart);

      const trace: QueryExecutionTrace = {
        origin: 'guided-terminal',
        dslText,
        cypherQuery: plan.cypher,
        cypherParams: plan.params,
        activeOverrides,
        maxHopsAdjustment,
        timingsMs: {
          compile: compileMs,
          db: Math.round(dbMs),
          solve: Math.max(0, solveMs - Math.round(dbMs)),
        },
      };
      this.bus.emit({ stage: 'ready', message: 'Eyes Ready' });
      return mapSolveToTurnResult(effectiveIR, solve, trace);
    } catch (err) {
      if (signal?.aborted) {
        return { kind: 'error', errorCode: 'ABORTED', message: 'Request aborted.' };
      }
      const infra = toInfraError(err);
      return { kind: 'error', errorCode: mapToEngineErrorCode(infra.code), message: infra.message };
    }
  }

  async askNaturalLanguage(
    prompt: string,
    opts: {
      brainTier: 'silly' | 'plus';
      sessionSettings: SessionSettings;
      onToken?: (chunk: string) => void;
    },
    signal?: AbortSignal
  ): Promise<EngineTurnResult> {
    return this.runAsk(prompt, opts, signal);
  }

  /**
   * Optional Worker-only capability: same stateless Task A/B orchestration as
   * `askNaturalLanguage`, plus app-local phase callbacks so the UI can refresh
   * Graph/Results as soon as Task A parsing + the deterministic solve finish,
   * before Task B prose streams. SessionSettings stay read-only, the K = 1
   * Brain payload, the 6-hex nonce and the abstain short-circuit are intact.
   */
  async askNaturalLanguageWithProgress(
    prompt: string,
    opts: {
      brainTier: 'silly' | 'plus';
      sessionSettings: SessionSettings;
      onToken?: (chunk: string) => void;
    },
    signal: AbortSignal | undefined,
    onProgress?: BrainAskProgressListener
  ): Promise<EngineTurnResult> {
    return this.runAsk(prompt, opts, signal, onProgress);
  }

  async bootMemory(): Promise<void> {
    // Boot-only path (UX spec item 1): seed the RelateDB worker and wait for
    // readiness. No preset solve, no sample chain, no SessionSettings change.
    await this.boot();
  }

  private async runAsk(
    prompt: string,
    opts: {
      brainTier: 'silly' | 'plus';
      sessionSettings: SessionSettings;
      onToken?: (chunk: string) => void;
    },
    signal?: AbortSignal,
    onProgress?: BrainAskProgressListener
  ): Promise<EngineTurnResult> {
    const aborted = (): EngineTurnResult => ({
      kind: 'error',
      errorCode: 'ABORTED',
      message: 'Request aborted.',
    });

    if (signal?.aborted) return aborted();
    if (!this.brain) {
      return {
        kind: 'error',
        errorCode: 'OOM_GUARD',
        message: 'Local Brain is unavailable in this build. Use the Guided Breeder.',
      };
    }
    // Checked before Task A so an ejected MEMORY never spends an LLM turn or boots the seed.
    if (!this.memoryAccessible()) return this.memoryEjectedTurn();

    let llmTaskA = 0;
    let llmTaskB = 0;

    // ---- Task A: DSL with GBNF (stateless, cache off, thinking off) --------
    onProgress?.({ phase: 'task-a' });
    const taskAStart = nowMs();
    let dslText: string;
    try {
      dslText = await this.brain.generate({
        system: promptsContract.tasks.dsl.system_prompt,
        prompt,
        grammar: dslGbnf,
        maxTokens: promptsContract.tasks.dsl.max_tokens,
        temperature: 0,
        repeatPenalty: promptsContract.tasks.dsl.repeat_penalty,
        disablePromptCache: true,
        enableThinking: false,
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      return this.mapBrainFailure(err, signal);
    }
    llmTaskA = Math.round(nowMs() - taskAStart);
    if (signal?.aborted) return aborted();

    // ---- Parse + overlay SessionSettings (never mutating them) -----------
    let ir: BreederQueryIR;
    let activeOverrides: QueryExecutionTrace['activeOverrides'];
    let maxHopsAdjustment: QueryExecutionTrace['maxHopsAdjustment'];
    try {
      const parsed = parseDsl(dslText, opts.sessionSettings);
      ir = deriveEffectiveIr(parsed, opts.sessionSettings);
      activeOverrides = getActiveOverrides(ir, opts.sessionSettings);
      maxHopsAdjustment = maxHopsAdjustmentNote(
        parsed.constraints.maxHops,
        ir.constraints.maxHops,
        opts.sessionSettings.maxHops
      );
    } catch (err) {
      const code =
        err instanceof DslParseError && err.code === 'ENTITY_UNRESOLVED' ? 'ENTITY_UNRESOLVED' : 'WASM_TRAP';
      return {
        kind: 'error',
        errorCode: code,
        message: err instanceof Error ? err.message : String(err),
      };
    }

    // ---- Deterministic abstain short-circuit (zero DB, zero Task B) ------
    this.bus.emit({ stage: 'ir_parsed', message: `Mode: ${ir.intent}` });

    if (ir.intent === 'abstain') {
      const reason = ir.abstainReason ?? 'off_topic';
      const abstainTurn: EngineTurnResult = {
        kind: 'abstained',
        query: ir,
        reason,
        staticMessage: selectAbstainMessage(reason, prompt),
        trace: {
          origin: 'brain',
          dslText,
          cypherQuery: null,
          activeOverrides,
          maxHopsAdjustment,
          timingsMs: { llmTaskA, compile: 0, db: 0, solve: 0 },
        },
      };
      // Static refusal appears immediately; there is no streaming state.
      onProgress?.({ phase: 'result-ready', turn: abstainTurn });
      return abstainTurn;
    }

    // ---- RelateDB solve -> full solutions in Eyes + K = 1 payload --------
    onProgress?.({ phase: 'solving' });
    let plan!: ReturnType<typeof compileQueryToCypher>;
    let solve!: SolveResponse;
    let compileMs = 0;
    let solveMs = 0;
    let dbMs = 0;
    try {
      const compileStart = nowMs();
      plan = compileQueryToCypher(ir);
      compileMs = Math.round(nowMs() - compileStart);

      const solveStart = nowMs();
      const runner: GraphRunner = {
        query: async <T = Record<string, unknown>>(cypher: string, params?: Record<string, unknown>) => {
          const dbStart = nowMs();
          const rows = await this.runWorkerQuery(cypher, params, signal);
          dbMs += nowMs() - dbStart;
          return rows as T[];
        },
      };
      solve = await solveBreederQuery(ir, runner);
      solveMs = Math.round(nowMs() - solveStart);
    } catch (err) {
      return this.mapBrainFailure(err, signal);
    }
    if (signal?.aborted) return aborted();

    const serializedPayload = serializeBrainPayload(solve.brainPayload);

    // Intermediate turn (parsed IR + solver output, no prose yet) so the UI can
    // refresh Graph/Results before Task B completes.
    const intermediateTrace: QueryExecutionTrace = {
      origin: 'brain',
      dslText,
      cypherQuery: plan.cypher,
      cypherParams: plan.params,
      activeOverrides,
      maxHopsAdjustment,
      timingsMs: {
        llmTaskA,
        compile: compileMs,
        db: Math.round(dbMs),
        solve: Math.max(0, solveMs - Math.round(dbMs)),
      },
    };
    onProgress?.({
      phase: 'result-ready',
      turn: mapSolveToTurnResult(ir, solve, intermediateTrace),
    });

    // ---- Task B: prose over the nonce-delimited Top-1 payload ------------
    onProgress?.({ phase: 'task-b' });
    const taskBStart = nowMs();
    let prose: string;
    try {
      prose = await this.brain.generate({
        system: promptsContract.tasks.prose.system_prompt,
        prompt: `${prompt}\n\n${serializedPayload}`,
        maxTokens: promptsContract.tasks.prose.max_tokens,
        temperature: 0,
        repeatPenalty: promptsContract.tasks.prose.repeat_penalty,
        disablePromptCache: true,
        enableThinking: false,
        onToken: (chunk) => {
          if (!signal?.aborted) opts.onToken?.(chunk);
        },
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      return this.mapBrainFailure(err, signal);
    }
    llmTaskB = Math.round(nowMs() - taskBStart);
    if (signal?.aborted) return aborted();

    const trace: QueryExecutionTrace = {
      origin: 'brain',
      dslText,
      cypherQuery: plan.cypher,
      cypherParams: plan.params,
      activeOverrides,
      maxHopsAdjustment,
      timingsMs: {
        llmTaskA,
        compile: compileMs,
        db: Math.round(dbMs),
        solve: Math.max(0, solveMs - Math.round(dbMs)),
        llmTaskB,
      },
    };

    return mapSolveToTurnResult(ir, solve, trace, prose);
  }

  private mapBrainFailure(err: unknown, signal?: AbortSignal): Extract<EngineTurnResult, { kind: 'error' }> {
    const isAbort =
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError');
    if (isAbort) {
      return { kind: 'error', errorCode: 'ABORTED', message: 'Request aborted.' };
    }
    const infra = toInfraError(err);
    return { kind: 'error', errorCode: mapToEngineErrorCode(infra.code), message: infra.message };
  }

  async clearAllCache(): Promise<void> {
    removeCacheKeys(safeStorage('local'));
    removeCacheKeys(safeStorage('session'));
    // Boot first so the worker knows the real storage mode (its clear path
    // deletes OPFS artifacts only when it booted/was told it owns OPFS).
    try {
      await this.boot();
    } catch {
      // A failed boot must not block the cache clear.
    }
    if (this.worker) {
      await new Promise<void>((resolve) => {
        this.clearResolver = resolve;
        this.worker!.postMessage({ type: 'clear' } as MainToWorker);
        setTimeout(() => {
          if (this.clearResolver) {
            this.clearResolver();
            this.clearResolver = null;
          }
        }, 2000);
      });
    }
    // R2-B08b-9: release the tab's storage lock after the OPFS clear so the
    // next boot's preflight re-acquires it instead of self-detecting a fake
    // multi-tab conflict and silently degrading to in-memory.
    releaseStorageLock();
  }
}

/** Reads the build-time R2 origin (set by Vite / the lab build). */
function readEnvR2BaseUrl(): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_R2_PUBLIC_URL ?? '';
  } catch {
    return '';
  }
}

// Helpers
function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}


