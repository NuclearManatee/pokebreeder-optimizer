export type QueryIntent =
  | 'breeding_plan'
  | 'evolution_path'
  | 'egg_bridge'
  | 'abstain';

export type AbstainReason =
  | 'battle_stats'
  | 'unsupported_gen'
  | 'multi_move'
  | 'off_topic';

export type NatureStat = 'attack' | 'defense' | 'sp_atk' | 'sp_def' | 'speed';
export type PolicyOverride = 'allow' | 'forbid';

export type AbilitySpec =
  | { kind: 'hidden' }
  | { kind: 'named'; slug: string };

export interface SettingsDefaults {
  allowMirrorHerb: boolean; // default: false
  allowDitto: boolean;      // default: true
  forbidTrade: boolean;     // default: false
  forbidEvoItems: boolean;  // default: false
  maxHops: 1 | 2 | 3;       // default: 3 (Settings-only, never in DSL)
}

export type SessionSettings = SettingsDefaults;

export const DEFAULT_SETTINGS: SettingsDefaults = Object.freeze({
  allowMirrorHerb: false,
  allowDitto: true,
  forbidTrade: false,
  forbidEvoItems: false,
  maxHops: 3,
}) as SettingsDefaults;

export interface BreederQueryIR {
  schemaVersion: 'ir-v1';
  intent: QueryIntent;
  entities: {
    targetPokemon?: string;
    partnerPokemon?: string;
    move?: string;
    ability?: AbilitySpec;
    nature?: string;
    natureUp?: NatureStat;
    natureDown?: NatureStat;
    hatchBooster?: true;
    fromPokemon?: string;
    toPokemon?: string;
    groupA?: string;
    groupB?: string;
  };
  constraints: {
    allowMirrorHerb: boolean;
    allowDitto: boolean;
    forbidTrade: boolean;
    forbidEvoItems: boolean;
    maxHops: 1 | 2 | 3;
    excludedFamilies: string[]; // baseStageSlug[] or resolved stage slugs
  };
  overrides: Partial<{
    allowMirrorHerb: boolean;
    allowDitto: boolean;
    forbidTrade: boolean;
    forbidEvoItems: boolean;
  }>;
  abstainReason?: AbstainReason;
}

export type BreedingPlanSubMode = 'target_plan' | 'hatch_booster' | 'nature_lookup';

/**
 * Ephemeral React state powering Guided Terminal controls (domain-ui-decoupling §3.1).
 * Extends BreederQueryIR with optional explicit subMode hint for progressive UI fields.
 */
export interface ActiveQueryDraft extends BreederQueryIR {
  subMode?: BreedingPlanSubMode;
}

/**
 * Derives the active breeding_plan sub-mode deterministically from BreederQueryIR.
 */
export function getBreedingPlanSubMode(ir: Pick<BreederQueryIR, 'intent' | 'entities'> & { subMode?: BreedingPlanSubMode }): BreedingPlanSubMode {
  if (ir.entities.hatchBooster) return 'hatch_booster';
  if (
    !ir.entities.targetPokemon &&
    (ir.entities.nature || ir.entities.natureUp || ir.entities.natureDown)
  ) {
    return 'nature_lookup';
  }
  if (ir.subMode && ir.intent === 'breeding_plan' && !ir.entities.targetPokemon) {
    return ir.subMode;
  }
  return 'target_plan';
}
