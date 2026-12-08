export interface PokemonNode {
  slug: string;
  speciesId: number;
  speciesSlug: string;
  name: string;
  introducedInGen: number;
  isDefault: boolean;
  isRegional: boolean;
  region: string | null;
  requiresEverstoneForForm: boolean;
  genderRate: number;
  canBeMale: boolean;
  canBeFemale: boolean;
  isGenderless: boolean;
  isDitto: boolean;
  isBaby: boolean;
  isLegendary: boolean;
  isMythical: boolean;
  canBreed: boolean;
  hatchCycles: number;
  baseStageSlug: string;
  firstBreedableStageSlug: string | null;
  aliases: string[];
}

export interface EggGroupNode {
  slug: string;
  name: string;
}

export interface MoveNode {
  slug: string;
  name: string;
  type: string;
  category: 'physical' | 'special' | 'status';
  power: number | null;
}

export interface AbilityNode {
  slug: string;
  name: string;
  isHatchBooster: boolean;
}

export interface NatureNode {
  slug: string;
  name: string;
  increasedStat: string | null;
  decreasedStat: string | null;
  isNeutral: boolean;
}

export interface InEggGroupEdge {
  from: string;
  to: string;
}

export interface LearnsMoveProps {
  methods: string[];
  isEggMove: boolean;
  canBeDirectDonor: boolean;
  bestDirectMethod: 'level-up' | 'machine' | 'tutor' | null;
  learnLevel: number | null;
  mirrorHerbTransferable: boolean;
  specialItem: string | null;
}

export interface LearnsMoveEdge {
  from: string;
  to: string;
  props: LearnsMoveProps;
}

export interface HasAbilityProps {
  slot: number;
  isHidden: boolean;
}

export interface HasAbilityEdge {
  from: string;
  to: string;
  props: HasAbilityProps;
}

export interface EvolvesToProps {
  trigger: 'level-up' | 'trade' | 'use-item' | 'other';
  minLevel: number | null;
  item: string | null;
  requiresTrade: boolean;
  requiresStone: boolean;
  requiresItem: boolean;
  requiresFriendship: boolean;
  timeOfDay: 'day' | 'night' | 'dusk' | null;
  genderRequired: 'male' | 'female' | null;
  conditionNote: string | null;
}

export interface EvolvesToEdge {
  from: string;
  to: string;
  props: EvolvesToProps;
}

export interface ExtractedGraph {
  generatedFromCommit: string;
  pokemon: PokemonNode[];
  eggGroups: EggGroupNode[];
  moves: MoveNode[];
  abilities: AbilityNode[];
  natures: NatureNode[];
  inEggGroup: InEggGroupEdge[];
  learnsMove: LearnsMoveEdge[];
  hasAbility: HasAbilityEdge[];
  evolvesTo: EvolvesToEdge[];
}
