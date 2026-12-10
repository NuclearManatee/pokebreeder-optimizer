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
  createProgressBus,
  TERMINAL_FIELDS,
  TERMINAL_PRESETS,
  searchCatalogItems,
} from '@pokebreeder/core';

import type { ProgressBus } from '@pokebreeder/core';

import dslGbnf from '../../../../contracts/dsl.gbnf?raw';
import promptsContract from '../../../../contracts/prompts.json';

import { probeBootCapabilities, type BootCapabilities } from '../infra/boot-capabilities';
import type { WebEnginePort, BrainExecutionProfile } from '../infra/create-web-engine';
import { preflightEyes } from '../infra/preflight';
import { loadManifest, type Manifest } from '../infra/manifest';
import { ProgressBusImpl } from '../infra/progressBus';
import { assertReadOnlyCypher } from '../infra/readOnly';
import { InfraError, toInfraError } from '../infra/errors';
import type { MainToWorker, WorkerToMain } from '../infra/workers/relate-protocol';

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

// Avoid importing createMockBrainProfile from create-web-engine (circular-ish); define locally.
function createMockBrainProfile(safeGuard = false): BrainExecutionProfile {
  return {
    tier: (safeGuard ? 'SAFE_GUARD' : 'FULL') as 'FULL' | 'CONSERVATIVE' | 'SAFE_GUARD',
    canRunLocally: false,
    requiresUserOptIn: true,
    optInReasons: ['Local Brain weights are not wired in the B08b Eyes build.'],
    r2Reachable: false,
    supportsRangeResume: false,
    cacheState: 'none' as const,
    resumeOffsetBytes: 0,
    hasEnoughQuota: false,
    modelVariant: 'q4_k_m' as const,
    backend: 'wasm-simd' as const,
    webgpuStatus: 'unavailable' as const,
    wllamaConfig: {
      n_ctx: 768,
      n_batch: 128,
      n_threads: 1,
      kvCacheType: 'q8_0' as const,
      disablePromptCache: true as const,
      enableThinking: false as const,
    },
    pauseGraphDuringInference: false,
  };
}

type BrainProfile = ReturnType<typeof createMockBrainProfile>;

// Local copy of the mock's maxHops adjustment note helper.
function maxHopsAdjustmentNote(
  requested: BreederQueryIR['constraints']['maxHops'],
  effective: BreederQueryIR['constraints']['maxHops'],
  sessionMaxHops: SessionSettings['maxHops']
): { requested: 1 | 2 | 3; effective: 1 | 2 | 3; direction: 'capped-by-settings' | 'per-turn-tightened' } | undefined {
  if (requested > effective) {
    return { requested, effective, direction: 'capped-by-settings' };
  }
  if (effective < sessionMaxHops) {
    return { requested, effective, direction: 'per-turn-tightened' };
  }
  return undefined;
}

function mapToEngineErrorCode(code: string): EngineErrorCode {
  const engineCodes: EngineErrorCode[] = [
    'CONTRACT_VERSION_MISMATCH',
    'ENTITY_UNRESOLVED',
    'WASM_TRAP',
    'OOM_GUARD',
    'R2_UNREACHABLE',
    'ABORTED',
  ];
  if (engineCodes.includes(code as EngineErrorCode)) return code as EngineErrorCode;
  if (code === 'ABORTED') return 'ABORTED';
  if (code === 'R2_UNREACHABLE') return 'R2_UNREACHABLE';
  if (code === 'OOM_GUARD') return 'OOM_GUARD';
  if (code === 'ENTITY_UNRESOLVED') return 'ENTITY_UNRESOLVED';
  if (code === 'CONTRACT_VERSION_MISMATCH') return 'CONTRACT_VERSION_MISMATCH';
  return 'WASM_TRAP';
}

function removeCacheKeys(storage: Storage | null): void {
  if (!storage) return;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith('pokebreeder_cache_')) keys.push(key);
  }
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch {
      // best effort
    }
  }
}

