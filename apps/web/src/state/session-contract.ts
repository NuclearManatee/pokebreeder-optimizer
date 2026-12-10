import type {
  ActiveQueryDraft,
  BreederEnginePort,
  EngineTurnResult,
  GraphAction,
  SessionSettings,
} from '@pokebreeder/core';
import type { BootCapabilities } from '../infra/boot-capabilities';
import type { BrainExecutionProfile } from '../infra/create-web-engine';

export type TurnStatus = 'idle' | 'solving' | 'error';

export interface SessionSnapshot {
  settings: SessionSettings;
  draft: ActiveQueryDraft;
  turn: EngineTurnResult | null;
  status: TurnStatus;
  activePathId: string | null;
  lastError: string | null;
}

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
  runCypher(query: string): Promise<unknown>;
  abort(): void;
  selectPath(pathId: string): void;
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
