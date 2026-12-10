import { describe, expect, it } from 'vitest';
import type { GraphRunner } from '../contracts/seed.js';
import { DEFAULT_SETTINGS, type BreederQueryIR } from '../contracts/query-ir.js';
import type {
  EvolutionEdgeInfo,
  PokemonSnapshot,
  RankedBreedingPlanSolution,
} from '../contracts/solver-types.js';
import {
  buildBrainTop1Payload,
  computeTop1Signature,
  serializeBrainPayload,
} from './brain-payload.js';
import { rankAndDeduplicate } from './dedup.js';
import {
  buildBreedingMoveSortKey,
  buildEggBridgeSortKey,
  buildEvolutionPathSortKey,
  buildHatchBoosterSortKey,
  computeEdgeFriction,
  findBestEvolutionChain,
} from './ranking.js';
import { solveBreederQuery } from './solver.js';

function makeMon(overrides: Partial<PokemonSnapshot> & { slug: string; speciesId: number; name: string }): PokemonSnapshot {
  return {
    genderRate: 4,
    canBeMale: true,
    canBeFemale: true,
    isGenderless: false,
    isDitto: false,
    isBaby: false,
    canBreed: true,
    hatchCycles: 20,
    baseStageSlug: overrides.slug,
    firstBreedableStageSlug: overrides.slug,
    requiresEverstoneForForm: false,
    isRegional: false,
    region: null,
    ...overrides,
  };
}

function makeMoveCandidate(opts: {
  donor: PokemonSnapshot;
  target: PokemonSnapshot;
  hopCount: 0 | 1 | 2 | 3;
  method?: 'level-up' | 'machine' | 'tutor' | 'light-ball';
  learnLevel?: number | null;
  specialItem?: string | null;
  bridges?: PokemonSnapshot[];
  requiredEvolutions?: EvolutionEdgeInfo[];
  subKind?: 'egg_move' | 'mirror_herb';
  notes?: string[];
}): RankedBreedingPlanSolution {
  const bridges = opts.bridges ?? [];
  const requiredEvolutions = opts.requiredEvolutions ?? [];
  const method = opts.method ?? 'level-up';
  const learnLevel = opts.learnLevel === undefined ? 20 : opts.learnLevel;
  const specialItem = opts.specialItem ?? null;

  return {
    kind: 'breeding_plan',
    subKind: opts.subKind ?? 'egg_move',
    dedupKey: opts.donor.baseStageSlug,
    target: opts.target,
    breedableTarget: opts.target,
    move: { slug: 'dragon-dance', name: 'Dragon Dance' },
    donor: opts.donor,
    donorLearnMethod: method,
    donorLearnLevel: learnLevel,
    donorSpecialItem: specialItem,
    bridges,
    sharedEggGroups: opts.hopCount === 0 ? [] : [{ slug: 'water1', name: 'Water 1' }],
    hopCount: opts.hopCount,
    requiredEvolutions,
    usesDitto: false,
    hatchSteps: opts.target.hatchCycles * 128,
    hatchStepsBoosted: opts.target.hatchCycles * 64,
    sortKey: buildBreedingMoveSortKey({
      hopCount: opts.hopCount,
      donor: opts.donor,
      bridges,
      targetBreedable: opts.target,
      donorLearnMethod: method,
      donorLearnLevel: learnLevel,
      donorSpecialItem: specialItem,
      requiredEvolutions,
      usesDitto: false,
    }),
    notes: opts.notes ?? ['Hatch time: ~5,120 steps.'],
  };
}