interface PendingQuery {
  resolve: (rows: unknown[]) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  abortHandler?: () => void;
}

export class WorkerBreederEngine implements WebEnginePort {
  // WebEnginePort-ish extras
  private readonly r2BaseUrl: string;
  private readonly safeGuard: boolean;
  private readonly capabilities: BootCapabilities;
  private readonly brainProfile: BrainProfile;
  private readonly bus: ProgressBus;
  private readonly brain: BrainLlmPort | undefined;
  private readonly options: WorkerBreederEngineOptions;

  private worker: Worker | null = null;
  private manifest: Manifest | null = null;
  private storageMode: 'opfs' | 'in-memory';
  private booted = false;
  private bootPromise: Promise<void> | null = null;
  private bootError: EngineErrorCode | null = null;
  private bootResolve: (() => void) | null = null;
  private bootReject: ((err: Error) => void) | null = null;

  private readonly pendingQueries = new Map<number, PendingQuery>();
  private queryId = 0;

  private clearResolver: (() => void) | null = null;

  constructor(options: WorkerBreederEngineOptions | string = {}) {
    const opts: WorkerBreederEngineOptions =
      typeof options === 'string' ? { r2BaseUrl: options } : options ?? {};
    this.options = opts;
    this.r2BaseUrl = opts.r2BaseUrl ?? (typeof import.meta !== 'undefined' ? (import.meta as any).env?.VITE_R2_PUBLIC_URL ?? '' : '');
    this.capabilities = opts.capabilities ?? probeBootCapabilities({ safeGuard: opts.safeGuard });
    this.safeGuard = opts.safeGuard ?? this.capabilities.safeGuard;
    this.brainProfile = createMockBrainProfile(this.safeGuard);
    this.bus = opts.progressBus ?? new ProgressBusImpl();
    this.brain = opts.brain;
    this.storageMode = opts.storageMode ?? 'in-memory';
    if (opts.manifest) this.manifest = opts.manifest;
    if (opts.worker) this.worker = opts.worker;
    if (opts.worker && !opts.worker.onmessage) {
      // attach
    }
    if (this.worker) this.attachWorker(this.worker);
    if (opts.autoBoot) void this.boot();
  }

