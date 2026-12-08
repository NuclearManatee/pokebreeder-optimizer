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
});
