import type {
  ActiveQueryDraft,
  BreederEnginePort,
  EngineTurnResult,
  GraphAction,
  SessionSettings,
} from '@pokebreeder/core';
import type { BootCapabilities } from '../infra/boot-capabilities';
import type { BrainExecutionProfile } from '../infra/create-web-engine';
import type { MemoryOverview } from '../engine/memory-overview';

export type TurnStatus = 'idle' | 'solving' | 'error';

/**
 * App-local Brain-turn progress phases (UX spec item 7). `solving` covers the
 * deterministic RelateDB solve; the intermediate solver result lands on the
 * engine's `result-ready` stage while `turnPhase` stays `solving`.
 */
export type TurnPhase = 'idle' | 'task-a' | 'solving' | 'task-b';

/**
 * App-local GUI presentation of the MEMORY graph. `requestId` is the solve
 * request identity the mode belongs to: a stale transition is never applied to
 * a newer request, and CLEAR / abort move it to overview for the current id.
 */
export interface GraphPresentation {
  mode: 'overview' | 'focus';
  requestId: number;
}

export interface SessionSnapshot {
  settings: SessionSettings;
  draft: ActiveQueryDraft;
  turn: EngineTurnResult | null;
  status: TurnStatus;
  activePathId: string | null;
  lastError: string | null;
  /** Exact prompt echoed in the CLI for the current Brain turn or example. */
  lastPrompt: string | null;
  turnPhase: TurnPhase;
  /** Real MEMORY readiness (boot-only); `turn !== null` is NOT readiness. */
  memAReady: boolean;
  /** Egg Group overview of the loaded MEMORY; null until a manual boot supplies it. */
  memoryOverview: MemoryOverview | null;
  graphPresentation: GraphPresentation;
}

/** Shown when a query is attempted before the MEMORY module is loaded. */
export const MEMORY_GATE_MESSAGE = 'MEMORY is ejected. Load MEMORY in MODULES before querying.';

export interface SessionActions {
  /** Mutates only the ephemeral draft; never localStorage. */
  updateDraft(patch: Partial<ActiveQueryDraft>): void;
  updateEntities(patch: Partial<ActiveQueryDraft['entities']>): void;
  updateConstraints(patch: Partial<ActiveQueryDraft['constraints']>): void;
  replaceDraft(next: ActiveQueryDraft): void;
  /** Applies a GraphScene action (chips, node capabilities) to the draft and re-solves. */
  applyAction(action: GraphAction): void;
  resetDraftToSettings(): void;
  /** Sole writer of SessionSettings (Machine Settings modal only). */
  saveSettings(next: SessionSettings): void;
  resetSettings(): void;
  solve(next?: ActiveQueryDraft): Promise<void>;
  /** Brain turn: LLM orchestration; hydrates the same draft/turn state as solve(). */
  ask(
    prompt: string,
    opts: { brainTier: 'silly' | 'plus'; onToken?: (chunk: string) => void }
  ): Promise<void>;
  /**
   * Boots MEMORY only (no sample query, no SessionSettings change) and marks
   * memory ready. Feature-detected on the engine; ports without the
   * capability are treated as immediately ready after the explicit action.
   * The only UI path that may load the seed.
   */
  bootMemory(): Promise<void>;
  /**
   * Runs a deterministic structured example: echoes the prompt in the CLI,
   * solves the IR directly (never the Brain NL path) and keeps per-turn
   * overrides on the query. Never mutates SessionSettings. Requires MEMORY.
   */
  runExample(prompt: string, ir: ActiveQueryDraft): void;
  runCypher(query: string): Promise<unknown>;
  /** CLEAR: invalidates the active solve, resets the displayed turn, active path and prompt echo (CLI + GUI). */
  clearTurn(): void;
  abort(): void;
  /** Cancels only the in-flight Cypher request; never touches a structured solve (separate sequences). */
  abortCypher(): void;
  /** Selects a ranked route: refocuses the graph on it without re-running the solver. */
  selectPath(pathId: string): void;
  /** `[ OVERVIEW ]`: shows the MEMORY overview again, keeping the turn and its results. */
  returnToOverview(): void;
  dismissError(): void;
  clearAllCache(): Promise<void>;
}

export interface SessionContextValue extends SessionSnapshot, SessionActions {
  engine: BreederEnginePort;
  capabilities: BootCapabilities;
  brainProfile: BrainExecutionProfile;
}

export const SESSION_SETTINGS_STORAGE_KEY = 'pokebreeder_session_settings';
export const REDUCED_MOTION_STORAGE_KEY = 'pokebreeder_reduced_motion';
