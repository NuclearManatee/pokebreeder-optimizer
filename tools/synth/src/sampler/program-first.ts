import {
  CATALOG_EGG_GROUPS,
  CATALOG_NATURES,
  CATALOG_POKEMON,
  DEFAULT_SETTINGS,
  formatDsl,
  mergeQueryWithSettings,
  parseDsl,
  solveBreederQuery,
  type BreederQueryIR,
  type GraphRunner,
  type NatureStat,
  type QueryIntent,
  type SessionSettings,
  type SolveResponse,
} from '@pokebreeder/core';
import type { GoldenEvalEntry } from '../contracts-loader.ts';
import type { QuotaTarget, ScenarioSeed, StyleRegister, SynthCategory, SynthMode } from '../types.ts';
import { registerEvolutionEdges } from '../apigen/stage1-format.ts';
import { computeSplitGroupKey, extractEntityPairKey, ICONIC_DEMO_PAIRS } from './dedup.ts';
import { generateAbstainSeeds } from './query-first-abstain.ts';

const STYLE_REGISTERS: readonly StyleRegister[] = [
  'direct',
  'gamer_slang',
  'terse_terminal',
  'uncertain_indirect',
  'mild_typo',
];

const NATURE_STATS: readonly NatureStat[] = ['attack', 'defense', 'sp_atk', 'sp_def', 'speed'];

const GBNF_ENTITY_RE = /^[A-Za-z][A-Za-z0-9'.-]{0,19}(?: [A-Za-z][A-Za-z0-9'.-]{0,19}){0,4}$/;

export function getQuotaTarget(mode: SynthMode): QuotaTarget {
  if (mode === 'mini') {
    return {
      mode: 'mini',
      taskATotal: 40,
      taskBTotal: 16,
      imatrixLines: 8,
      categoryTaskACounts: {
        direct: 9,
        multi_constraint: 11,
        colloquial_slang: 6,
        impossible_empty: 5,
        out_of_scope_abstain: 5,
        multi_hop_hard: 2,
        in_domain_utility: 2,
      },
      categoryTaskBCounts: {
        direct: 3,
        multi_constraint: 3,
        colloquial_slang: 1,
        impossible_empty: 5,
        out_of_scope_abstain: 0,
        multi_hop_hard: 2,
        in_domain_utility: 2,
      },
    };
  }
  if (mode === 'pilot') {
    return {
      mode: 'pilot',
      taskATotal: 400,
      taskBTotal: 160,
      imatrixLines: 80,
      categoryTaskACounts: {
        direct: 88,
        multi_constraint: 112,
        colloquial_slang: 64,
        impossible_empty: 48,
        out_of_scope_abstain: 48,
        multi_hop_hard: 20,
        in_domain_utility: 20,
      },
      categoryTaskBCounts: {
        direct: 30,
        multi_constraint: 32,
        colloquial_slang: 16,
        impossible_empty: 48,
        out_of_scope_abstain: 0,
        multi_hop_hard: 20,
        in_domain_utility: 14,
      },
    };
  }
  return {
    mode: 'full',
    taskATotal: 8000,
    taskBTotal: 3200,
    imatrixLines: 250,
    categoryTaskACounts: {
      direct: 1760,
      multi_constraint: 2240,
      colloquial_slang: 1280,
      impossible_empty: 960,
      out_of_scope_abstain: 960,
      multi_hop_hard: 400,
      in_domain_utility: 400,
    },
    categoryTaskBCounts: {
      direct: 600,
      multi_constraint: 640,
      colloquial_slang: 320,
      impossible_empty: 960,
      out_of_scope_abstain: 0,
      multi_hop_hard: 400,
      in_domain_utility: 280,
    },
  };
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i]!;
    items[i] = items[j]!;
    items[j] = tmp;
  }
  return items;
}

/**
 * Folds diacritics so DSL entity names strictly obey `contracts/dsl.gbnf` (`[A-Za-z0-9'.-]`).
 */
export function normalizeDslAscii(dslText: string): string {
  return dslText.normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

export function isDslEntitiesGbnfSafe(dslText: string): boolean {
  const lines = dslText.split('\n');
  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) return false;
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    if (
      key === 'target' ||
      key === 'partner' ||
      key === 'move' ||
      key === 'ability' ||
      key === 'from' ||
      key === 'to'
    ) {
      if (!GBNF_ENTITY_RE.test(val)) return false;
    } else if (key === 'exclude') {
      const parts = val.split(', ');
      if (parts.length > 5) return false;
      for (const p of parts) {
        if (!GBNF_ENTITY_RE.test(p)) return false;
      }
    }
  }
  return true;
}

interface EggMoveRow {
  targetSlug: string;
  baseStageSlug: string;
  isBaby: boolean;
  requiresEverstoneForForm: boolean;
  genderRate: number;
  moveSlug: string;
  mirrorHerbTransferable: boolean;
  specialItem: string | null;
}

interface AbilityJoinRow {
  pokemonSlug: string;
  abilitySlug: string;
  isHidden: boolean;
}

interface EvoJoinRow {
  fromSlug: string;
  toSlug: string;
  requiresTrade: boolean;
  requiresItem: boolean;
}

interface BridgePairRow {
  groupASlug: string;
  groupBSlug: string;
}

interface PokemonMetaRow {
  slug: string;
  baseStageSlug: string;
  canBreed: boolean;
  isBaby: boolean;
  isDitto: boolean;
  isGenderless: boolean;
  requiresEverstoneForForm: boolean;
  genderRate: number;
  canBeMale?: boolean;
  canBeFemale?: boolean;
  firstBreedableStageSlug?: string | null;
}

interface MultiHopEggMovePair {
  targetSlug: string;
  moveSlug: string;
  hopCount: 2 | 3;
}

interface GraphSamplingPools {
  eggMoves: EggMoveRow[];
  multiHopEggMoves: Array<MultiHopEggMovePair & { learnerCount: number }>;
  directDonorsByMove: Map<string, string[]>;
  countByMove: Map<string, number>;
  abilitiesByPokemon: Map<string, AbilityJoinRow[]>;
  noHaPokemon: string[];
  evoEdges: EvoJoinRow[];
  evo2HopPairs: Array<{ fromSlug: string; toSlug: string }>;
  bridgePairs: BridgePairRow[];
  breedablePokemon: PokemonMetaRow[];
  dimorphicSlugs: Set<string>;
}