describe('CORE.3-R · Ranking, Deduplication & Top-1 Brain Payload', () => {
  const squirtle = makeMon({ slug: 'squirtle', speciesId: 7, name: 'Squirtle', genderRate: 1 });
  const horsea = makeMon({ slug: 'horsea', speciesId: 116, name: 'Horsea' });
  const seadra = makeMon({ slug: 'seadra', speciesId: 117, name: 'Seadra', baseStageSlug: 'horsea' });
  const kingdra = makeMon({ slug: 'kingdra', speciesId: 230, name: 'Kingdra', baseStageSlug: 'horsea' });
  const dratini = makeMon({ slug: 'dratini', speciesId: 147, name: 'Dratini' });
  const gyarados = makeMon({ slug: 'gyarados', speciesId: 130, name: 'Gyarados', baseStageSlug: 'magikarp' });
  const charizard = makeMon({ slug: 'charizard', speciesId: 6, name: 'Charizard', genderRate: 1 });

  it('1. Order Invariance: shuffled candidate rows produce deep-equal ranked solutions', () => {
    const c1 = makeMoveCandidate({ donor: seadra, target: squirtle, hopCount: 1, learnLevel: 30, requiredEvolutions: [{ from: 'horsea', fromName: 'Horsea', to: 'seadra', toName: 'Seadra', trigger: 'level-up', minLevel: 32, item: null, requiresTrade: false, requiresStone: false, requiresItem: false, requiresFriendship: false, timeOfDay: null, genderRequired: null, conditionNote: null }] });
    const c2 = makeMoveCandidate({ donor: horsea, target: squirtle, hopCount: 1, learnLevel: 30 });
    const c3 = makeMoveCandidate({ donor: dratini, target: squirtle, hopCount: 2, bridges: [horsea], learnLevel: 40 });
    const c4 = makeMoveCandidate({ donor: charizard, target: squirtle, hopCount: 1, method: 'machine', learnLevel: null });

    const r1 = rankAndDeduplicate([c1, c2, c3, c4]);
    const r2 = rankAndDeduplicate([c4, c3, c1, c2]);
    expect(r1).toEqual(r2);
    expect(r1[0]?.donor?.slug).toBe('horsea');
  });

  it('2. Strict Top-1 Cap & Nonce Serialization (learnLevel === 0 never renders "at lv 0")', () => {
    const evolvedLearner = makeMoveCandidate({
      donor: gyarados,
      target: squirtle,
      hopCount: 1,
      method: 'level-up',
      learnLevel: 0,
    });
    const ir: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'squirtle', move: 'dragon-dance' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };
    const payload = buildBrainTop1Payload(
      { intent: 'breeding_plan', status: 'ok', total_solutions: 1, solutions: [evolvedLearner] },
      ir
    );
    expect(payload.shown).toBe(1);
    expect(payload.top_solution).not.toBeNull();
    const serialized = serializeBrainPayload(payload, 'a7f3c9');
    expect(serialized).toContain('<SOLVER_RESULT nonce="a7f3c9">');
    expect(serialized).toContain('learns Dragon Dance on evolution');
    expect(serialized).not.toContain('at lv 0');
  });

  it('3. Family Deduplication Integrity: collapses same baseStageSlug, keeps regional lineages separate', () => {
    const vulpix = makeMon({ slug: 'vulpix', speciesId: 37, name: 'Vulpix' });
    const vulpixAlola = makeMon({
      slug: 'vulpix-alola',
      speciesId: 37,
      name: 'Alolan Vulpix',
      isRegional: true,
      region: 'alola',
      requiresEverstoneForForm: true,
    });
    const ranked = rankAndDeduplicate([
      makeMoveCandidate({ donor: kingdra, target: squirtle, hopCount: 1, learnLevel: 35, requiredEvolutions: [{ from: 'seadra', fromName: 'Seadra', to: 'kingdra', toName: 'Kingdra', trigger: 'trade', minLevel: null, item: 'dragon-scale', requiresTrade: true, requiresStone: false, requiresItem: true, requiresFriendship: false, timeOfDay: null, genderRequired: null, conditionNote: null }] }),
      makeMoveCandidate({ donor: horsea, target: squirtle, hopCount: 1, learnLevel: 30 }),
      makeMoveCandidate({ donor: vulpix, target: squirtle, hopCount: 2 }),
      makeMoveCandidate({ donor: vulpixAlola, target: squirtle, hopCount: 2 }),
    ]);

    const keys = ranked.map((r) => r.dedupKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('horsea');
    expect(keys).toContain('vulpix');
    expect(keys).toContain('vulpix-alola');
  });

  it('4. Lexicographic Priority Ordering: hops, method, evo friction, gender ratio, learnLevel === 0', () => {
    const hop0 = makeMoveCandidate({ donor: squirtle, target: squirtle, hopCount: 0, subKind: 'mirror_herb' });
    const hop1Lvl0 = makeMoveCandidate({ donor: makeMon({ slug: 'a-lvl0', speciesId: 10, name: 'ALvl0' }), target: squirtle, hopCount: 1, method: 'level-up', learnLevel: 0 });
    const hop1Lvl25 = makeMoveCandidate({ donor: makeMon({ slug: 'b-lvl25', speciesId: 11, name: 'BLvl25' }), target: squirtle, hopCount: 1, method: 'level-up', learnLevel: 25 });
    const hop1Skewed = makeMoveCandidate({ donor: makeMon({ slug: 'c-skewed', speciesId: 12, name: 'CSkewed', genderRate: 7 }), target: squirtle, hopCount: 1, method: 'level-up', learnLevel: 1 });
    const hop1Tm = makeMoveCandidate({ donor: makeMon({ slug: 'd-tm', speciesId: 13, name: 'DTm' }), target: squirtle, hopCount: 1, method: 'machine', learnLevel: null });
    const hop1Special = makeMoveCandidate({ donor: makeMon({ slug: 'e-item', speciesId: 14, name: 'EItem' }), target: squirtle, hopCount: 1, method: 'light-ball', learnLevel: null, specialItem: 'light-ball' });
    const hop2 = makeMoveCandidate({ donor: dratini, target: squirtle, hopCount: 2 });
    const hop3 = makeMoveCandidate({ donor: makeMon({ slug: 'f-hop3', speciesId: 15, name: 'FHop3' }), target: squirtle, hopCount: 3 });

    const ranked = rankAndDeduplicate([hop3, hop1Special, hop1Tm, hop1Skewed, hop2, hop1Lvl25, hop1Lvl0, hop0]);
    expect(ranked.map((r) => r.donor?.slug)).toEqual([
      'squirtle',
      'a-lvl0',
      'b-lvl25',
      'c-skewed',
      'd-tm',
      'e-item',
      'dratini',
      'f-hop3',
    ]);
  });

  it('5. No-Relaxation Empty Contract & §4 Edge Cases (Ditto, Manaphy, HA-less, Regular 80/20)', async () => {
    const ditto = makeMon({ slug: 'ditto', speciesId: 132, name: 'Ditto', isDitto: true, isGenderless: true, canBeMale: false, canBeFemale: false, genderRate: -1 });
    const manaphy = makeMon({ slug: 'manaphy', speciesId: 490, name: 'Manaphy', isGenderless: true, canBeMale: false, canBeFemale: false, genderRate: -1, isMythical: true } as Partial<PokemonSnapshot> & { slug: string; speciesId: number; name: string });
    const gengar = makeMon({ slug: 'gengar', speciesId: 94, name: 'Gengar', baseStageSlug: 'gastly' });
    const scorbunny = makeMon({ slug: 'scorbunny', speciesId: 813, name: 'Scorbunny', genderRate: 1 });

    const fakeRunner: GraphRunner = {
      async query<T>(cypher: string, params?: Record<string, unknown>): Promise<T[]> {
        if (cypher.includes('target_context') || cypher.includes('OPTIONAL MATCH (base:Pokemon')) {
          const t = params?.target as string;
          const map: Record<string, PokemonSnapshot> = {
            ditto,
            manaphy,
            gengar,
            scorbunny,
          };
          const mon = map[t];
          if (!mon) return [];
          return [{ target: mon, basePokemon: mon, breedablePokemon: mon, eggGroupSlug: 'ground', eggGroupName: 'Field' }] as T[];
        }
        if (cypher.includes('HAS_ABILITY')) {
          if (params?.target === 'gengar') {
            return [{ slug: 'cursed-body', name: 'Cursed Body', slot: 1, isHidden: false }] as T[];
          }
          if (params?.target === 'scorbunny') {
            return [
              { slug: 'blaze', name: 'Blaze', slot: 1, isHidden: false },
              { slug: 'flash-fire', name: 'Flash Fire', slot: 2, isHidden: false },
            ] as T[];
          }
        }
        return [];
      },
    };

    const dittoRes = await solveBreederQuery(
      { schemaVersion: 'ir-v1', intent: 'breeding_plan', entities: { targetPokemon: 'ditto' }, constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] }, overrides: {} },
      fakeRunner
    );
    expect(dittoRes.status).toBe('empty');
    expect(dittoRes.brainPayload.shown).toBe(0);
    expect(dittoRes.emptyReason).toContain('Ditto');

    const manaphyRes = await solveBreederQuery(
      { schemaVersion: 'ir-v1', intent: 'breeding_plan', entities: { targetPokemon: 'manaphy' }, constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] }, overrides: {} },
      fakeRunner
    );
    expect(manaphyRes.status).toBe('empty');
    expect(manaphyRes.emptyReason).toContain('Manaphy');

    const haLessRes = await solveBreederQuery(
      { schemaVersion: 'ir-v1', intent: 'breeding_plan', entities: { targetPokemon: 'gengar', ability: { kind: 'hidden' } }, constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] }, overrides: {} },
      fakeRunner
    );
    expect(haLessRes.status).toBe('empty');
    expect(haLessRes.emptyReason).toContain('has no Hidden Ability');

    const reg80Res = await solveBreederQuery(
      { schemaVersion: 'ir-v1', intent: 'breeding_plan', entities: { targetPokemon: 'scorbunny', ability: { kind: 'named', slug: 'blaze' } }, constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] }, overrides: {} },
      fakeRunner
    );
    expect(reg80Res.status).toBe('ok');
    expect(reg80Res.brainPayload.notes.some((n) => n.includes('~80%'))).toBe(true);
    expect(computeTop1Signature(reg80Res)).toBe('bn:scorbunny:none:none:blaze');
  });

  it('6. EdgeFriction levels (1..4), evolution_path, egg_bridge, hatch_booster & evolved-target breeding', async () => {
    const levelEdge: EvolutionEdgeInfo = {
      from: 'a', fromName: 'A', to: 'b', toName: 'B',
      trigger: 'level-up', minLevel: 16, item: null,
      requiresTrade: false, requiresStone: false, requiresItem: false,
      requiresFriendship: false, timeOfDay: null, genderRequired: null, conditionNote: null,
    };
    const condEdge: EvolutionEdgeInfo = { ...levelEdge, minLevel: null, requiresFriendship: true };
    const itemEdge: EvolutionEdgeInfo = { ...levelEdge, trigger: 'use-item', minLevel: null, item: 'ice-stone', requiresStone: true, requiresItem: true };
    const tradeEdge: EvolutionEdgeInfo = { ...levelEdge, trigger: 'trade', minLevel: null, item: 'metal-coat', requiresTrade: true, requiresItem: true };

    expect(computeEdgeFriction(levelEdge)).toBe(1);
    expect(computeEdgeFriction(condEdge)).toBe(2);
    expect(computeEdgeFriction(itemEdge)).toBe(3);
    expect(computeEdgeFriction(tradeEdge)).toBe(4);

    // evolution_path comparator: fewer steps < lower friction
    const evoShort = buildEvolutionPathSortKey([squirtle, charizard], [itemEdge]);
    const evoTrade = buildEvolutionPathSortKey([squirtle, charizard], [tradeEdge]);
    expect(rankAndDeduplicate([
      { kind: 'evolution_path', dedupKey: 'trade', path: [squirtle, charizard], edges: [tradeEdge], sortKey: evoTrade, notes: [] },
      { kind: 'evolution_path', dedupKey: 'item', path: [squirtle, charizard], edges: [itemEdge], sortKey: evoShort, notes: [] },
    ]).map((s) => s.dedupKey)).toEqual(['item', 'trade']);

    // egg_bridge comparator: bidirectional beats one-way
    const monoMale = makeMon({ slug: 'tyrogue-like', speciesId: 236, name: 'MonoMale', genderRate: 0, canBeFemale: false });
    expect(rankAndDeduplicate([
      { kind: 'egg_bridge', dedupKey: 'mono', groupA: { slug: 'monster', name: 'Monster' }, groupB: { slug: 'water1', name: 'Water 1' }, bridge: monoMale, bidirectional: false, requiredEvolutions: [], hatchSteps: 2560, sortKey: buildEggBridgeSortKey(monoMale, []), notes: [] },
      { kind: 'egg_bridge', dedupKey: 'bi', groupA: { slug: 'monster', name: 'Monster' }, groupB: { slug: 'water1', name: 'Water 1' }, bridge: horsea, bidirectional: true, requiredEvolutions: [], hatchSteps: 2560, sortKey: buildEggBridgeSortKey(horsea, []), notes: [] },
    ]).map((s) => s.dedupKey)).toEqual(['bi', 'mono']);

    // hatch_booster comparator: standard ability (isHidden=false) beats HA (isHidden=true)
    expect(rankAndDeduplicate([
      { kind: 'breeding_plan', subKind: 'hatch_booster', dedupKey: 'ha', target: horsea, bridges: [], sharedEggGroups: [], hopCount: 0, requiredEvolutions: [], hatchBoosterAbility: { slug: 'flame-body', name: 'Flame Body', isHidden: true }, usesDitto: false, hatchSteps: 2560, hatchStepsBoosted: 1280, sortKey: buildHatchBoosterSortKey(horsea, true, []), notes: [] },
      { kind: 'breeding_plan', subKind: 'hatch_booster', dedupKey: 'std', target: dratini, bridges: [], sharedEggGroups: [], hopCount: 0, requiredEvolutions: [], hatchBoosterAbility: { slug: 'flame-body', name: 'Flame Body', isHidden: false }, usesDitto: false, hatchSteps: 2560, hatchStepsBoosted: 1280, sortKey: buildHatchBoosterSortKey(dratini, false, []), notes: [] },
    ]).map((s) => s.dedupKey)).toEqual(['std', 'ha']);

    // Evolved target (Charizard with baseStageSlug=charmander) succeeds in direct_plan & classic breeding
    const evolvedCharizard = makeMon({
      slug: 'charizard', speciesId: 6, name: 'Charizard', genderRate: 1,
      baseStageSlug: 'charmander', firstBreedableStageSlug: 'charmander',
    });
    const charmander = makeMon({ slug: 'charmander', speciesId: 4, name: 'Charmander', genderRate: 1 });
    const evolvedRunner: GraphRunner = {
      async query<T>(cypher: string): Promise<T[]> {
        if (cypher.includes('AS eggGroupSlug')) {
          return [{ target: evolvedCharizard, basePokemon: charmander, breedablePokemon: charmander, eggGroupSlug: 'monster', eggGroupName: 'Monster' }] as T[];
        }
        if (cypher.includes('AS baseIsEggMove')) {
          return [{ moveSlug: 'dragon-dance', moveName: 'Dragon Dance', baseIsEggMove: true, baseCanBeDirectDonor: false, baseBestDirectMethod: null, baseLearnLevel: null, baseMirrorHerbTransferable: true, baseSpecialItem: null }] as T[];
        }
        if (cypher.includes('AS eg1Slug') && !cypher.includes('AS bridge1')) {
          return [{ donor: horsea, bestDirectMethod: 'level-up', learnLevel: 30, specialItem: null, eg1Slug: 'monster', eg1Name: 'Monster' }] as T[];
        }
        if (cypher.includes('RETURN {') && cypher.includes('AS edge')) {
          return [{ edge: { ...levelEdge, from: 'charmander', fromName: 'Charmander', to: 'charizard', toName: 'Charizard' } }] as T[];
        }
        return [];
      },
    };

    const evolvedDirect = await solveBreederQuery(
      { schemaVersion: 'ir-v1', intent: 'breeding_plan', entities: { targetPokemon: 'charizard' }, constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] }, overrides: {} },
      evolvedRunner
    );
    expect(evolvedDirect.status).toBe('ok');

    const evolvedClassic = await solveBreederQuery(
      { schemaVersion: 'ir-v1', intent: 'breeding_plan', entities: { targetPokemon: 'charizard', move: 'dragon-dance' }, constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] }, overrides: {} },
      evolvedRunner
    );
    expect(evolvedClassic.status).toBe('ok');
    expect(evolvedClassic.brainPayload.shown).toBe(1);
  });

  it('7. 100%-male & genderless native-line breeding enforces allow_ditto & resolves parent HA', async () => {
    const tyrogue = makeMon({
      slug: 'tyrogue',
      speciesId: 236,
      name: 'Tyrogue',
      genderRate: 0,
      canBeFemale: false,
      isBaby: true,
      canBreed: false,
      baseStageSlug: 'tyrogue',
      firstBreedableStageSlug: 'hitmonlee',
    });
    const hitmonlee = makeMon({
      slug: 'hitmonlee',
      speciesId: 106,
      name: 'Hitmonlee',
      genderRate: 0,
      canBeFemale: false,
      canBreed: true,
      baseStageSlug: 'tyrogue',
      firstBreedableStageSlug: 'hitmonlee',
    });
    const hitmonchan = makeMon({
      slug: 'hitmonchan',
      speciesId: 107,
      name: 'Hitmonchan',
      genderRate: 0,
      canBeFemale: false,
      canBreed: true,
      baseStageSlug: 'tyrogue',
      firstBreedableStageSlug: 'hitmonlee',
    });
    const tyrogueToChanEdge: EvolutionEdgeInfo = {
      from: 'tyrogue',
      fromName: 'Tyrogue',
      to: 'hitmonchan',
      toName: 'Hitmonchan',
      trigger: 'level-up',
      minLevel: 20,
      item: null,
      requiresTrade: false,
      requiresStone: false,
      requiresItem: false,
      requiresFriendship: false,
      timeOfDay: null,
      genderRequired: null,
      conditionNote: 'Atk < Def',
    };

    const tyrogueRunner: GraphRunner = {
      async query<T>(cypher: string): Promise<T[]> {
        if (cypher.includes('AS eggGroupSlug')) {
          return [{ target: tyrogue, basePokemon: tyrogue, breedablePokemon: hitmonlee, eggGroupSlug: 'humanshape', eggGroupName: 'Human-Like' }] as T[];
        }
        if (cypher.includes('WHERE p.baseStageSlug = t.baseStageSlug') && cypher.includes('AS pokemonSlug')) {
          return [
            { pokemonSlug: 'tyrogue', slug: 'vital-spirit', name: 'Vital Spirit', slot: 3, isHidden: true },
            { pokemonSlug: 'hitmonlee', slug: 'unburden', name: 'Unburden', slot: 3, isHidden: true },
            { pokemonSlug: 'hitmonchan', slug: 'inner-focus', name: 'Inner Focus', slot: 3, isHidden: true },
          ] as T[];
        }
        if (cypher.includes('HAS_ABILITY') && !cypher.includes('AS pokemonSlug')) {
          return [{ slug: 'vital-spirit', name: 'Vital Spirit', slot: 3, isHidden: true }] as T[];
        }
        if (cypher.includes('AS baseIsEggMove')) {
          return [{ moveSlug: 'vacuum-wave', moveName: 'Vacuum Wave', baseIsEggMove: false, baseCanBeDirectDonor: true, baseBestDirectMethod: 'level-up', baseLearnLevel: 8, baseMirrorHerbTransferable: false, baseSpecialItem: null }] as T[];
        }
        if (cypher.includes('AS bestDirectMethod') && cypher.includes('AS donor')) {
          return [{ donor: hitmonchan, bestDirectMethod: 'level-up', learnLevel: 8, specialItem: null }] as T[];
        }
        if (cypher.includes('RETURN {') && cypher.includes('AS edge')) {
          return [{ edge: tyrogueToChanEdge }] as T[];
        }
        return [];
      },
    };

    // ditto: forbid MUST return empty with explicit male-only Ditto reason
    const forbidRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'tyrogue', move: 'vacuum-wave', ability: { kind: 'hidden' } },
        constraints: { ...DEFAULT_SETTINGS, allowDitto: false, excludedFamilies: [] },
        overrides: { allowDitto: false },
      },
      tyrogueRunner
    );
    expect(forbidRes.status).toBe('empty');
    expect(forbidRes.emptyReason).toMatch(/male-only/i);
    expect(forbidRes.emptyReason).toMatch(/Ditto/);

    // ditto: allow MUST include + Ditto step, never write "Mother Hitmonchan", and resolve Inner Focus -> Vital Spirit
    const allowRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'tyrogue', move: 'vacuum-wave', ability: { kind: 'hidden' } },
        constraints: { ...DEFAULT_SETTINGS, allowDitto: true, excludedFamilies: [] },
        overrides: { allowDitto: true },
      },
      tyrogueRunner
    );
    expect(allowRes.status).toBe('ok');
    const xml = serializeBrainPayload(allowRes.brainPayload, 'abc123');
    expect(xml).toContain('+ Ditto');
    expect(xml).not.toContain('Mother Hitmonchan');
    expect(xml).toContain('Inner Focus');
    expect(xml).toContain('Vital Spirit');
  });

  it('8. Never emits raw PokéAPI slugs in BrainTop1Payload (<SOLVER_RESULT>)', async () => {
    const emptyEggBridgeRunner: GraphRunner = {
      async query<T>(): Promise<T[]> {
        return [];
      },
    };
    const emptyEbRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'egg_bridge',
        entities: { groupA: 'no-eggs', groupB: 'indeterminate' },
        constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
        overrides: {},
      },
      emptyEggBridgeRunner
    );
    const ebXml = serializeBrainPayload(emptyEbRes.brainPayload, 'eb0001');
    expect(ebXml).not.toContain('no-eggs');
    expect(ebXml).not.toContain('indeterminate');
    expect(ebXml).toContain('Undiscovered');
    expect(ebXml).toContain('Amorphous');

    const dusclops = makeMon({ slug: 'dusclops', speciesId: 356, name: 'Dusclops' });
    const dusknoir = makeMon({ slug: 'dusknoir', speciesId: 477, name: 'Dusknoir' });
    const reaperEdge: EvolutionEdgeInfo = {
      from: 'dusclops',
      fromName: 'Dusclops',
      to: 'dusknoir',
      toName: 'Dusknoir',
      trigger: 'trade',
      minLevel: null,
      item: 'reaper-cloth',
      requiresTrade: true,
      requiresStone: false,
      requiresItem: true,
      requiresFriendship: false,
      timeOfDay: null,
      genderRequired: null,
      conditionNote: null,
    };
    const evoRunner: GraphRunner = {
      async query<T>(cypher: string): Promise<T[]> {
        if (cypher.includes('evo_1_step') || cypher.includes('pathNodes')) {
          return [{ pathNodes: [dusclops, dusknoir], pathEdges: [reaperEdge] }] as T[];
        }
        return [];
      },
    };
    const evoRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'evolution_path',
        entities: { targetPokemon: 'dusknoir', fromPokemon: 'dusclops', toPokemon: 'dusknoir' },
        constraints: { ...DEFAULT_SETTINGS, excludedFamilies: ['dragapult'] },
        overrides: {},
      },
      evoRunner
    );
    const evoXml = serializeBrainPayload(evoRes.brainPayload, 'ev0001');
    expect(evoXml).not.toContain('reaper-cloth');
    expect(evoXml).toContain('Reaper Cloth');
    expect(evoXml).not.toContain('exclude=dragapult');
    expect(evoXml).toContain('exclude=Dragapult');
  });

  it('9. Resolves breedable parent HA on classic & Mirror Herb routes when baby HA differs', async () => {
    const happiny = makeMon({
      slug: 'happiny',
      speciesId: 440,
      name: 'Happiny',
      genderRate: 8,
      canBeMale: false,
      canBeFemale: true,
      isBaby: true,
      canBreed: false,
      baseStageSlug: 'happiny',
      firstBreedableStageSlug: 'chansey',
    });
    const chansey = makeMon({
      slug: 'chansey',
      speciesId: 113,
      name: 'Chansey',
      genderRate: 8,
      canBeMale: false,
      canBeFemale: true,
      canBreed: true,
      baseStageSlug: 'happiny',
      firstBreedableStageSlug: 'chansey',
    });
    const clefairy = makeMon({
      slug: 'clefairy',
      speciesId: 35,
      name: 'Clefairy',
      genderRate: 6,
      canBeMale: true,
      canBeFemale: true,
      canBreed: true,
      baseStageSlug: 'clefairy',
      firstBreedableStageSlug: 'clefairy',
    });
    const ovalStoneEdge: EvolutionEdgeInfo = {
      from: 'happiny',
      fromName: 'Happiny',
      to: 'chansey',
      toName: 'Chansey',
      trigger: 'level-up',
      minLevel: null,
      item: 'oval-stone',
      requiresTrade: false,
      requiresStone: false,
      requiresItem: true,
      requiresFriendship: false,
      timeOfDay: 'day',
      genderRequired: null,
      conditionNote: null,
    };

    const happinyRunner: GraphRunner = {
      async query<T>(cypher: string): Promise<T[]> {
        if (cypher.includes('AS eggGroupSlug')) {
          return [{ target: happiny, basePokemon: happiny, breedablePokemon: chansey, eggGroupSlug: 'fairy', eggGroupName: 'Fairy' }] as T[];
        }
        if (cypher.includes('WHERE p.baseStageSlug = t.baseStageSlug') && cypher.includes('AS pokemonSlug')) {
          return [
            { pokemonSlug: 'happiny', slug: 'friend-guard', name: 'Friend Guard', slot: 3, isHidden: true },
            { pokemonSlug: 'chansey', slug: 'healer', name: 'Healer', slot: 3, isHidden: true },
          ] as T[];
        }
        if (cypher.includes('HAS_ABILITY') && !cypher.includes('AS pokemonSlug')) {
          return [{ slug: 'friend-guard', name: 'Friend Guard', slot: 3, isHidden: true }] as T[];
        }
        if (cypher.includes('AS baseIsEggMove')) {
          return [{ moveSlug: 'aromatherapy', moveName: 'Aromatherapy', baseIsEggMove: true, baseCanBeDirectDonor: false, baseBestDirectMethod: null, baseLearnLevel: null, baseMirrorHerbTransferable: true, baseSpecialItem: null }] as T[];
        }
        if (cypher.includes('AS donor') && cypher.includes('bestDirectMethod') && !cypher.includes('eg1Slug')) {
          return [{ donor: clefairy, bestDirectMethod: 'level-up', learnLevel: 24, specialItem: null }] as T[];
        }
        if (cypher.includes('AS eg1Slug') && !cypher.includes('AS bridge1')) {
          return [{ donor: clefairy, bestDirectMethod: 'level-up', learnLevel: 24, specialItem: null, eg1Slug: 'fairy', eg1Name: 'Fairy' }] as T[];
        }
        if (cypher.includes('RETURN {') && cypher.includes('AS edge')) {
          return [{ edge: ovalStoneEdge }] as T[];
        }
        return [];
      },
    };

    const classicRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'happiny', move: 'aromatherapy', ability: { kind: 'hidden' } },
        constraints: { ...DEFAULT_SETTINGS, allowMirrorHerb: false, excludedFamilies: [] },
        overrides: {},
      },
      happinyRunner
    );
    expect(classicRes.status).toBe('ok');
    const classicXml = serializeBrainPayload(classicRes.brainPayload, 'ha0001');
    expect(classicXml).toContain('Female Chansey (Hidden Ability: Healer)');
    expect(classicXml).toContain('Healer (producing Friend Guard on Happiny)');

    const mhRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'happiny', move: 'aromatherapy', ability: { kind: 'hidden' } },
        constraints: { ...DEFAULT_SETTINGS, allowMirrorHerb: true, excludedFamilies: [] },
        overrides: { allowMirrorHerb: true },
      },
      happinyRunner
    );
    expect(mhRes.status).toBe('ok');
    const mhXml = serializeBrainPayload(mhRes.brainPayload, 'mh0001');
    expect(mhXml).toContain('Healer (producing Friend Guard on Happiny)');
  });

  it('10. Serializes Baby partner firstBreedableStageSlug and special evolution conditionNote cleanly', () => {
    const azurill = makeMon({
      slug: 'azurill',
      speciesId: 298,
      name: 'Azurill',
      isBaby: true,
      canBreed: false,
      baseStageSlug: 'azurill',
      firstBreedableStageSlug: 'marill',
    });
    const marill = makeMon({
      slug: 'marill',
      speciesId: 183,
      name: 'Marill',
      isBaby: false,
      canBreed: true,
      baseStageSlug: 'azurill',
      firstBreedableStageSlug: 'marill',
    });
    const milotic = makeMon({
      slug: 'milotic',
      speciesId: 350,
      name: 'Milotic',
      baseStageSlug: 'feebas',
      firstBreedableStageSlug: 'feebas',
    });
    const azurillSol: RankedBreedingPlanSolution = {
      kind: 'breeding_plan',
      subKind: 'partner_compat',
      dedupKey: 'partner:azurill:milotic',
      target: azurill,
      breedableTarget: marill,
      partner: milotic,
      breedablePartner: milotic,
      bridges: [],
      sharedEggGroups: [{ slug: 'water1', name: 'Water 1' }],
      hopCount: 1,
      requiredEvolutions: [
        {
          from: 'azurill',
          fromName: 'Azurill',
          to: 'marill',
          toName: 'Marill',
          trigger: 'level-up',
          minLevel: null,
          item: null,
          requiresTrade: false,
          requiresStone: false,
          requiresItem: false,
          requiresFriendship: true,
          timeOfDay: null,
          genderRequired: null,
          conditionNote: null,
        },
      ],
      usesDitto: false,
      hatchSteps: 2560,
      hatchStepsBoosted: 1280,
      sortKey: [0, 0, 0, 0, 0, 1, 350],
      notes: ['Baby Pokémon rule: Azurill cannot breed directly — evolve Azurill to Marill first before pairing with Milotic.'],
    };

    const babyIr: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'azurill', partnerPokemon: 'milotic' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };
    const babyPayload = buildBrainTop1Payload(
      {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 1,
        solutions: [azurillSol],
      },
      babyIr
    );
    const babyXml = serializeBrainPayload(babyPayload, 'ba9001');
    expect(babyXml).toContain('STEP 1 (Evolve): Azurill -> Marill (high friendship)');
    expect(babyXml).toContain('PAIR: Marill (evolved from Azurill) + Milotic [Shared Egg Group: Water 1] -> Offspring: Azurill (when Marill is female)');
    expect(babyXml).toContain('Baby Pokémon rule:');

    const evoIr: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'evolution_path',
      entities: { toPokemon: 'tsareena' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };
    const steenee = makeMon({ slug: 'steenee', speciesId: 762, name: 'Steenee', baseStageSlug: 'bounsweet' });
    const tsareena = makeMon({ slug: 'tsareena', speciesId: 763, name: 'Tsareena', baseStageSlug: 'bounsweet' });
    const evoPayload = buildBrainTop1Payload(
      {
        intent: 'evolution_path',
        status: 'ok',
        total_solutions: 1,
        solutions: [
          {
            kind: 'evolution_path',
            dedupKey: 'ep:steenee>tsareena',
            path: [steenee, tsareena],
            edges: [
              {
                from: 'steenee',
                fromName: 'Steenee',
                to: 'tsareena',
                toName: 'Tsareena',
                trigger: 'level-up',
                minLevel: null,
                item: null,
                requiresTrade: false,
                requiresStone: false,
                requiresItem: false,
                requiresFriendship: false,
                timeOfDay: null,
                genderRequired: null,
                conditionNote: 'knowing Stomp',
              },
            ],
            sortKey: [0, 0, 0, 0, 1, 763],
            notes: ['Evolution condition: Steenee -> Tsareena (knowing Stomp).'],
          },
        ],
      },
      evoIr
    );
    const evoXml = serializeBrainPayload(evoPayload, 'ev7631');
    expect(evoXml).toContain('STEP 1 (Evolve): Steenee -> Tsareena (knowing Stomp)');
    expect(evoXml).toContain('Evolution condition: Steenee -> Tsareena (knowing Stomp).');
  });
});

