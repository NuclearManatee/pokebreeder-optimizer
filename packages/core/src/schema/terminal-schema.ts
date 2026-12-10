import {
  DEFAULT_SETTINGS,
  getBreedingPlanSubMode,
  type ActiveQueryDraft,
} from '../contracts/query-ir.js';
import type {
  TerminalFieldDescriptor,
  TerminalPreset,
} from '../contracts/terminal-schema.js';

const NATURE_STAT_OPTIONS = [
  { value: 'attack', label: 'Attack' },
  { value: 'defense', label: 'Defense' },
  { value: 'sp_atk', label: 'Sp. Atk' },
  { value: 'sp_def', label: 'Sp. Def' },
  { value: 'speed', label: 'Speed' },
];

function hasNonPartnerRequirements(draft: ActiveQueryDraft): boolean {
  return Boolean(
    draft.entities.move ||
      draft.entities.ability ||
      draft.entities.nature ||
      draft.entities.natureUp ||
      draft.entities.natureDown ||
      draft.constraints.allowMirrorHerb ||
      draft.constraints.excludedFamilies.length > 0
  );
}

/**
 * B02-L09: deep-freezes shared exported collections so no consumer can mutate
 * the terminal schema shared across engines/sessions.
 */
function deepFreeze<T>(value: T): T {
  if ((typeof value === 'object' || typeof value === 'function') && value !== null) {
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
      for (const key of Object.getOwnPropertyNames(value as object)) {
        deepFreeze((value as Record<string, unknown>)[key]);
      }
    }
  }
  return value;
}

const TERMINAL_FIELD_LIST: TerminalFieldDescriptor[] = [
  {
    id: 'intent',
    section: 'target',
    label: 'Query Mode',
    control: 'enum-select',
    required: true,
    defaultValue: 'breeding_plan',
    options: [
      { value: 'breeding_plan', label: 'Breeding Plan' },
      { value: 'evolution_path', label: 'Evolution Path' },
      { value: 'egg_bridge', label: 'Egg Group Bridge' },
    ],
    description: 'Select the deterministic RelateDB traversal mode.',
  },
  {
    id: 'subMode',
    section: 'target',
    label: 'Breeding Mode',
    control: 'enum-select',
    defaultValue: 'target_plan',
    options: [
      { value: 'target_plan', label: 'Target Breeding Plan' },
      { value: 'hatch_booster', label: 'Hatch Booster Lookup' },
      { value: 'nature_lookup', label: 'Nature Stat Lookup' },
    ],
    visibleWhen: (d) => d.intent === 'breeding_plan',
    description: 'Switch between target breeding, Hatch Boosters, and Nature stat lookup.',
  },
  {
    id: 'targetPokemon',
    section: 'target',
    label: 'Target Pokémon',
    control: 'entity-single',
    catalog: 'pokemon',
    required: true,
    defaultValue: undefined,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) === 'target_plan',
    description: 'Target species to hatch or inspect.',
  },
  {
    id: 'partnerPokemon',
    section: 'target',
    label: 'Partner Pokémon (Compatibility)',
    control: 'entity-single',
    catalog: 'pokemon',
    defaultValue: undefined,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' &&
      getBreedingPlanSubMode(d) === 'target_plan' &&
      Boolean(d.entities.targetPokemon),
    disabledWhen: (d) => hasNonPartnerRequirements(d),
    description: 'Optional compatibility check (mutually exclusive with move, ability, nature, Mirror Herb, or exclusions).',
  },
  {
    id: 'hatchBooster',
    section: 'target',
    label: 'Hatch Booster Lookup',
    control: 'boolean-flag',
    defaultValue: false,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) === 'hatch_booster',
    description: 'Find Scarlet & Violet Pokémon with Flame Body, Magma Armor, or Steam Engine.',
  },
  {
    id: 'fromPokemon',
    section: 'target',
    label: 'From Pokémon',
    control: 'entity-single',
    catalog: 'pokemon',
    defaultValue: undefined,
    visibleWhen: (d) => d.intent === 'evolution_path',
    description: 'Starting stage for evolution traversal.',
  },
  {
    id: 'toPokemon',
    section: 'target',
    label: 'To Pokémon',
    control: 'entity-single',
    catalog: 'pokemon',
    defaultValue: undefined,
    visibleWhen: (d) => d.intent === 'evolution_path',
    description: 'Target evolved stage.',
  },
  {
    id: 'groupA',
    section: 'target',
    label: 'Egg Group A',
    control: 'entity-single',
    catalog: 'egg_group',
    required: true,
    defaultValue: undefined,
    visibleWhen: (d) => d.intent === 'egg_bridge',
  },
  {
    id: 'groupB',
    section: 'target',
    label: 'Egg Group B',
    control: 'entity-single',
    catalog: 'egg_group',
    required: true,
    defaultValue: undefined,
    visibleWhen: (d) => d.intent === 'egg_bridge',
  },
  {
    id: 'move',
    section: 'requirements',
    label: 'Target Egg Move',
    control: 'entity-single',
    catalog: 'move',
    defaultValue: undefined,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) === 'target_plan',
    disabledWhen: (d) => Boolean(d.entities.partnerPokemon),
    description: 'Maximum 1 Egg Move per query.',
  },
  {
    id: 'ability',
    section: 'requirements',
    label: 'Target Ability',
    control: 'entity-single',
    catalog: 'ability',
    defaultValue: undefined,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) === 'target_plan',
    disabledWhen: (d) => Boolean(d.entities.partnerPokemon),
    description: 'Select Hidden Ability or a specific named ability.',
  },
  {
    id: 'nature',
    section: 'requirements',
    label: 'Target Nature',
    control: 'entity-single',
    catalog: 'nature',
    defaultValue: undefined,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) !== 'hatch_booster',
    disabledWhen: (d) =>
      Boolean(d.entities.partnerPokemon || d.entities.natureUp || d.entities.natureDown),
  },
  {
    id: 'natureUp',
    section: 'requirements',
    label: 'Boosted Stat (+)',
    control: 'enum-select',
    options: NATURE_STAT_OPTIONS,
    defaultValue: undefined,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) !== 'hatch_booster',
    disabledWhen: (d) => Boolean(d.entities.partnerPokemon || d.entities.nature),
  },
  {
    id: 'natureDown',
    section: 'requirements',
    label: 'Lowered Stat (-)',
    control: 'enum-select',
    options: NATURE_STAT_OPTIONS,
    defaultValue: undefined,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) !== 'hatch_booster',
    disabledWhen: (d) => Boolean(d.entities.partnerPokemon || d.entities.nature),
  },
  {
    id: 'allowMirrorHerb',
    section: 'constraints',
    label: 'Allow Mirror Herb (0-Hop Picnic)',
    control: 'boolean-flag',
    defaultValue: DEFAULT_SETTINGS.allowMirrorHerb,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) === 'target_plan',
    disabledWhen: (d) => Boolean(d.entities.partnerPokemon),
  },
  {
    id: 'allowDitto',
    section: 'constraints',
    label: 'Allow Ditto',
    control: 'boolean-flag',
    defaultValue: DEFAULT_SETTINGS.allowDitto,
    visibleWhen: (d) =>
      d.intent === 'breeding_plan' && getBreedingPlanSubMode(d) === 'target_plan',
  },
  {
    id: 'forbidTrade',
    section: 'constraints',
    label: 'Forbid Trade Evolutions',
    control: 'boolean-flag',
    defaultValue: DEFAULT_SETTINGS.forbidTrade,
    visibleWhen: (d) =>
      d.intent !== 'breeding_plan' || getBreedingPlanSubMode(d) !== 'nature_lookup',
  },
  {
    id: 'forbidEvoItems',
    section: 'constraints',
    label: 'Forbid Evolution Items / Stones',
    control: 'boolean-flag',
    defaultValue: DEFAULT_SETTINGS.forbidEvoItems,
    visibleWhen: (d) =>
      d.intent !== 'breeding_plan' || getBreedingPlanSubMode(d) !== 'nature_lookup',
  },
  {
    id: 'excludedFamilies',
    section: 'constraints',
    label: 'Excluded Pokémon Families',
    control: 'entity-multi',
    catalog: 'pokemon',
    defaultValue: [],
    visibleWhen: (d) =>
      d.intent !== 'breeding_plan' || getBreedingPlanSubMode(d) !== 'nature_lookup',
    disabledWhen: (d) => Boolean(d.entities.partnerPokemon),
  },
];

