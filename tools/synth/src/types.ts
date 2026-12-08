import type { BreederQueryIR, QueryIntent, SessionSettings, SolveResponse } from '@pokebreeder/core';

export type TeacherModel = 'deepseek-v4.1-flash' | 'gpt-oss:120b';
export type JudgeModel = 'gemma4';
export type AllowedModel = TeacherModel | JudgeModel;

export type SynthCategory =
  | 'direct'
  | 'multi_constraint'
  | 'colloquial_slang'
  | 'impossible_empty'
  | 'out_of_scope_abstain'
  | 'multi_hop_hard'
  | 'in_domain_utility';

export type StyleRegister =
  | 'direct'
  | 'gamer_slang'
  | 'terse_terminal'
  | 'uncertain_indirect'
  | 'mild_typo';

export type JudgeReasonCode =
  | 'OK'
  | 'SLOT_MISMATCH'
  | 'NEGATION_FLIP'
  | 'SPURIOUS_CONSTRAINT'
  | 'ROLE_INVERSION'
  | 'EMPTY_HALLUCINATION'
  | 'NOTE_OMISSION'
  | 'FORMAT_OR_LENGTH';

export interface JudgeVerdict {
  verdict: 'PASS' | 'FAIL';
  reason_code: JudgeReasonCode;
  notes: string;
}

export type SynthMode = 'mini' | 'pilot' | 'full';

export interface ScenarioSeed {
  scenarioId: string;
  category: SynthCategory;
  intent: QueryIntent;
  styleRegister: StyleRegister;
  splitGroupKey: string;
  entityPairKey: string | null;
  goldDsl: string;
  goldIr: BreederQueryIR;
  sessionSettings: SessionSettings;
  solveResponse: SolveResponse | null;
  includeTaskB: boolean;
  isNearBoundaryAbstain?: boolean;
  abstainTopicHint?: string;
  /** Optional deterministic metadata describing why this scenario belongs to Category 6. */
  hardTopologyTag?: 'multi_hop' | 'baby_pokemon' | 'regional_everstone' | 'light_ball' | 'dimorphism';
}

export interface SynthMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface DatasetRow {
  id: string;
  scenario_id: string;
  task: 'dsl' | 'prose';
  intent: QueryIntent;
  category: SynthCategory;
  teacher_model: TeacherModel;
  contract_version: string;
  messages: [SynthMessage, SynthMessage, SynthMessage];
  trace: {
    split_group_key: string;
    style_register: StyleRegister;
    apigen_judge_model: 'gemma4';
    apigen_verdict: 'PASS';
    nonce?: string;
    solver_status?: 'ok' | 'empty';
    total_solutions?: number;
    shown?: 0 | 1;
  };
}

export interface QuotaTarget {
  mode: SynthMode;
  taskATotal: number;
  taskBTotal: number;
  imatrixLines: number;
  categoryTaskACounts: Record<SynthCategory, number>;
  categoryTaskBCounts: Record<SynthCategory, number>;
}