describe('CORE.3-R · determinism & payload fidelity hardening (C03a: B02-M01/M11, B01-F6, B02 P2)', () => {
  function makeEvoEdge(from: string, to: string): EvolutionEdgeInfo {
    return {
      from,
      fromName: from,
      to,
      toName: to,
      trigger: 'level-up',
      minLevel: 10,
      item: null,
      requiresTrade: false,
      requiresStone: false,
      requiresItem: false,
      requiresFriendship: false,
      timeOfDay: null,
      genderRequired: null,
      conditionNote: null,
    };
  }

  it('M01 · findBestEvolutionChain breaks equal-(maxFriction,steps) ties deterministically regardless of row order', () => {
    // Two equal-friction 2-edge routes: a -> b1 -> z and a -> b2 -> z.
    const edges = [
      makeEvoEdge('a', 'b2'),
      makeEvoEdge('a', 'b1'),
      makeEvoEdge('b1', 'z'),
      makeEvoEdge('b2', 'z'),
    ];

    const forward = findBestEvolutionChain('a', 'z', edges, {
      forbidTrade: false,
      forbidEvoItems: false,
    });
    const reversed = findBestEvolutionChain(
      'a',
      'z',
      [...edges].reverse(),
      { forbidTrade: false, forbidEvoItems: false }
    );

    expect(forward).not.toBeNull();
    const forwardChain = forward!.map((e) => `${e.from}>${e.to}`);
    // Deterministic slug-chain tie-break: 'a>b1' < 'a>b2'.
    expect(forwardChain).toEqual(['a>b1', 'b1>z']);
    expect(reversed!.map((e) => `${e.from}>${e.to}`)).toEqual(forwardChain);
  });

  it('B01-F6 · branching lines resolve each sibling parent HA (Tyrogue -> Hitmons)', async () => {
    const tyrogue = makeMon({
      slug: 'tyrogue', speciesId: 236, name: 'Tyrogue', genderRate: 0, canBeFemale: false,
      isBaby: true, canBreed: false, baseStageSlug: 'tyrogue', firstBreedableStageSlug: 'hitmonchan',
    });
    const hitmonchan = makeMon({
      slug: 'hitmonchan', speciesId: 107, name: 'Hitmonchan', genderRate: 0, canBeFemale: false,
      canBreed: true, baseStageSlug: 'tyrogue', firstBreedableStageSlug: 'hitmonchan',
    });

    const runner: GraphRunner = {
      async query<T>(cypher: string): Promise<T[]> {
        if (cypher.includes('AS eggGroupSlug')) {
          return [{ target: hitmonchan, basePokemon: tyrogue, breedablePokemon: hitmonchan, eggGroupSlug: 'humanshape', eggGroupName: 'Human-Like' }] as T[];
        }
        if (cypher.includes('WHERE p.baseStageSlug = t.baseStageSlug') && cypher.includes('AS pokemonSlug')) {
          // Branching family rows in shuffled order: sibling HAs must not bleed
          // into hitmonchan's parent resolution.
          return [
            { pokemonSlug: 'hitmontop', slug: 'technician', name: 'Technician', slot: 3, isHidden: true },
            { pokemonSlug: 'hitmonlee', slug: 'unburden', name: 'Unburden', slot: 3, isHidden: true },
            { pokemonSlug: 'tyrogue', slug: 'vital-spirit', name: 'Vital Spirit', slot: 3, isHidden: true },
            { pokemonSlug: 'hitmonchan', slug: 'inner-focus', name: 'Inner Focus', slot: 3, isHidden: true },
          ] as T[];
        }
        if (cypher.includes('HAS_ABILITY') && !cypher.includes('AS pokemonSlug')) {
          return [{ slug: 'inner-focus', name: 'Inner Focus', slot: 3, isHidden: true }] as T[];
        }
        return [];
      },
    };

    const res = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'hitmonchan', ability: { kind: 'hidden' } },
        constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
        overrides: {},
      },
      runner
    );
    expect(res.status).toBe('ok');
    const xml = serializeBrainPayload(res.brainPayload, 'b1f600');
    expect(xml).toContain('Inner Focus');
    expect(xml).not.toContain('Unburden');
    expect(xml).not.toContain('Technician');
  });

  it('B01-F6 · same-species sibling forms resolve their own parent HA (Maushold)', async () => {
    const familyOfThree = makeMon({
      slug: 'maushold-family-of-three', speciesId: 925, name: 'Maushold (Family of Three)',
      baseStageSlug: 'tandemaus', firstBreedableStageSlug: 'maushold-family-of-three',
    });
    const familyOfFour = makeMon({
      slug: 'maushold-family-of-four', speciesId: 925, name: 'Maushold',
      baseStageSlug: 'tandemaus', firstBreedableStageSlug: 'maushold-family-of-four',
    });

    const runner: GraphRunner = {
      async query<T>(cypher: string): Promise<T[]> {
        if (cypher.includes('AS eggGroupSlug')) {
          return [{ target: familyOfThree, basePokemon: familyOfFour, breedablePokemon: familyOfThree, eggGroupSlug: 'field', eggGroupName: 'Field' }] as T[];
        }
        if (cypher.includes('WHERE p.baseStageSlug = t.baseStageSlug') && cypher.includes('AS pokemonSlug')) {
          // Sibling-first ordering: family-of-four rows must not be picked for
          // the family-of-three parent.
          return [
            { pokemonSlug: 'tandemaus', slug: 'cheek-pouch', name: 'Cheek Pouch', slot: 3, isHidden: true },
            { pokemonSlug: 'maushold-family-of-four', slug: 'defiant', name: 'Defiant', slot: 3, isHidden: true },
            { pokemonSlug: 'maushold-family-of-three', slug: 'technician', name: 'Technician', slot: 3, isHidden: true },
          ] as T[];
        }
        if (cypher.includes('HAS_ABILITY') && !cypher.includes('AS pokemonSlug')) {
          return [{ slug: 'technician', name: 'Technician', slot: 3, isHidden: true }] as T[];
        }
        return [];
      },
    };

    const res = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'maushold-family-of-three', ability: { kind: 'hidden' } },
        constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
        overrides: {},
      },
      runner
    );
    expect(res.status).toBe('ok');
    const xml = serializeBrainPayload(res.brainPayload, 'b1f602');
    expect(xml).toContain('Technician');
    expect(xml).not.toContain('Defiant');
  });

  it('M11 · Brain payload egg species is the base stage, not the evolved target', () => {
    const charizard = makeMon({
      slug: 'charizard', speciesId: 6, name: 'Charizard', genderRate: 1,
      baseStageSlug: 'charmander', firstBreedableStageSlug: 'charmander',
    });
    const charmander = makeMon({ slug: 'charmander', speciesId: 4, name: 'Charmander', genderRate: 1 });
    const ir: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'charizard' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };

    const directSol: RankedBreedingPlanSolution = {
      kind: 'breeding_plan',
      subKind: 'direct_plan',
      dedupKey: 'charizard',
      target: charizard,
      breedableTarget: charmander,
      bridges: [],
      sharedEggGroups: [],
      hopCount: 0,
      requiredEvolutions: [],
      usesDitto: false,
      hatchSteps: 2560,
      hatchStepsBoosted: 1280,
      sortKey: [0, 6, 'charizard'],
      notes: [],
    };
    const payload = buildBrainTop1Payload(
      { intent: 'breeding_plan', status: 'ok', total_solutions: 1, solutions: [directSol] },
      ir
    );
    const xml = serializeBrainPayload(payload, 'egg001');
    expect(xml).toContain('-> Egg: Charmander');
    expect(xml).not.toContain('-> Egg: Charizard');

    // Ditto-native variant with an evolved target (Raichu eggs hatch Pichu).
    const raichu = makeMon({
      slug: 'raichu', speciesId: 26, name: 'Raichu', genderRate: 4,
      baseStageSlug: 'pichu', firstBreedableStageSlug: 'raichu',
    });
    const pikachu = makeMon({
      slug: 'pikachu', speciesId: 25, name: 'Pikachu', genderRate: 4,
      baseStageSlug: 'pichu', firstBreedableStageSlug: 'pikachu',
    });
    const donorMoveSol: RankedBreedingPlanSolution = {
      kind: 'breeding_plan',
      subKind: 'egg_move',
      dedupKey: 'pichu',
      target: raichu,
      breedableTarget: pikachu,
      move: { slug: 'dragon-dance', name: 'Dragon Dance' },
      donor: pikachu,
      donorLearnMethod: 'level-up',
      donorLearnLevel: 20,
      donorSpecialItem: null,
      bridges: [],
      sharedEggGroups: [],
      hopCount: 0,
      requiredEvolutions: [],
      usesDitto: true,
      hatchSteps: 2560,
      hatchStepsBoosted: 1280,
      sortKey: [0, 0, 0, 0, 0, 0, 20, 25, 'pikachu'],
      notes: [],
    };
    const payload2 = buildBrainTop1Payload(
      { intent: 'breeding_plan', status: 'ok', total_solutions: 1, solutions: [donorMoveSol] },
      ir
    );
    const xml2 = serializeBrainPayload(payload2, 'egg002');
    expect(xml2).toContain('-> Egg: Pichu (Dragon Dance)');
    expect(xml2).not.toContain('-> Egg: Raichu');
  });

  it('M11 · final-breed step for a 1-hop chain prints the egg species (base stage)', () => {
    const raichu = makeMon({
      slug: 'raichu', speciesId: 26, name: 'Raichu', genderRate: 4,
      baseStageSlug: 'pichu', firstBreedableStageSlug: 'raichu',
    });
    const donor = makeMon({ slug: 'horsea', speciesId: 116, name: 'Horsea' });
    const sol: RankedBreedingPlanSolution = {
      kind: 'breeding_plan',
      subKind: 'egg_move',
      dedupKey: 'horsea',
      target: raichu,
      breedableTarget: raichu,
      move: { slug: 'dragon-dance', name: 'Dragon Dance' },
      donor,
      donorLearnMethod: 'level-up',
      donorLearnLevel: 30,
      donorSpecialItem: null,
      bridges: [],
      sharedEggGroups: [{ slug: 'water1', name: 'Water 1' }],
      hopCount: 1,
      requiredEvolutions: [],
      usesDitto: false,
      hatchSteps: 2560,
      hatchStepsBoosted: 1280,
      sortKey: [1, 0, 0, 0, 0, 0, 30, 116, 'horsea'],
      notes: [],
    };
    const ir: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'raichu', move: 'dragon-dance' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };
    const payload = buildBrainTop1Payload(
      { intent: 'breeding_plan', status: 'ok', total_solutions: 1, solutions: [sol] },
      ir
    );
    const xml = serializeBrainPayload(payload, 'egg003');
    expect(xml).toContain('-> Egg: Pichu (Dragon Dance)');
    expect(xml).not.toContain('-> Egg: Raichu');
  });

  it('L04 · shown is 1 only with a non-null top_solution (ok-but-empty input)', () => {
    const ir: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'squirtle' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };
    const payload = buildBrainTop1Payload(
      { intent: 'breeding_plan', status: 'ok', total_solutions: 0, solutions: [] },
      ir
    );
    expect(payload.shown).toBe(0);
    expect(payload.top_solution).toBeNull();
  });

  it('L06 · Light Ball route reports actual breed-target Ditto need, not allowDitto', async () => {
    const pichu = makeMon({
      slug: 'pichu', speciesId: 172, name: 'Pichu', genderRate: 4,
      isBaby: true, canBreed: false, baseStageSlug: 'pichu', firstBreedableStageSlug: 'pikachu',
    });
    const pikachu = makeMon({
      slug: 'pikachu', speciesId: 25, name: 'Pikachu', genderRate: 4,
      baseStageSlug: 'pichu', firstBreedableStageSlug: 'pikachu',
    });
    const pichuPikachuEdge = makeEvoEdge('pichu', 'pikachu');

    const runner: GraphRunner = {
      async query<T>(cypher: string): Promise<T[]> {
        if (cypher.includes('AS eggGroupSlug')) {
          return [{ target: pichu, basePokemon: pichu, breedablePokemon: pikachu, eggGroupSlug: 'field', eggGroupName: 'Field' }] as T[];
        }
        if (cypher.includes('AS baseIsEggMove')) {
          return [{ moveSlug: 'volt-tackle', moveName: 'Volt Tackle', baseIsEggMove: false, baseCanBeDirectDonor: false, baseBestDirectMethod: null, baseLearnLevel: null, baseMirrorHerbTransferable: false, baseSpecialItem: 'light-ball' }] as T[];
        }
        if (cypher.includes('RETURN {') && cypher.includes('AS edge')) {
          return [{ edge: pichuPikachuEdge }] as T[];
        }
        return [];
      },
    };

    // 50/50 Pikachu line needs no Ditto even when Ditto is allowed.
    const allowRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'pichu', move: 'volt-tackle' },
        constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
        overrides: {},
      },
      runner
    );
    expect(allowRes.status).toBe('ok');
    const top = allowRes.solutions[0];
    expect(top).toBeDefined();
    if (top?.kind === 'breeding_plan') {
      expect(top.donorSpecialItem).toBe('light-ball');
      expect(top.usesDitto).toBe(false);
    }
    expect(allowRes.brainPayload.notes.some((n) => n.includes('Ditto pairing'))).toBe(false);

    // Forbidden Ditto on a 50/50 line: the Light Ball route stays available.
    const forbidRes = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: 'pichu', move: 'volt-tackle' },
        constraints: { ...DEFAULT_SETTINGS, allowDitto: false, excludedFamilies: [] },
        overrides: { allowDitto: false },
      },
      runner
    );
    expect(forbidRes.status).toBe('ok');
  });

  it('Nature lookup ranking is deterministic under shuffled row order (B02 P2)', async () => {
    const natures = [
      { slug: 'hasty', name: 'Hasty', increasedStat: 'speed', decreasedStat: 'defense', isNeutral: false },
      { slug: 'jolly', name: 'Jolly', increasedStat: 'speed', decreasedStat: 'sp_atk', isNeutral: false },
      { slug: 'naive', name: 'Naive', increasedStat: 'speed', decreasedStat: 'sp_def', isNeutral: false },
      { slug: 'serious', name: 'Serious', increasedStat: 'speed', decreasedStat: 'speed', isNeutral: true },
    ];

    let flip = false;
    const runner: GraphRunner = {
      async query<T>(): Promise<T[]> {
        flip = !flip;
        return (flip ? [...natures].reverse() : natures) as unknown as T[];
      },
    };

    const ir: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { natureUp: 'speed' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };

    const res1 = await solveBreederQuery(ir, runner);
    const res2 = await solveBreederQuery(ir, runner);
    expect(res1.status).toBe('ok');
    expect(res1.solutions).toEqual(res2.solutions);
    expect(res1.solutions.map((s) => (s as RankedBreedingPlanSolution).natureResult?.slug)).toEqual([
      'hasty',
      'jolly',
      'naive',
      'serious',
    ]);
  });
});