export async function loadGraphPools(runner: GraphRunner): Promise<GraphSamplingPools> {
  const pokemonRows = await runner.query<PokemonMetaRow>(
    `MATCH (p:Pokemon)
     RETURN p.slug AS slug, p.baseStageSlug AS baseStageSlug, p.canBreed AS canBreed,
            p.isBaby AS isBaby, p.isDitto AS isDitto, p.isGenderless AS isGenderless,
            p.requiresEverstoneForForm AS requiresEverstoneForForm, p.genderRate AS genderRate,
            p.canBeMale AS canBeMale, p.canBeFemale AS canBeFemale,
            p.firstBreedableStageSlug AS firstBreedableStageSlug
     ORDER BY p.slug`
  );

  const eggMovesRaw = await runner.query<EggMoveRow & { learnerCount?: number }>(
    `MATCH (p:Pokemon)-[r:LEARNS_MOVE]->(m:Move)
     WHERE r.isEggMove = true AND p.slug = p.baseStageSlug
     RETURN p.slug AS targetSlug, p.baseStageSlug AS baseStageSlug, p.isBaby AS isBaby,
            p.requiresEverstoneForForm AS requiresEverstoneForForm, p.genderRate AS genderRate,
            m.slug AS moveSlug, r.mirrorHerbTransferable AS mirrorHerbTransferable,
            r.specialItem AS specialItem
     ORDER BY p.slug, m.slug`
  );

  const moveCounts = await runner.query<{ moveSlug: string; learnerCount: number }>(
    `MATCH (:Pokemon)-[r:LEARNS_MOVE]->(m:Move)
     RETURN m.slug AS moveSlug, count(r) AS learnerCount`
  );
  const countByMove = new Map(moveCounts.map((c) => [c.moveSlug, Number(c.learnerCount)]));
  // Prefer authentic Egg Moves (<= 60 learners), putting fast <= 25 learner moves first
  const fastEggMoves = eggMovesRaw.filter((em) => (countByMove.get(em.moveSlug) ?? 0) <= 25);
  const mediumEggMoves = eggMovesRaw.filter((em) => {
    const cnt = countByMove.get(em.moveSlug) ?? 0;
    return cnt > 25 && cnt <= 60;
  });
  const eggMoves = [...fastEggMoves, ...mediumEggMoves];

  const abilityRows = await runner.query<AbilityJoinRow>(
    `MATCH (p:Pokemon)-[r:HAS_ABILITY]->(a:Ability)
     RETURN p.slug AS pokemonSlug, a.slug AS abilitySlug, r.isHidden AS isHidden
     ORDER BY p.slug, r.slot`
  );

  const evoEdges = await runner.query<EvoJoinRow>(
    `MATCH (a:Pokemon)-[r:EVOLVES_TO]->(b:Pokemon)
     RETURN a.slug AS fromSlug, b.slug AS toSlug,
            r.requiresTrade AS requiresTrade, r.requiresItem AS requiresItem
     ORDER BY a.slug, b.slug`
  );
  registerEvolutionEdges(evoEdges);

  const evo2HopPairs = await runner.query<{ fromSlug: string; toSlug: string }>(
    `MATCH (a:Pokemon)-[:EVOLVES_TO]->(:Pokemon)-[:EVOLVES_TO]->(c:Pokemon)
     RETURN DISTINCT a.slug AS fromSlug, c.slug AS toSlug
     ORDER BY a.slug, c.slug`
  );

  const bridgePairs = await runner.query<BridgePairRow>(
    `MATCH (p:Pokemon)-[:IN_EGG_GROUP]->(g1:EggGroup),
           (p)-[:IN_EGG_GROUP]->(g2:EggGroup)
     WHERE p.canBreed = true AND g1.slug < g2.slug
     RETURN DISTINCT g1.slug AS groupASlug, g2.slug AS groupBSlug
     ORDER BY g1.slug, g2.slug`
  );

  const abilitiesByPokemon = new Map<string, AbilityJoinRow[]>();
  for (const row of abilityRows) {
    const arr = abilitiesByPokemon.get(row.pokemonSlug) ?? [];
    arr.push(row);
    abilitiesByPokemon.set(row.pokemonSlug, arr);
  }

  const noHaPokemon = pokemonRows
    .filter((p) => p.canBreed && !p.isDitto)
    .filter((p) => !(abilitiesByPokemon.get(p.slug) ?? []).some((a) => a.isHidden))
    .map((p) => p.slug);

  const dimorphicSlugs = new Set<string>([
    'indeedee-male',
    'indeedee-female',
    'meowstic-male',
    'meowstic-female',
    'oinkologne-male',
    'oinkologne-female',
    'basculegion-male',
    'basculegion-female',
  ]);

  const eggGroupMembers = await runner.query<{ pokemonSlug: string; eggGroupSlug: string }>(
    `MATCH (p:Pokemon)-[:IN_EGG_GROUP]->(eg:EggGroup)
     RETURN p.slug AS pokemonSlug, eg.slug AS eggGroupSlug`
  );

  const moveLearnerRows = await runner.query<{
    pokemonSlug: string;
    moveSlug: string;
    isEggMove: boolean;
    canBeDirectDonor: boolean;
  }>(
    `MATCH (p:Pokemon)-[r:LEARNS_MOVE]->(m:Move)
     WHERE r.canBeDirectDonor = true OR r.isEggMove = true
     RETURN p.slug AS pokemonSlug, m.slug AS moveSlug,
            r.isEggMove AS isEggMove, r.canBeDirectDonor AS canBeDirectDonor`
  );

  const pokeBySlug = new Map(pokemonRows.map((p) => [p.slug, p]));
  const eggGroupsByPoke = new Map<string, string[]>();
  const byEggGroup = new Map<string, string[]>();
  for (const row of eggGroupMembers) {
    if (row.eggGroupSlug === 'ditto' || row.eggGroupSlug === 'no-eggs') continue;
    const pList = eggGroupsByPoke.get(row.pokemonSlug) ?? [];
    pList.push(row.eggGroupSlug);
    eggGroupsByPoke.set(row.pokemonSlug, pList);
    const gList = byEggGroup.get(row.eggGroupSlug) ?? [];
    gList.push(row.pokemonSlug);
    byEggGroup.set(row.eggGroupSlug, gList);
  }

  const learnersByLineAndMove = new Set<string>();
  const learnsByMove = new Map<string, Map<string, { isEggMove: boolean; canBeDirectDonor: boolean }>>();
  const directDonorsByMove = new Map<string, string[]>();
  for (const row of moveLearnerRows) {
    let m = learnsByMove.get(row.moveSlug);
    if (!m) {
      m = new Map();
      learnsByMove.set(row.moveSlug, m);
    }
    const existing = m.get(row.pokemonSlug);
    m.set(row.pokemonSlug, {
      isEggMove: Boolean(existing?.isEggMove || row.isEggMove),
      canBeDirectDonor: Boolean(existing?.canBeDirectDonor || row.canBeDirectDonor),
    });
    if (row.canBeDirectDonor) {
      const pNode = pokeBySlug.get(row.pokemonSlug);
      if (pNode) {
        learnersByLineAndMove.add(`${pNode.baseStageSlug}::${row.moveSlug}`);
        const canMale = pNode.canBeMale ?? (pNode.genderRate !== -1 && pNode.genderRate !== 8);
        if (pNode.canBreed && canMale) {
          const list = directDonorsByMove.get(row.moveSlug) ?? [];
          if (!list.includes(pNode.baseStageSlug)) list.push(pNode.baseStageSlug);
          directDonorsByMove.set(row.moveSlug, list);
        }
      }
    }
  }

  const multiHopEggMoves: Array<MultiHopEggMovePair & { learnerCount: number }> = [];
  if (eggGroupMembers.length > 0 && moveLearnerRows.length > 0) {
    for (const [moveSlug, learners] of learnsByMove.entries()) {
      const learnerCount = countByMove.get(moveSlug) ?? 0;
      if (learnerCount > 60) continue;
      const directDonors = new Set<string>();
      for (const [slug, info] of learners.entries()) {
        const p = pokeBySlug.get(slug);
        const canMale = p?.canBeMale ?? (p ? p.genderRate !== -1 && p.genderRate !== 8 : false);
        if (p && p.canBreed && canMale && info.canBeDirectDonor) {
          directDonors.add(slug);
        }
      }
      if (directDonors.size === 0) continue;

      for (const [targetSlug, info] of learners.entries()) {
        if (!info.isEggMove) continue;
        const targetNode = pokeBySlug.get(targetSlug);
        if (!targetNode || targetNode.slug !== targetNode.baseStageSlug) continue;
        if (learnersByLineAndMove.has(`${targetNode.baseStageSlug}::${moveSlug}`)) continue;

        const breedSlug = targetNode.firstBreedableStageSlug ?? (targetNode.canBreed ? targetNode.slug : null);
        const breedNode = breedSlug ? pokeBySlug.get(breedSlug) : undefined;
        const canFemale =
          breedNode?.canBeFemale ?? (breedNode ? breedNode.genderRate !== -1 && breedNode.genderRate !== 0 : false);
        if (!breedNode || !breedNode.canBreed || !canFemale) continue;

        const dist = new Map<string, number>([[breedNode.slug, 0]]);
        const queue: string[] = [breedNode.slug];
        let foundHop: number | null = null;
        while (queue.length > 0 && foundHop === null) {
          const cur = queue.shift()!;
          const d = dist.get(cur)!;
          if (d >= 3) continue;
          for (const eg of eggGroupsByPoke.get(cur) ?? []) {
            for (const neighbor of byEggGroup.get(eg) ?? []) {
              if (neighbor === cur) continue;
              const nNode = pokeBySlug.get(neighbor);
              if (!nNode || !nNode.canBreed) continue;
              const nextHop = d + 1;
              if (directDonors.has(neighbor)) {
                foundHop = nextHop;
                break;
              }
              const nCanMale = nNode.canBeMale ?? (nNode.genderRate !== -1 && nNode.genderRate !== 8);
              const nCanFemale = nNode.canBeFemale ?? (nNode.genderRate !== -1 && nNode.genderRate !== 0);
              const nInfo = learners.get(neighbor);
              if (
                !dist.has(neighbor) &&
                nCanMale &&
                nCanFemale &&
                nInfo &&
                (nInfo.isEggMove || nInfo.canBeDirectDonor)
              ) {
                dist.set(neighbor, nextHop);
                queue.push(neighbor);
              }
            }
            if (foundHop !== null) break;
          }
        }
        if (foundHop === 2 || foundHop === 3) {
          multiHopEggMoves.push({ targetSlug, moveSlug, hopCount: foundHop, learnerCount });
        }
      }
    }
  }

  return {
    eggMoves,
    multiHopEggMoves,
    directDonorsByMove,
    countByMove,
    abilitiesByPokemon,
    noHaPokemon,
    evoEdges,
    evo2HopPairs,
    bridgePairs,
    breedablePokemon: pokemonRows.filter((p) => p.canBreed && !p.isDitto),
    dimorphicSlugs,
  };
}