export const TERMINAL_FIELDS: TerminalFieldDescriptor[] = deepFreeze(TERMINAL_FIELD_LIST);

const TERMINAL_PRESET_LIST: TerminalPreset[] = [
  {
    id: 'squirtle-aqua-jet',
    label: 'Squirtle · Aqua Jet',
    description: 'Classic Egg Move breeding chain in Water 1 / Monster.',
    ir: {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'squirtle', move: 'aqua-jet' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    },
  },
  {
    id: 'charmander-belly-drum',
    label: 'Charmander · Belly Drum (Multi-Hop)',
    description: 'Classic 2-3 hop Egg Move breeding chain across Dragon / Monster / Water 1.',
    ir: {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'charmander', move: 'belly-drum' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    },
  },
  {
    id: 'pichu-volt-tackle',
    label: 'Pichu · Volt Tackle (Light Ball)',
    description: 'Demonstrates Light Ball special breeding vs. Mirror Herb exclusion.',
    ir: {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'pichu', move: 'volt-tackle' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    },
  },
  {
    id: 'vulpix-alola-moonblast',
    label: 'Alolan Vulpix · Moonblast',
    description: 'Non-Paldea regional Everstone rule + classic Egg Move donor.',
    ir: {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'vulpix-alola', move: 'moonblast' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    },
  },
  {
    id: 'scyther-no-trade',
    label: 'Scyther Evolution (No Trade)',
    description: 'Contrasts Kleavor (Black Augurite) vs. Scizor (Metal Coat trade).',
    ir: {
      schemaVersion: 'ir-v1',
      intent: 'evolution_path',
      entities: { fromPokemon: 'scyther' },
      constraints: { ...DEFAULT_SETTINGS, forbidTrade: true, excludedFamilies: [] },
      overrides: { forbidTrade: true },
    },
  },
  {
    id: 'monster-water1-bridge',
    label: 'Bridge · Monster <-> Water 1',
    description: 'Finds optimal bidirectional Egg Group bridges.',
    ir: {
      schemaVersion: 'ir-v1',
      intent: 'egg_bridge',
      entities: { groupA: 'monster', groupB: 'water1' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    },
  },
  {
    id: 'hatch-booster-lookup',
    label: 'Hatch Boosters',
    description: 'Ranks Flame Body, Magma Armor, and Steam Engine Pokémon.',
    ir: {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'hatch_booster',
      entities: { hatchBooster: true },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    },
  },
];

export const TERMINAL_PRESETS: TerminalPreset[] = deepFreeze(TERMINAL_PRESET_LIST);
