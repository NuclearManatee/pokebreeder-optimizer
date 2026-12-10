import type { AbstainReason, BreederQueryIR, SessionSettings } from './query-ir.js';
import type { SolveResponse } from './solver-types.js';
import type { GraphScene, ResultCard } from './graph-vm.js';
import type { CatalogItem, CatalogKind, TerminalFieldDescriptor, TerminalPreset } from './terminal-schema.js';

export type EngineErrorCode =
  | 'CONTRACT_VERSION_MISMATCH'
  | 'ENTITY_UNRESOLVED'
  | 'DSL_COMPILE_ERROR'
  | 'WASM_TRAP'
  | 'OOM_GUARD'
  | 'R2_UNREACHABLE'
  | 'ABORTED';

export interface QueryExecutionTrace {
  origin: 'brain' | 'guided-terminal' | 'preset';
  dslText: string | null;            // opaque read-only string (parseable Form A DSL)
  cypherQuery: string | null;        // opaque read-only string
  cypherParams?: Record<string, unknown>;
  activeOverrides: (keyof BreederQueryIR['overrides'])[];
  /**
   * Present iff the turn adjusted the Settings-bound maxHops (the only
   * session-bound value; maxHops is Settings-only and not an `overrides`
   * key, so `activeOverrides` cannot carry it). `capped-by-settings`: the
   * request was lowered to the SessionSettings cap. `per-turn-tightened`:
   * the turn requested fewer hops than the session default (honored).
   * Never serialized into `dslText`, which must stay Form A parseable.
   */
  maxHopsAdjustment?: {
    requested: 1 | 2 | 3;
    effective: 1 | 2 | 3;
    direction: 'capped-by-settings' | 'per-turn-tightened';
  };
  timingsMs: {
    llmTaskA?: number;
    compile: number;
    db: number;
    solve: number;
    llmTaskB?: number;
  };
}

export type EngineTurnResult =
  | {
      kind: 'solved';
      query: BreederQueryIR;         // effective IR syncing Guided Terminal
      solve: SolveResponse;          // CORE.3-R full deduplicated solutions + Top-1 payload
      graph: GraphScene;             // typographic/geometric Graph Viewer VM
      cards: ResultCard[];           // structured Eyes cards (playable without LLM)
      trace: QueryExecutionTrace;
      prose?: string;                // populated on Brain turns only
    }
  | {
      kind: 'empty';
      query: BreederQueryIR;
      solve: SolveResponse;          // status: "empty", solutions: [], emptyReason
      graph: GraphScene;             // target node + active-constraint chips + emptyReason
      trace: QueryExecutionTrace;
      prose?: string;
    }
  | {
      kind: 'abstained';
      query: BreederQueryIR;
      reason: AbstainReason;
      staticMessage: string;         // deterministic entry from static ~12-template pool
      trace: QueryExecutionTrace;    // cypherQuery: null, zero RelateDB/Task B calls
    }
  | {
      kind: 'error';
      errorCode: EngineErrorCode;
      message: string;
      trace?: QueryExecutionTrace;
    };

export type ProgressEvent =
  | {
      stage: 'seed_streaming' | 'model_streaming';
      bytesLoaded?: number;
      bytesTotal?: number;
      etaSeconds?: number;
      message?: string;
    }
  | {
      stage: 'ir_parsed' | 'checking_header' | 'warming_up' | 'ready' | 'error';
      message?: string;
    };

export interface ProgressBus {
  emit(event: ProgressEvent): void;
  subscribe(cb: (ev: ProgressEvent) => void): () => void;
}

export interface BreederEnginePort {
  getTerminalSchema(): TerminalFieldDescriptor[];
  getPresets(): TerminalPreset[];
  searchCatalog(kind: CatalogKind, query: string, limit?: number): Promise<CatalogItem[]>;
  solveStructured(
    query: BreederQueryIR,
    sessionSettings: SessionSettings,
    signal?: AbortSignal
  ): Promise<EngineTurnResult>;
  askNaturalLanguage(
    prompt: string,
    opts: {
      brainTier: 'silly' | 'plus';
      sessionSettings: SessionSettings;
      onToken?: (chunk: string) => void;
    },
    signal?: AbortSignal
  ): Promise<EngineTurnResult>;
  runReadOnlyCypher(cypher: string, signal?: AbortSignal): Promise<unknown>;
  subscribeProgress(cb: (ev: ProgressEvent) => void): () => void;
}