  // WebEnginePort extras
  getCapabilities(): BootCapabilities {
    return this.capabilities;
  }
  getBrainProfile(): BrainProfile {
    return this.brainProfile;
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
    if (!w.onerror) {
      w.onerror = (event: ErrorEvent) => {
        this.bus.emit({ stage: 'error', message: event.message });
      };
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

  async boot(): Promise<void> {
    if (this.booted) return;
    if (this.bootPromise) return this.bootPromise;
    this.bootPromise = this.doBoot();
    try {
      await this.bootPromise;
    } finally {
      // keep promise for reuse
    }
    return;
  }

  private async doBoot(): Promise<void> {
    let resolveBoot!: () => void;
    let rejectBoot!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolveBoot = res;
      rejectBoot = rej;
    });
    this.bootResolve = resolveBoot;
    this.bootReject = rejectBoot;

    try {
      const caps = this.capabilities;
      const preflight = await preflightEyes(caps).catch(() => ({
        opfsAvailable: false,
        tabLockAcquired: false,
        relateStorageMode: 'in-memory' as const,
        quotaBytes: null,
        usageBytes: null,
        warnings: [],
      }));
      this.storageMode = (this.options.storageMode ?? preflight.relateStorageMode) as 'opfs' | 'in-memory';

      const r2 = this.r2BaseUrl;
      if (!r2) {
        // No R2 URL: stay in mock-ish degraded mode.
        this.booted = true;
        this.bootError = 'R2_UNREACHABLE';
        resolveBoot();
        this.bootResolve = null;
        this.bootReject = null;
        return;
      }

      // Load manifest if not provided.
      if (!this.manifest) {
        try {
          this.manifest = await loadManifest(r2);
        } catch (err) {
          const infra = toInfraError(err, 'MANIFEST_INVALID');
          this.bootError = mapToEngineErrorCode(infra.code);
          this.booted = true;
          rejectBoot(new Error(infra.message));
          this.bootResolve = null;
          this.bootReject = null;
          return;
        }
      }

      const worker = this.ensureWorker();
      if (!worker) {
        this.bootError = 'WASM_TRAP';
        this.booted = true;
        rejectBoot(new Error('Worker unavailable'));
        this.bootResolve = null;
        this.bootReject = null;
        return;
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

      // Wait for ready/error/trap.
      await promise;
      this.booted = true;
      this.bootResolve = null;
      this.bootReject = null;
    } catch (err) {
      const infra = toInfraError(err);
      this.bootError = mapToEngineErrorCode(infra.code);
      this.booted = true;
      if (this.bootReject) this.bootReject(new Error(infra.message));
      this.bootResolve = null;
      this.bootReject = null;
    }
  }

  private handleWorkerMessage(message: WorkerToMain): void {
    if (message.type === 'progress') {
      this.bus.emit(message.event);
      return;
    }
    if (message.type === 'ready') {
      this.storageMode = message.storageMode;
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
          pending.reject(new InfraError(mapToEngineErrorCode(message.code) as any, message.message));
        }
        return;
      }
      // boot-level error
      if (this.bootReject) {
        this.bootError = mapToEngineErrorCode(message.code);
        this.bootReject(new InfraError(mapToEngineErrorCode(message.code) as any, message.message));
        this.bootResolve = null;
        this.bootReject = null;
      } else {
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
        this.bootError = 'WASM_TRAP';
        this.bootReject(new InfraError('WASM_TRAP', message.message));
        this.bootResolve = null;
        this.bootReject = null;
      }
      return;
    }
    if (message.type === 'cleared') {
      if (this.clearResolver) {
        this.clearResolver();
        this.clearResolver = null;
      }
      this.booted = false;
      this.bootPromise = null;
      this.bootError = null;
      return;
    }
  }

  private async runWorkerQuery(cypher: string, params: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<unknown[]> {
    if (signal?.aborted) {
      throw new InfraError('ABORTED', 'Request aborted');
    }
    await this.boot();
    if (this.bootError && !this.worker) {
      throw new InfraError(this.bootError, 'Engine not booted');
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

    try {
      await this.boot();
    } catch (err) {
      const infra = toInfraError(err);
      return { kind: 'error', errorCode: mapToEngineErrorCode(infra.code), message: infra.message };
    }

    if (signal?.aborted) {
      return { kind: 'error', errorCode: 'ABORTED', message: 'Request aborted.' };
    }

    if (this.bootError && !this.worker) {
      return { kind: 'error', errorCode: this.bootError, message: 'Engine boot failed.' };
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

    const runner: GraphRunner = {
      query: async <T = Record<string, unknown>>(cypher: string, params?: Record<string, unknown>) => {
        const rows = await this.runWorkerQuery(cypher, params, signal);
        return rows as T[];
      },
    };

    try {
      const solve = await solveBreederQuery(effectiveIR, runner);
      const plan = compileQueryToCypher(effectiveIR);
      const trace: any = {
        origin: 'guided-terminal',
        dslText,
        cypherQuery: plan.cypher,
        cypherParams: plan.params,
        activeOverrides,
        maxHopsAdjustment,
        timingsMs: { compile: 2, db: 4, solve: 1 },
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

    let llmTaskA = 0;
    let llmTaskB = 0;

    // ---- Task A: DSL with GBNF (stateless, cache off, thinking off) --------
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
      return {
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
    }

    // ---- RelateDB solve -> full solutions in Eyes + K = 1 payload --------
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

    // ---- Task B: prose over the nonce-delimited Top-1 payload ------------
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
    try {
      await this.boot();
    } catch {
      // ignore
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
  }
}

// Helpers
function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function safeStorage(which: 'local' | 'session'): Storage | null {
  try {
    if (which === 'local' && typeof localStorage !== 'undefined') return localStorage;
    if (which === 'session' && typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    // ignore
  }
  return null;
}