function buildHoldoutPairSet(
  goldenEval: GoldenEvalEntry[] | null,
  rng: () => number
): Set<string> {
  if (!goldenEval || goldenEval.length === 0) return new Set();
  const pairs = new Set<string>();
  for (const g of goldenEval) {
    try {
      const settings =
        (g as GoldenEvalEntry & { session_settings?: SessionSettings }).session_settings ??
        DEFAULT_SETTINGS;
      const ir = parseDsl(g.gold_dsl, settings);
      const key = extractEntityPairKey(ir);
      if (key && !ICONIC_DEMO_PAIRS.has(key)) {
        pairs.add(key);
      }
    } catch {
      // ignore invalid golden entries if any
    }
  }
  const sorted = Array.from(pairs).sort();
  shuffleInPlace(sorted, rng);
  // Hold out ~40% of golden eval entity pairs from training completely
  const holdoutCount = Math.ceil(sorted.length * 0.4);
  return new Set(sorted.slice(0, holdoutCount));
}

function makeIrFromDraft(
  intent: QueryIntent,
  entities: BreederQueryIR['entities'],
  overrides: BreederQueryIR['overrides'] = {},
  excludedFamilies: string[] = [],
  settings: SessionSettings = DEFAULT_SETTINGS
): BreederQueryIR {
  const merged = mergeQueryWithSettings(overrides, settings, excludedFamilies);
  return {
    schemaVersion: 'ir-v1',
    intent,
    entities,
    constraints: merged.constraints,
    overrides: merged.overrides,
  };
}

export interface SampleScenariosOptions {
  mode: SynthMode;
  runner: GraphRunner;
  goldenEval?: GoldenEvalEntry[] | null;
  oversampleFactor?: number;
  seed?: number;
}

/**
 * Samples stratified Program-First (in-domain + impossible `[]`) and Query-First (`abstain`)
 * scenario seeds directly from `data/pokedex.rl` + `packages/core`.
 */
type SolverIntent = 'breeding_plan' | 'evolution_path' | 'egg_bridge';

function getCategoryIntentTargets(mode: SynthMode): Record<SynthCategory, Record<SolverIntent, number>> {
  if (mode === 'mini') {
    return {
      direct: { breeding_plan: 6, evolution_path: 2, egg_bridge: 1 },
      multi_constraint: { breeding_plan: 8, evolution_path: 2, egg_bridge: 1 },
      colloquial_slang: { breeding_plan: 4, evolution_path: 1, egg_bridge: 1 },
      impossible_empty: { breeding_plan: 4, evolution_path: 1, egg_bridge: 0 },
      out_of_scope_abstain: { breeding_plan: 0, evolution_path: 0, egg_bridge: 0 },
      multi_hop_hard: { breeding_plan: 2, evolution_path: 0, egg_bridge: 0 },
      in_domain_utility: { breeding_plan: 1, evolution_path: 0, egg_bridge: 1 },
    };
  }
  const scale = mode === 'pilot' ? 1 : 20;
  return {
    direct: { breeding_plan: 64 * scale, evolution_path: 16 * scale, egg_bridge: 8 * scale },
    multi_constraint: { breeding_plan: 84 * scale, evolution_path: 20 * scale, egg_bridge: 8 * scale },
    colloquial_slang: { breeding_plan: 48 * scale, evolution_path: 8 * scale, egg_bridge: 8 * scale },
    impossible_empty: { breeding_plan: 32 * scale, evolution_path: 12 * scale, egg_bridge: 4 * scale },
    out_of_scope_abstain: { breeding_plan: 0, evolution_path: 0, egg_bridge: 0 },
    multi_hop_hard: { breeding_plan: 20 * scale, evolution_path: 0, egg_bridge: 0 },
    in_domain_utility: { breeding_plan: 8 * scale, evolution_path: 0, egg_bridge: 12 * scale },
  };
}

function interleaveByIntent(items: ScenarioSeed[]): ScenarioSeed[] {
  const byIntent: Record<QueryIntent, ScenarioSeed[]> = {
    breeding_plan: [],
    evolution_path: [],
    egg_bridge: [],
    abstain: [],
  };
  for (const s of items) {
    byIntent[s.intent].push(s);
  }
  const total = items.length;
  if (total === 0) return items;
  const out: ScenarioSeed[] = [];
  const cursors: Record<QueryIntent, number> = {
    breeding_plan: 0,
    evolution_path: 0,
    egg_bridge: 0,
    abstain: 0,
  };
  const order: QueryIntent[] = ['breeding_plan', 'evolution_path', 'egg_bridge', 'abstain'];
  for (let step = 0; out.length < total; step++) {
    let bestIntent: QueryIntent | null = null;
    let maxDeficit = -Infinity;
    for (const intent of order) {
      const len = byIntent[intent].length;
      const cur = cursors[intent];
      if (cur >= len) continue;
      const expected = (len * (out.length + 1)) / total;
      const deficit = expected - cur;
      if (deficit > maxDeficit) {
        maxDeficit = deficit;
        bestIntent = intent;
      }
    }
    if (!bestIntent) break;
    out.push(byIntent[bestIntent][cursors[bestIntent]++]!);
  }
  return out;
}

