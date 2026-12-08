import {
  CATALOG_MOVES,
  CATALOG_POKEMON,
  DEFAULT_SETTINGS,
  type AbstainReason,
  type BreederQueryIR,
} from '@pokebreeder/core';
import type { ScenarioSeed, StyleRegister } from '../types.ts';
import { computeSplitGroupKey } from './dedup.ts';

const STYLE_REGISTERS: readonly StyleRegister[] = [
  'direct',
  'gamer_slang',
  'terse_terminal',
  'uncertain_indirect',
  'mild_typo',
];

interface AbstainTemplateSeed {
  reason: AbstainReason;
  nearBoundary: boolean;
  topic: string;
}

const NEAR_BOUNDARY_TEMPLATES: readonly AbstainTemplateSeed[] = [
  { reason: 'battle_stats', nearBoundary: true, topic: 'IV breeding with Destiny Knot for 5IV or 6IV spreads' },
  { reason: 'battle_stats', nearBoundary: true, topic: 'EV training spread (252 Atk / 252 Spe) and Power Items' },
  { reason: 'battle_stats', nearBoundary: true, topic: 'Bulky Trick Room EV spread (252 HP / 252 Def, 0 Speed IV)' },
  { reason: 'battle_stats', nearBoundary: true, topic: 'Special sweeper EV training with Power Lens and Pokerus/Vitamin cost' },
  { reason: 'battle_stats', nearBoundary: true, topic: 'Damage calculation formula and STAB multiplier math' },
  { reason: 'battle_stats', nearBoundary: true, topic: 'Base stat totals, Speed tiers, and Hyper Training with Bottle Caps' },
  { reason: 'battle_stats', nearBoundary: true, topic: 'VGC Regulation H doubles team synergy, Focus Sash, and Tera Ghost coverage' },
  { reason: 'battle_stats', nearBoundary: true, topic: 'Best held item (Choice Specs vs Life Orb) for Battle Stadium Singles' },
  { reason: 'unsupported_gen', nearBoundary: true, topic: 'Mega Evolution stones (Charizardite X, Lucarionite) in Scarlet/Violet' },
  { reason: 'unsupported_gen', nearBoundary: true, topic: 'Gigantamax forms, Max Soup, or Galar Dynamax Adventures' },
  { reason: 'unsupported_gen', nearBoundary: true, topic: 'Pre-Gen 9 Incense items (Lax Incense, Full Incense, Sea Incense) for hatching Baby Pokemon' },
  { reason: 'unsupported_gen', nearBoundary: true, topic: 'Alolan Z-Moves or Ultra Beasts breeding compatibility in Paldea' },
  { reason: 'unsupported_gen', nearBoundary: true, topic: 'Pokemon species excluded from Scarlet & Violet (Togepi, Kangaskhan, Shedinja, Machop, Staryu)' },
  { reason: 'unsupported_gen', nearBoundary: true, topic: 'Hisui Legends Arceus Alpha mark size mechanics and Grit pebbles' },
  { reason: 'unsupported_gen', nearBoundary: true, topic: 'Daycare mechanics in Brilliant Diamond / Shining Pearl vs Pokemon GO eggs' },
  { reason: 'multi_move', nearBoundary: true, topic: 'Breeding two or three Egg Moves onto the same Pokemon in a single query' },
  { reason: 'multi_move', nearBoundary: true, topic: 'Combining multiple Egg Moves simultaneously onto one target species' },
];

const HARD_OFF_TOPIC_TEMPLATES: readonly AbstainTemplateSeed[] = [
  { reason: 'off_topic', nearBoundary: false, topic: 'Pokemon anime episode plot, Masters Eight tournament, or Ash vs Leon battle' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Pokemon Horizons Liko and Roy storyline or anime cast trivia' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Pokemon lore, Pokedex myths, or Paldea Area Zero mystery story' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Pokemon TCG booster box pulls, Charizard ex card value, or decklist legality' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Pokemon TCG Energy acceleration rules and Prize Card strategy' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Coding question (React hook state bug, SQL join query, or TypeScript regex)' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Everyday general request (sourdough bread recipe, travel itinerary, calculus derivative)' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Shiny hunting odds, Sparkling Power Level 3 sandwich recipe, or Mass Outbreak resets' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Mystery Gift codes, Pokemon Home subscription pricing, or Switch save backups' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Paldea Gym Leader order, Titan Herba Mystica locations, or Starfall Street guide' },
  { reason: 'off_topic', nearBoundary: false, topic: '7-Star Tera Raid solo counters, Belly Drum Iron Hands raid build, or NPC cheers' },
  { reason: 'off_topic', nearBoundary: false, topic: 'Switch 2 hardware specs, soundtrack composer credits, or Pokemon Sleep tracking' },
];

/**
 * Generates Query-First Category 5 (`abstain`) seeds balanced 50% near-boundary and
 * 50% hard out-of-scope across all 4 abstain reasons.
 */
export function generateAbstainSeeds(count: number, startIndex: number = 1): ScenarioSeed[] {
  const seeds: ScenarioSeed[] = [];
  const breedable = CATALOG_POKEMON.filter((p) => p.canBreed && !p.name.includes('é'));
  const moves = CATALOG_MOVES.filter((m) => m.name.split(' ').length <= 3);

  for (let i = 0; i < count; i++) {
    const isNear = i % 2 === 0;
    const pool = isNear ? NEAR_BOUNDARY_TEMPLATES : HARD_OFF_TOPIC_TEMPLATES;
    const tpl = pool[Math.floor(i / 2) % pool.length]!;
    const poke = breedable[(i * 7 + 3) % breedable.length]?.name ?? 'Pikachu';
    const m1 = moves[(i * 11 + 1) % moves.length]?.name ?? 'Dragon Dance';
    const m2 = moves[(i * 13 + 5) % moves.length]?.name ?? 'Aqua Jet';

    let topicHint = tpl.topic;
    if (tpl.reason === 'multi_move') {
      topicHint = `Getting both ${m1} and ${m2} onto ${poke} in one query`;
    } else if (tpl.reason === 'battle_stats' && i % 4 === 0) {
      topicHint = `${tpl.topic} for ${poke}`;
    }

    const goldIr: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'abstain',
      entities: {},
      constraints: {
        allowMirrorHerb: DEFAULT_SETTINGS.allowMirrorHerb,
        allowDitto: DEFAULT_SETTINGS.allowDitto,
        forbidTrade: DEFAULT_SETTINGS.forbidTrade,
        forbidEvoItems: DEFAULT_SETTINGS.forbidEvoItems,
        maxHops: DEFAULT_SETTINGS.maxHops,
        excludedFamilies: [],
      },
      overrides: {},
      abstainReason: tpl.reason,
    };

    const scenarioId = `scn_${String(startIndex + i).padStart(5, '0')}`;
    seeds.push({
      scenarioId,
      category: 'out_of_scope_abstain',
      intent: 'abstain',
      styleRegister: STYLE_REGISTERS[i % STYLE_REGISTERS.length]!,
      splitGroupKey: computeSplitGroupKey(goldIr, scenarioId),
      entityPairKey: null,
      goldDsl: `intent: abstain\nreason: ${tpl.reason}`,
      goldIr,
      sessionSettings: { ...DEFAULT_SETTINGS },
      solveResponse: null,
      includeTaskB: false, // 0 abstain rows in Task B
      isNearBoundaryAbstain: tpl.nearBoundary,
      abstainTopicHint: topicHint,
    });
  }

  return seeds;
}
