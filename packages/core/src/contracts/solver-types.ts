export type DirectLearnMethod = 'level-up' | 'machine' | 'tutor';
export type BreedingAcquireMethod = DirectLearnMethod | 'light-ball' | 'mirror-herb' | 'egg';

export interface PokemonSnapshot {
  slug: string;
  speciesId: number;
  name: string;
  genderRate: number;
  canBeMale: boolean;
  canBeFemale: boolean;
  isGenderless: boolean;
  isDitto: boolean;
  isBaby: boolean;
  canBreed: boolean;
  hatchCycles: number;
  baseStageSlug: string;
  firstBreedableStageSlug: string | null;
  requiresEverstoneForForm: boolean;
  isRegional: boolean;
  region: string | null;
}

export interface EvolutionEdgeInfo {
  from: string;
  fromName: string;
  to: string;
  toName: string;
  trigger: 'level-up' | 'trade' | 'use-item' | 'other';
  minLevel: number | null;
  item: string | null;
  requiresTrade: boolean;
  requiresStone: boolean;
  requiresItem: boolean;
  requiresFriendship: boolean;
  timeOfDay: string | null;
  genderRequired: string | null;
  conditionNote: string | null;
}

export interface BreedingHopStep {
  from: PokemonSnapshot;
  to: PokemonSnapshot;
  sharedEggGroup: string;
  sharedEggGroupName: string;
  viaDitto?: boolean;
}

export interface RankedBreedingPlanSolution {
  kind: 'breeding_plan';
  subKind: 'egg_move' | 'mirror_herb' | 'hatch_booster' | 'nature_lookup' | 'direct_plan' | 'partner_compat';
  dedupKey: string;
  target: PokemonSnapshot;
  breedableTarget?: PokemonSnapshot;
  partner?: PokemonSnapshot;
  breedablePartner?: PokemonSnapshot;
  move?: { slug: string; name: string };
  donor?: PokemonSnapshot;
  donorLearnMethod?: BreedingAcquireMethod;
  donorLearnLevel?: number | null;
  donorSpecialItem?: string | null;
  bridges: PokemonSnapshot[];
  sharedEggGroups: Array<{ slug: string; name: string }>;
  hopCount: number;
  requiredEvolutions: EvolutionEdgeInfo[];
  abilityResult?: {
    slug: string;
    name: string;
    parentAbilityName?: string;
    isHidden: boolean;
    slot: number;
    hasAlternateRegularSlot: boolean;
  };
  natureResult?: {
    slug: string;
    name: string;
    increasedStat: string | null;
    decreasedStat: string | null;
    isNeutral: boolean;
  };
  hatchBoosterAbility?: {
    slug: string;
    name: string;
    isHidden: boolean;
  };
  usesDitto: boolean;
  hatchSteps: number;
  hatchStepsBoosted: number;
  sortKey: readonly (number | string)[];
  notes: string[];
}

export interface RankedEvolutionPathSolution {
  kind: 'evolution_path';
  dedupKey: string;
  path: PokemonSnapshot[];
  edges: EvolutionEdgeInfo[];
  sortKey: readonly (number | string)[];
  notes: string[];
}

export interface RankedEggBridgeSolution {
  kind: 'egg_bridge';
  dedupKey: string;
  groupA: { slug: string; name: string };
  groupB: { slug: string; name: string };
  bridge: PokemonSnapshot;
  bidirectional: boolean;
  requiredEvolutions: EvolutionEdgeInfo[];
  hatchSteps: number;
  sortKey: readonly (number | string)[];
  notes: string[];
}

export type RankedSolution =
  | RankedBreedingPlanSolution
  | RankedEvolutionPathSolution
  | RankedEggBridgeSolution;

export interface ActionSolution {
  headline: string;
  summaryTag: string;
  steps: string[];
}

export interface BrainTop1Payload {
  intent: 'breeding_plan' | 'evolution_path' | 'egg_bridge';
  status: 'ok' | 'empty';
  total_solutions: number;          // count of deduplicated options in Eyes
  shown: 0 | 1;                     // ALWAYS 1 when status === "ok", 0 when "empty"
  active_constraints: string[];     // e.g. ["forbid_trade=true", "allow_mirror_herb=false"]
  top_solution: ActionSolution | null;
  notes: string[];                  // deterministic domain rules (HA, Nature/Everstone, Hatch steps)
  empty_reason: string | null;
}

export interface SolveResponse {
  intent: 'breeding_plan' | 'evolution_path' | 'egg_bridge';
  status: 'ok' | 'empty';
  total_solutions: number;          // deduplicated count (= solutions.length)
  solutions: RankedSolution[];      // FULL ranked list -> Eyes (Graph + Cards)
  brainPayload: BrainTop1Payload;   // STRICTLY 0 or 1 solution -> Task B LLM
  emptyReason?: string;             // populated iff status === "empty"
}