export async function sampleScenarioSeeds(options: SampleScenariosOptions): Promise<{
  seeds: ScenarioSeed[];
  heldOutGoldenPairs: number;
}> {
  const quota = getQuotaTarget(options.mode);
  const oversample = options.oversampleFactor ?? (options.mode === 'mini' ? 1.75 : 1.55);
  const rng = createMulberry32(options.seed ?? 20261208);

  const pools = await loadGraphPools(options.runner);
  const heldOutPairs = buildHoldoutPairSet(options.goldenEval ?? null, rng);

  const natureSlugs = CATALOG_NATURES.map((n) => n.slug);
  const eggGroupSlugs = CATALOG_EGG_GROUPS.map((g) => g.slug);
  const breedableSlugs = pools.breedablePokemon.map((p) => p.slug);

  const seenUniqueDsl = new Set<string>();
  const solveCache = new Map<string, SolveResponse | null>();
  const buckets: Record<SynthCategory, ScenarioSeed[]> = {
    direct: [],
    multi_constraint: [],
    colloquial_slang: [],
    impossible_empty: [],
    out_of_scope_abstain: [],
    multi_hop_hard: [],
    in_domain_utility: [],
  };

  let nextId = 1;

  const tryCommitCandidate = async (
    category: SynthCategory,
    ir: BreederQueryIR,
    style: StyleRegister,
    hardTopologyTag?: ScenarioSeed['hardTopologyTag'],
    allowDuplicateDsl: boolean = false,
    sessionSettings: SessionSettings = DEFAULT_SETTINGS
  ): Promise<boolean> => {
    const pairKey = extractEntityPairKey(ir);
    if (pairKey && heldOutPairs.has(pairKey)) {
      return false;
    }

    const rawDsl = formatDsl(ir, sessionSettings);
    const goldDsl = normalizeDslAscii(rawDsl);
    if (!isDslEntitiesGbnfSafe(goldDsl)) {
      return false;
    }

    let parsedIr: BreederQueryIR;
    try {
      parsedIr = parseDsl(goldDsl, sessionSettings);
    } catch {
      return false;
    }

    const uniqueKey = `${category}::${goldDsl}`;
    if (!allowDuplicateDsl && seenUniqueDsl.has(uniqueKey)) {
      return false;
    }

    const cacheKey = `${goldDsl}@@${JSON.stringify(sessionSettings)}`;
    let solve = solveCache.get(cacheKey);
    if (solve === undefined) {
      try {
        solve = await solveBreederQuery(parsedIr, options.runner);
      } catch {
        solve = null;
      }
      solveCache.set(cacheKey, solve);
    }
    if (!solve) {
      return false;
    }
    if (category === 'impossible_empty' && solve.status !== 'empty') {
      return false;
    }
    if (category !== 'impossible_empty' && solve.status !== 'ok') {
      return false;
    }

    let resolvedHardTag = hardTopologyTag;
    if (category === 'multi_hop_hard') {
      const topSol = solve.solutions[0];
      if (!topSol || topSol.kind !== 'breeding_plan') return false;
      const isMultiHop = topSol.hopCount >= 2;
      const isLightBall = topSol.donorLearnMethod === 'light-ball' || topSol.donorSpecialItem === 'light-ball';
      // 0% 0-hop native/TM/Mirror-Herb routes allowed in Category 6 (only 1+-hop or Light Ball)
      if (topSol.hopCount === 0 && !isLightBall) {
        return false;
      }
      if (hardTopologyTag === 'multi_hop' && pools.multiHopEggMoves.length > 0 && !isMultiHop) {
        return false;
      }
      if (!isMultiHop && !resolvedHardTag) {
        return false;
      }
      resolvedHardTag = isMultiHop ? 'multi_hop' : resolvedHardTag;
    }

    seenUniqueDsl.add(uniqueKey);
    const scenarioId = `scn_${String(nextId++).padStart(5, '0')}`;
    buckets[category].push({
      scenarioId,
      category,
      intent: parsedIr.intent,
      styleRegister: style,
      splitGroupKey: computeSplitGroupKey(parsedIr, scenarioId),
      entityPairKey: pairKey,
      goldDsl,
      goldIr: parsedIr,
      sessionSettings: { ...sessionSettings },
      solveResponse: solve,
      includeTaskB: false,
      hardTopologyTag: resolvedHardTag,
    });
    return true;
  };

  const intentTargets = getCategoryIntentTargets(options.mode);
  const oversampleTarget = (count: number): number => Math.ceil(count * oversample);

  const fillPoolWithTwoPasses = async (
    category: SynthCategory,
    drafts: Array<{
      ir: BreederQueryIR;
      tag?: ScenarioSeed['hardTopologyTag'];
      settings?: SessionSettings;
    }>,
    styles: readonly StyleRegister[],
    desiredCount: number
  ): Promise<void> => {
    if (desiredCount <= 0 || drafts.length === 0) return;
    let added = 0;
    // Pass 1: unique gold DSLs only
    for (let i = 0; i < drafts.length && added < desiredCount; i++) {
      const d = drafts[i]!;
      const ok = await tryCommitCandidate(
        category,
        d.ir,
        styles[i % styles.length]!,
        d.tag,
        false,
        d.settings ?? DEFAULT_SETTINGS
      );
      if (ok) added++;
    }
    // Pass 2: if unique RelateDB combinations exhausted (e.g. egg_bridge / full scale),
    // generate distinct style-register variants reusing cached SolveResponse
    if (added < desiredCount) {
      const validCached = drafts.filter((d) => {
        const dsl = normalizeDslAscii(formatDsl(d.ir, d.settings ?? DEFAULT_SETTINGS));
        return seenUniqueDsl.has(`${category}::${dsl}`);
      });
      const fallbackPool = validCached.length > 0 ? validCached : drafts;
      let safety = 0;
      const maxSafety = desiredCount * 6;
      for (let round = 1; added < desiredCount && safety < maxSafety; round++) {
        for (let i = 0; i < fallbackPool.length && added < desiredCount && safety < maxSafety; i++) {
          safety++;
          const d = fallbackPool[i]!;
          const ok = await tryCommitCandidate(
            category,
            d.ir,
            styles[(i + round) % styles.length]!,
            d.tag,
            true,
            d.settings ?? DEFAULT_SETTINGS
          );
          if (ok) added++;
        }
      }
    }
  };

  const fastCount = pools.eggMoves.filter((e) => e.moveSlug !== 'roost' && e.moveSlug !== 'hone-claws' && e.moveSlug !== 'mist' && e.moveSlug !== 'double-kick').length;
  // Preserve fast-first tier while shuffling within tiers so mini/pilot avoid slow 3-hop hubs
  const tierBoundary = Math.min(pools.eggMoves.length, Math.max(1, Math.floor(fastCount * 0.7)));
  const shuffledEggMoves = [
    ...shuffleInPlace(pools.eggMoves.slice(0, tierBoundary), rng),
    ...shuffleInPlace(pools.eggMoves.slice(tierBoundary), rng),
  ];
  const shuffledEvos = shuffleInPlace([...pools.evoEdges], rng);
  const shuffledEvo2 = shuffleInPlace([...pools.evo2HopPairs], rng);
  const shuffledBridges = shuffleInPlace([...pools.bridgePairs], rng);
  const shuffledBreedable = shuffleInPlace([...pools.breedablePokemon], rng);

  // 1. Category 6: Enforce >= 60% genuine multi-hop (2-hop & 3-hop) and <= 40% 1-hop Baby/Regional/Light-Ball/Dimorphic (0% 0-hop native/TM)
  const hardEggMoves = shuffledEggMoves.filter(
    (e) =>
      e.isBaby ||
      e.requiresEverstoneForForm ||
      e.specialItem === 'light-ball' ||
      pools.dimorphicSlugs.has(e.targetSlug)
  );
  const cat6EdgeCaseDrafts = hardEggMoves.map((em, i) => {
    const tag: ScenarioSeed['hardTopologyTag'] =
      em.specialItem === 'light-ball'
        ? 'light_ball'
        : em.isBaby
          ? 'baby_pokemon'
          : em.requiresEverstoneForForm
            ? 'regional_everstone'
            : 'dimorphism';
    const overrides: BreederQueryIR['overrides'] = i % 4 === 1 ? { forbidTrade: true } : {};
    return {
      ir: makeIrFromDraft('breeding_plan', { targetPokemon: em.targetSlug, move: em.moveSlug }, overrides),
      tag,
    };
  });

  const totalCat6Target = oversampleTarget(intentTargets.multi_hop_hard.breeding_plan);
  if (pools.multiHopEggMoves.length > 0) {
    const threeHop = shuffleInPlace(
      pools.multiHopEggMoves.filter((m) => m.hopCount === 3),
      rng
    ).sort((a, b) => a.learnerCount - b.learnerCount);
    const twoHop = shuffleInPlace(
      pools.multiHopEggMoves.filter((m) => m.hopCount === 2),
      rng
    ).sort((a, b) => a.learnerCount - b.learnerCount);
    // Put 3-hop paths up front interleaved with 2-hop so both 3-hop and 2-hop appear in pilot & full
    const orderedMultiHop: MultiHopEggMovePair[] = [];
    const maxLen = Math.max(threeHop.length, twoHop.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < threeHop.length) orderedMultiHop.push(threeHop[i]!);
      if (i < twoHop.length) orderedMultiHop.push(twoHop[i]!);
    }
    const cat6MultiHopDrafts: Array<{ ir: BreederQueryIR; tag: ScenarioSeed['hardTopologyTag'] }> = [];
    for (let c = 0; c < 4; c++) {
      for (let i = 0; i < orderedMultiHop.length; i++) {
        const mh = orderedMultiHop[i]!;
        const abList = pools.abilitiesByPokemon.get(mh.targetSlug) ?? [];
        const ha = abList.find((a) => a.isHidden);
        const nat = natureSlugs[(i + c * 7) % natureSlugs.length]!;
        const overrides: BreederQueryIR['overrides'] = {};
        if (c === 1) overrides.forbidTrade = true;
        if (c === 2) overrides.forbidEvoItems = true;
        const entities: BreederQueryIR['entities'] = {
          targetPokemon: mh.targetSlug,
          move: mh.moveSlug,
          ...(c === 2 && ha ? { ability: { kind: 'hidden' } } : {}),
          ...(c === 3 ? { nature: nat } : {}),
        };
        cat6MultiHopDrafts.push({
          ir: makeIrFromDraft('breeding_plan', entities, overrides),
          tag: 'multi_hop',
        });
      }
    }

    const multiHopDesired = Math.ceil(totalCat6Target * 0.75);
    await fillPoolWithTwoPasses(
      'multi_hop_hard',
      cat6MultiHopDrafts,
      STYLE_REGISTERS,
      multiHopDesired
    );
    const edgeCaseDesired = Math.max(0, totalCat6Target - buckets.multi_hop_hard.length);
    await fillPoolWithTwoPasses(
      'multi_hop_hard',
      cat6EdgeCaseDrafts,
      STYLE_REGISTERS,
      edgeCaseDesired
    );
    // Interleave 2 multi_hop : 1 edge_case so prefixes taken by cli.ts maintain ~67% >=2-hop and ~33% edge cases
    const mhItems = buckets.multi_hop_hard.filter((s) => s.hardTopologyTag === 'multi_hop');
    const ecItems = buckets.multi_hop_hard.filter((s) => s.hardTopologyTag !== 'multi_hop');
    const interleavedCat6: ScenarioSeed[] = [];
    let mi = 0;
    let ei = 0;
    while (mi < mhItems.length || ei < ecItems.length) {
      if (mi < mhItems.length) interleavedCat6.push(mhItems[mi++]!);
      if (mi < mhItems.length) interleavedCat6.push(mhItems[mi++]!);
      if (ei < ecItems.length) interleavedCat6.push(ecItems[ei++]!);
    }
    buckets.multi_hop_hard = interleavedCat6;
  } else {
    const cat6FallbackDrafts = [...cat6EdgeCaseDrafts, ...shuffledEggMoves.map((em) => ({
      ir: makeIrFromDraft('breeding_plan', { targetPokemon: em.targetSlug, move: em.moveSlug }),
    }))];
    await fillPoolWithTwoPasses(
      'multi_hop_hard',
      cat6FallbackDrafts,
      STYLE_REGISTERS,
      totalCat6Target
    );
  }

  // 2. Category 4: Impossible constraints / empty results (`[]`) per intent
  const donorExcludedDrafts: Array<{ ir: BreederQueryIR }> = [];
  for (let i = 0; i < shuffledEggMoves.length && donorExcludedDrafts.length < 180; i++) {
    const em = shuffledEggMoves[i]!;
    if ((pools.countByMove.get(em.moveSlug) ?? 999) > 20) continue;
    const donors = (pools.directDonorsByMove.get(em.moveSlug) ?? []).filter(
      (d) => d !== em.baseStageSlug && d !== em.targetSlug
    );
    if (donors.length >= 1 && donors.length <= 3) {
      donorExcludedDrafts.push({
        ir: makeIrFromDraft(
          'breeding_plan',
          { targetPokemon: em.targetSlug, move: em.moveSlug },
          i % 3 === 0 ? { forbidTrade: true, forbidEvoItems: true } : {},
          donors
        ),
      });
    } else if (donors.length >= 2) {
      donorExcludedDrafts.push({
        ir: makeIrFromDraft(
          'breeding_plan',
          { targetPokemon: em.targetSlug, move: em.moveSlug },
          { forbidTrade: true, forbidEvoItems: true },
          donors.slice(0, 3)
        ),
      });
    }
  }
  const cat4BreedingDrafts: Array<{ ir: BreederQueryIR }> = [
    ...donorExcludedDrafts,
    { ir: makeIrFromDraft('breeding_plan', { targetPokemon: 'tyrogue', move: 'vacuum-wave', ability: { kind: 'hidden' } }, { allowDitto: false }) },
    { ir: makeIrFromDraft('breeding_plan', { targetPokemon: 'pichu', move: 'volt-tackle' }, { forbidEvoItems: true }) },
    { ir: makeIrFromDraft('breeding_plan', { targetPokemon: 'ditto' }) },
    { ir: makeIrFromDraft('breeding_plan', { targetPokemon: 'ditto', partnerPokemon: 'ditto' }) },
    { ir: makeIrFromDraft('breeding_plan', { targetPokemon: 'ditto', partnerPokemon: 'pikachu' }) },
    { ir: makeIrFromDraft('breeding_plan', { targetPokemon: 'ursaluna-bloodmoon' }) },
    { ir: makeIrFromDraft('breeding_plan', { targetPokemon: 'ursaluna-bloodmoon', partnerPokemon: 'ditto' }) },
    ...pools.noHaPokemon.map((slug) => ({
      ir: makeIrFromDraft('breeding_plan', { targetPokemon: slug, ability: { kind: 'hidden' } }),
    })),
    ...pools.breedablePokemon
      .filter((p) => p.isGenderless || p.genderRate === 0)
      .map((p) => ({
        ir: makeIrFromDraft('breeding_plan', { targetPokemon: p.slug }, { allowDitto: false }),
      })),
  ];
  // Add large pool of incompatible partner pairs with allowDitto: false
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < shuffledBreedable.length; i++) {
      const a = shuffledBreedable[i]!;
      const b = shuffledBreedable[(i * 7 + pass * 19 + 3) % shuffledBreedable.length]!;
      if (a.slug === b.slug) continue;
      cat4BreedingDrafts.push({
        ir: makeIrFromDraft(
          'breeding_plan',
          { targetPokemon: a.slug, partnerPokemon: b.slug },
          { allowDitto: false }
        ),
      });
    }
  }
  shuffleInPlace(cat4BreedingDrafts, rng);

  // Build 2-step chains (`from -> mid -> to`) so impossible_empty excludes intermediate stages, NEVER from/to
  const evoEdgesByFrom = new Map<string, EvoJoinRow[]>();
  for (const e of pools.evoEdges) {
    const arr = evoEdgesByFrom.get(e.fromSlug) ?? [];
    arr.push(e);
    evoEdgesByFrom.set(e.fromSlug, arr);
  }
  const evoMidExcludeDrafts: Array<{ ir: BreederQueryIR }> = [];
  for (const e1 of pools.evoEdges) {
    for (const e2 of evoEdgesByFrom.get(e1.toSlug) ?? []) {
      if (e1.fromSlug !== e1.toSlug && e1.toSlug !== e2.toSlug && e1.fromSlug !== e2.toSlug) {
        evoMidExcludeDrafts.push({
          ir: makeIrFromDraft('evolution_path', { fromPokemon: e1.fromSlug, toPokemon: e2.toSlug }, {}, [e1.toSlug]),
        });
      }
    }
  }

  const cat4EvoDrafts: Array<{ ir: BreederQueryIR }> = [
    ...pools.evoEdges
      .filter((e) => e.requiresTrade)
      .map((e) => ({
        ir: makeIrFromDraft('evolution_path', { fromPokemon: e.fromSlug, toPokemon: e.toSlug }, { forbidTrade: true }),
      })),
    ...pools.evoEdges
      .filter((e) => e.requiresItem)
      .map((e) => ({
        ir: makeIrFromDraft('evolution_path', { fromPokemon: e.fromSlug, toPokemon: e.toSlug }, { forbidEvoItems: true }),
      })),
    ...pools.evoEdges
      .filter((e) => e.requiresTrade || e.requiresItem)
      .map((e) => ({
        ir: makeIrFromDraft(
          'evolution_path',
          { fromPokemon: e.fromSlug, toPokemon: e.toSlug },
          { forbidTrade: true, forbidEvoItems: true }
        ),
      })),
    ...evoMidExcludeDrafts.slice(0, 120),
  ];
  shuffleInPlace(cat4EvoDrafts, rng);

  // Avoid sampling Ditto inside impossible_empty egg_bridge pairs (prevent Ditto species/EggGroup confusion)
  const cat4BridgeDrafts: Array<{ ir: BreederQueryIR }> = [
    ...eggGroupSlugs
      .filter((g) => g !== 'no-eggs' && g !== 'ditto')
      .map((g) => ({ ir: makeIrFromDraft('egg_bridge', { groupA: 'no-eggs', groupB: g }) })),
    ...pools.bridgePairs.map((b) => ({
      ir: makeIrFromDraft(
        'egg_bridge',
        { groupA: b.groupASlug, groupB: b.groupBSlug },
        { forbidTrade: true, forbidEvoItems: true }
      ),
    })),
    ...pools.bridgePairs.slice(0, 20).map((b, idx) => ({
      ir: makeIrFromDraft(
        'egg_bridge',
        { groupA: b.groupASlug, groupB: b.groupBSlug },
        { forbidTrade: true, forbidEvoItems: true },
        [breedableSlugs[idx % breedableSlugs.length]!]
      ),
    })),
  ];
  shuffleInPlace(cat4BridgeDrafts, rng);

  await fillPoolWithTwoPasses(
    'impossible_empty',
    cat4BreedingDrafts,
    STYLE_REGISTERS,
    oversampleTarget(intentTargets.impossible_empty.breeding_plan)
  );
  await fillPoolWithTwoPasses(
    'impossible_empty',
    cat4EvoDrafts,
    STYLE_REGISTERS,
    oversampleTarget(intentTargets.impossible_empty.evolution_path)
  );
  await fillPoolWithTwoPasses(
    'impossible_empty',
    cat4BridgeDrafts,
    STYLE_REGISTERS,
    oversampleTarget(intentTargets.impossible_empty.egg_bridge)
  );

  // 3. Category 7: In-domain utility (hatch_booster, nature lookup, egg_bridge utility)
  const boosterExcludes = ['fletchling', 'larvesta', 'rolycoly', 'magby', 'slugma', 'litleo', 'numel'];
  const cat7BreedingDrafts: Array<{ ir: BreederQueryIR }> = [
    { ir: makeIrFromDraft('breeding_plan', { hatchBooster: true }) },
    { ir: makeIrFromDraft('breeding_plan', { hatchBooster: true }, { forbidTrade: true }) },
    { ir: makeIrFromDraft('breeding_plan', { hatchBooster: true }, { forbidEvoItems: true }) },
    { ir: makeIrFromDraft('breeding_plan', { hatchBooster: true }, { forbidTrade: true, forbidEvoItems: true }) },
    ...boosterExcludes.slice(0, 6).map((ex) => ({
      ir: makeIrFromDraft('breeding_plan', { hatchBooster: true }, {}, [ex]),
    })),
    ...natureSlugs.map((n) => ({ ir: makeIrFromDraft('breeding_plan', { nature: n }) })),
    ...NATURE_STATS.flatMap((up) =>
      NATURE_STATS.filter((d) => d !== up).map((down) => ({
        ir: makeIrFromDraft('breeding_plan', { natureUp: up, natureDown: down }),
      }))
    ),
    ...NATURE_STATS.map((up) => ({ ir: makeIrFromDraft('breeding_plan', { natureUp: up }) })),
    ...NATURE_STATS.map((down) => ({ ir: makeIrFromDraft('breeding_plan', { natureDown: down }) })),
  ];
  shuffleInPlace(cat7BreedingDrafts, rng);

  const cat7BridgeDrafts: Array<{ ir: BreederQueryIR }> = [];
  for (const b of shuffledBridges) {
    cat7BridgeDrafts.push({ ir: makeIrFromDraft('egg_bridge', { groupA: b.groupASlug, groupB: b.groupBSlug }) });
    cat7BridgeDrafts.push({
      ir: makeIrFromDraft('egg_bridge', { groupA: b.groupASlug, groupB: b.groupBSlug }, { forbidTrade: true }),
    });
    cat7BridgeDrafts.push({
      ir: makeIrFromDraft('egg_bridge', { groupA: b.groupASlug, groupB: b.groupBSlug }, { forbidEvoItems: true }),
    });
  }
  shuffleInPlace(cat7BridgeDrafts, rng);

  await fillPoolWithTwoPasses(
    'in_domain_utility',
    cat7BreedingDrafts,
    STYLE_REGISTERS,
    oversampleTarget(intentTargets.in_domain_utility.breeding_plan)
  );
  await fillPoolWithTwoPasses(
    'in_domain_utility',
    cat7BridgeDrafts,
    STYLE_REGISTERS,
    oversampleTarget(intentTargets.in_domain_utility.egg_bridge)
  );

  // 4. Categories 1, 2, 3 (direct, multi_constraint, colloquial_slang) per exact intent quotas
  for (const cat of ['direct', 'multi_constraint', 'colloquial_slang'] as const) {
    const styles: readonly StyleRegister[] =
      cat === 'colloquial_slang'
        ? ['gamer_slang', 'mild_typo', 'terse_terminal']
        : STYLE_REGISTERS;
    const targets = intentTargets[cat];

    const breedingDrafts: Array<{ ir: BreederQueryIR; settings?: SessionSettings }> = [];
    const evoDrafts: Array<{ ir: BreederQueryIR; settings?: SessionSettings }> = [];
    const bridgeDrafts: Array<{ ir: BreederQueryIR; settings?: SessionSettings }> = [];

    const cycles = cat === 'multi_constraint' ? 4 : 3;
    for (let c = 0; c < cycles; c++) {
      for (let i = 0; i < shuffledEggMoves.length; i++) {
        const idx = i + c * shuffledEggMoves.length;
        const em = shuffledEggMoves[(i * 3 + c) % shuffledEggMoves.length]!;
        const abList = pools.abilitiesByPokemon.get(em.targetSlug) ?? [];
        const ha = abList.find((a) => a.isHidden);
        const regAb = abList.find((a) => !a.isHidden);
        const nat = natureSlugs[(idx * 5) % natureSlugs.length]!;

        if (cat === 'direct') {
          if (c < 2) {
            breedingDrafts.push({
              ir: makeIrFromDraft('breeding_plan', { targetPokemon: em.targetSlug, move: em.moveSlug }),
            });
          } else {
            const partner = breedableSlugs[(idx * 5 + 3) % breedableSlugs.length]!;
            breedingDrafts.push({
              ir: makeIrFromDraft('breeding_plan', { targetPokemon: em.targetSlug, partnerPokemon: partner }),
            });
          }
        } else if (cat === 'multi_constraint') {
          // Include constrained hatch_booster: true drafts periodically in multi_constraint
          if (idx % 24 === 11) {
            const boostExcl = ['larvesta', 'fletchling', 'rolycoly'].slice(0, ((idx % 2) + 1));
            breedingDrafts.push({
              ir: makeIrFromDraft(
                'breeding_plan',
                { hatchBooster: true },
                { forbidTrade: true, forbidEvoItems: idx % 48 === 11 },
                boostExcl
              ),
            });
          }

          // ~6% reverse Settings-override polarities (ditto: allow, mirror_herb: forbid, trade: allow, evo_items: allow)
          let rowSettings: SessionSettings = DEFAULT_SETTINGS;
          const overrides: BreederQueryIR['overrides'] = {};
          const revKind = idx % 12 === 7 ? (Math.floor(idx / 12) % 4) : -1;
          if (revKind === 0) {
            rowSettings = { ...DEFAULT_SETTINGS, allowDitto: false };
            overrides.allowDitto = true;
          } else if (revKind === 1) {
            rowSettings = { ...DEFAULT_SETTINGS, allowMirrorHerb: true };
            overrides.allowMirrorHerb = false;
          } else if (revKind === 2) {
            rowSettings = { ...DEFAULT_SETTINGS, forbidTrade: true };
            overrides.forbidTrade = false;
          } else if (revKind === 3) {
            rowSettings = { ...DEFAULT_SETTINGS, forbidEvoItems: true };
            overrides.forbidEvoItems = false;
          } else {
            if (idx % 3 === 0) overrides.forbidTrade = true;
            if (idx % 4 === 0) overrides.forbidEvoItems = true;
            if (idx % 5 === 0 && em.mirrorHerbTransferable) overrides.allowMirrorHerb = true;
            if (idx % 7 === 0) overrides.allowDitto = false;
          }

          let exclude: string[] = [];
          if (idx % 4 === 0 && breedableSlugs.length >= 3) {
            const exclCount = (idx % 3) + 1;
            const picked = new Set<string>();
            for (let k = 0; k < exclCount + 2 && picked.size < exclCount; k++) {
              const cand = breedableSlugs[(idx * 13 + k * 7 + 5) % breedableSlugs.length]!;
              if (cand !== em.baseStageSlug && cand !== em.targetSlug) picked.add(cand);
            }
            exclude = Array.from(picked);
          }

          const entities: BreederQueryIR['entities'] = {
            targetPokemon: em.targetSlug,
            move: em.moveSlug,
          };
          if (idx % 2 === 0 && ha) entities.ability = { kind: 'hidden' };
          else if (idx % 5 === 1 && regAb) entities.ability = { kind: 'named', slug: regAb.abilitySlug };
          if (idx % 3 === 1) entities.nature = nat;
          else if (idx % 9 === 2) {
            entities.natureUp = NATURE_STATS[idx % NATURE_STATS.length];
            entities.natureDown = NATURE_STATS[(idx + 1) % NATURE_STATS.length];
          }
          if (Object.keys(overrides).length === 0 && !entities.ability && !entities.nature && exclude.length === 0) {
            overrides.forbidTrade = true;
          }
          breedingDrafts.push({
            ir: makeIrFromDraft('breeding_plan', entities, overrides, exclude, rowSettings),
            settings: rowSettings,
          });
        } else {
          const overrides: BreederQueryIR['overrides'] = {};
          if (idx % 4 === 0 && em.mirrorHerbTransferable) overrides.allowMirrorHerb = true;
          if (idx % 5 === 0) overrides.forbidTrade = true;
          if (idx % 6 === 0) overrides.allowDitto = false;
          breedingDrafts.push({
            ir: makeIrFromDraft(
              'breeding_plan',
              {
                targetPokemon: em.targetSlug,
                move: em.moveSlug,
                ...(idx % 3 === 0 && ha ? { ability: { kind: 'hidden' } } : {}),
                ...(idx % 4 === 1 ? { nature: nat } : {}),
              },
              overrides
            ),
          });
        }
      }
    }

    // Evolution drafts (including from:-only and to:-only queries)
    for (let i = 0; i < shuffledEvos.length; i++) {
      const ev = shuffledEvos[i]!;
      if (cat === 'direct') {
        evoDrafts.push({
          ir: makeIrFromDraft('evolution_path', { fromPokemon: ev.fromSlug, toPokemon: ev.toSlug }),
        });
        if (i % 4 === 0) {
          evoDrafts.push({ ir: makeIrFromDraft('evolution_path', { fromPokemon: ev.fromSlug }) });
        } else if (i % 4 === 2) {
          evoDrafts.push({ ir: makeIrFromDraft('evolution_path', { toPokemon: ev.toSlug }) });
        }
      } else if (cat === 'multi_constraint') {
        const useToOnly = i % 3 === 1;
        const evoOv: BreederQueryIR['overrides'] = {
          ...(ev.requiresTrade ? {} : { forbidTrade: true }),
          ...(ev.requiresItem ? {} : { forbidEvoItems: true }),
        };
        const evoExcl =
          Object.keys(evoOv).length === 0 && breedableSlugs.length > 0
            ? [
                breedableSlugs.find((b) => b !== ev.fromSlug && b !== ev.toSlug) ??
                  'charizard',
              ]
            : [];
        evoDrafts.push({
          ir: makeIrFromDraft(
            'evolution_path',
            useToOnly ? { toPokemon: ev.toSlug } : { fromPokemon: ev.fromSlug, toPokemon: ev.toSlug },
            evoOv,
            evoExcl
          ),
        });
      } else {
        evoDrafts.push({
          ir: makeIrFromDraft(
            'evolution_path',
            i % 3 === 0 ? { toPokemon: ev.toSlug } : { fromPokemon: ev.fromSlug, toPokemon: ev.toSlug }
          ),
        });
      }
    }
    for (let i = 0; i < shuffledEvo2.length; i++) {
      const ev2 = shuffledEvo2[i]!;
      evoDrafts.push({
        ir: makeIrFromDraft(
          'evolution_path',
          { fromPokemon: ev2.fromSlug, toPokemon: ev2.toSlug },
          cat === 'multi_constraint'
            ? i % 2 === 0
              ? { forbidTrade: true }
              : { forbidEvoItems: true }
            : {}
        ),
      });
    }

    // Bridge drafts
    for (let i = 0; i < shuffledBridges.length; i++) {
      const br = shuffledBridges[i]!;
      if (cat === 'multi_constraint') {
        const modeMod = i % 3;
        bridgeDrafts.push({
          ir: makeIrFromDraft(
            'egg_bridge',
            { groupA: br.groupASlug, groupB: br.groupBSlug },
            {
              forbidTrade: modeMod === 0 || modeMod === 2,
              forbidEvoItems: modeMod === 1 || modeMod === 2,
            }
          ),
        });
      } else {
        bridgeDrafts.push({
          ir: makeIrFromDraft('egg_bridge', { groupA: br.groupASlug, groupB: br.groupBSlug }),
        });
      }
    }

    shuffleInPlace(breedingDrafts, rng);
    shuffleInPlace(evoDrafts, rng);
    shuffleInPlace(bridgeDrafts, rng);

    // Guarantee proportional coverage (>=2 each even in pilot) for all 4 reverse Settings polarities in multi_constraint
    if (cat === 'multi_constraint' && shuffledEggMoves.length > 0) {
      const fastPool = shuffledEggMoves.filter((e) => (pools.countByMove.get(e.moveSlug) ?? 0) <= 25);
      const revSource = fastPool.length > 0 ? fastPool : shuffledEggMoves;
      const reverseSpecs: Array<{
        settings: SessionSettings;
        overrides: BreederQueryIR['overrides'];
      }> = [
        { settings: { ...DEFAULT_SETTINGS, allowDitto: false }, overrides: { allowDitto: true } },
        { settings: { ...DEFAULT_SETTINGS, allowMirrorHerb: true }, overrides: { allowMirrorHerb: false } },
        { settings: { ...DEFAULT_SETTINGS, forbidTrade: true }, overrides: { forbidTrade: false } },
        { settings: { ...DEFAULT_SETTINGS, forbidEvoItems: true }, overrides: { forbidEvoItems: false } },
      ];
      const guaranteedReverseDrafts: Array<{ ir: BreederQueryIR; settings: SessionSettings }> = [];
      for (let rep = 0; rep < 3; rep++) {
        for (let rIdx = 0; rIdx < reverseSpecs.length; rIdx++) {
          const spec = reverseSpecs[rIdx]!;
          const em = revSource[(rep * 7 + rIdx * 3) % revSource.length]!;
          guaranteedReverseDrafts.push({
            ir: makeIrFromDraft(
              'breeding_plan',
              { targetPokemon: em.targetSlug, move: em.moveSlug },
              spec.overrides,
              [],
              spec.settings
            ),
            settings: spec.settings,
          });
        }
      }
      // Spread guaranteed reverse drafts every ~6 positions within the top 72 slots so pilot captures all 4 polarities cleanly
      for (let g = 0; g < guaranteedReverseDrafts.length; g++) {
        const insertAt = Math.min(breedingDrafts.length, g * 5 + 2);
        breedingDrafts.splice(insertAt, 0, guaranteedReverseDrafts[g]!);
      }
    }

    await fillPoolWithTwoPasses(cat, breedingDrafts, styles, oversampleTarget(targets.breeding_plan));
    await fillPoolWithTwoPasses(cat, evoDrafts, styles, oversampleTarget(targets.evolution_path));
    await fillPoolWithTwoPasses(cat, bridgeDrafts, styles, oversampleTarget(targets.egg_bridge));
  }

  // Interleave intents inside each category bucket so cli.ts preserves 64/14/10% ratios
  for (const cat of Object.keys(buckets) as SynthCategory[]) {
    if (cat !== 'out_of_scope_abstain') {
      buckets[cat] = interleaveByIntent(buckets[cat]);
    }
  }

  // 5. Category 5: Query-First abstain seeds
  const abstainRaw = generateAbstainSeeds(oversampleTarget(quota.categoryTaskACounts.out_of_scope_abstain), nextId);
  buckets.out_of_scope_abstain.push(...abstainRaw);

  // Assign Task B inclusion flags per category quota (100% of Cat 4 & Cat 6 + stratified ok)
  for (const cat of Object.keys(buckets) as SynthCategory[]) {
    const list = buckets[cat];
    const desiredTaskB = oversampleTarget(quota.categoryTaskBCounts[cat]);
    if (cat === 'out_of_scope_abstain') {
      for (const s of list) s.includeTaskB = false;
      continue;
    }
    if (cat === 'impossible_empty' || cat === 'multi_hop_hard') {
      for (const s of list) s.includeTaskB = true;
      continue;
    }
    // Stratify Task B across intents and total_solutions === 1 vs > 1
    let marked = 0;
    const singleSol = list.filter((s) => s.solveResponse?.total_solutions === 1);
    const multiSol = list.filter((s) => (s.solveResponse?.total_solutions ?? 0) > 1);
    const half = Math.ceil(desiredTaskB / 2);
    for (const s of singleSol) {
      if (marked >= half) break;
      s.includeTaskB = true;
      marked++;
    }
    for (const s of multiSol) {
      if (marked >= desiredTaskB) break;
      s.includeTaskB = true;
      marked++;
    }
    for (const s of list) {
      if (marked >= desiredTaskB) break;
      if (!s.includeTaskB) {
        s.includeTaskB = true;
        marked++;
      }
    }
  }

  const seeds: ScenarioSeed[] = [];
  for (const cat of Object.keys(buckets) as SynthCategory[]) {
    seeds.push(...buckets[cat]);
  }

  return {
    seeds,
    heldOutGoldenPairs: heldOutPairs.size,
  };
}
