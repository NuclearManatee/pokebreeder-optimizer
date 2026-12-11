import { join } from 'node:path';
import {
  DEFAULT_SETTINGS,
  generateHexNonce,
  parseDsl,
  serializeBrainPayload,
  solveBreederQuery,
} from '@pokebreeder/core';
import { createRelateGraphRunner } from '@pokebreeder/relate-node';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../contracts-loader.ts';
import {
  computeSplitGroupKey,
  extractEntityPairKey,
  QueryDeduplicator,
} from './dedup.ts';
import {
  getQuotaTarget,
  isDslEntitiesGbnfSafe,
  loadGraphPools,
  sampleScenarioSeeds,
} from './program-first.ts';
import { generateAbstainSeeds } from './query-first-abstain.ts';

describe('D1 · Program-First & Query-First Samplers + Deduplication', () => {
  it('enforces exact Task A / Task B quotas across mini, pilot, and full modes', () => {
    const mini = getQuotaTarget('mini');
    expect(mini.taskATotal).toBe(40);
    expect(mini.taskBTotal).toBe(16);
    expect(mini.categoryTaskBCounts.out_of_scope_abstain).toBe(0);

    const pilot = getQuotaTarget('pilot');
    expect(pilot.taskATotal).toBe(400);
    expect(pilot.taskBTotal).toBe(160);
    expect(pilot.categoryTaskBCounts.out_of_scope_abstain).toBe(0);

    const full = getQuotaTarget('full');
    expect(full.taskATotal).toBe(8000);
    expect(full.taskBTotal).toBe(3200);
    expect(full.categoryTaskBCounts.out_of_scope_abstain).toBe(0);
  });

  it('computes symmetric split_group_key for partner: queries and abstain keys', () => {
    const irA = parseDsl('intent: breeding_plan\ntarget: Squirtle\npartner: Horsea');
    const irB = parseDsl('intent: breeding_plan\ntarget: Horsea\npartner: Squirtle');
    expect(computeSplitGroupKey(irA, 'scn_1')).toBe(computeSplitGroupKey(irB, 'scn_2'));
    expect(extractEntityPairKey(irA)).toBe(extractEntityPairKey(irB));

    const irAbs = parseDsl('intent: abstain\nreason: battle_stats');
    expect(computeSplitGroupKey(irAbs, 'scn_00042')).toBe('abstain::battle_stats::scn_00042');
  });

  it('rejects exact duplicates, near-duplicates, and golden-eval overlapping queries', () => {
    const dedup = new QueryDeduplicator({
      goldenEval: [
        {
          id: 'gold_001',
          category: 'direct',
          expected_intent: 'breeding_plan',
          user_query: 'How do I breed Dragon Dance onto Squirtle without trade evolutions?',
          gold_dsl: 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\ntrade: forbid',
          gold_ir: { intent: 'breeding_plan', entities: {} },
        },
      ],
    });

    expect(
      dedup.checkAndAdd('multi_constraint', 'How do I breed Dragon Dance onto Squirtle without trade evolutions?')
    ).toEqual({ ok: false, reason: 'golden_eval_exact_overlap' });

    expect(
      dedup.checkAndAdd('multi_constraint', 'How do I breed Dragon Dance onto Squirtle without trade evo?')
    ).toEqual({ ok: false, reason: 'golden_eval_near_overlap' });

    expect(
      dedup.checkAndAdd('direct', 'What is the fastest way to get Volt Tackle on Pichu?')
    ).toEqual({ ok: true });

    expect(
      dedup.checkAndAdd('direct', 'What is the fastest way to get Volt Tackle on Pichu?')
    ).toEqual({ ok: false, reason: 'exact_duplicate' });

    // Fix #6 regression: stricter <= 0.55 trigram threshold on out_of_scope_abstain
    expect(
      dedup.checkAndAdd(
        'out_of_scope_abstain',
        'What EV spread (252 Atk / 252 Spe) works best for Dragonite in OU singles?'
      )
    ).toEqual({ ok: true });
    expect(
      dedup.checkAndAdd(
        'out_of_scope_abstain',
        'What EV spread (252 Atk / 252 Spe) works best for Garchomp in OU singles?'
      )
    ).toEqual({ ok: false, reason: 'near_duplicate' });
  });

  it('generates balanced 50/50 near-boundary and hard out-of-scope abstain seeds with Task B excluded', () => {
    const seeds = generateAbstainSeeds(20, 1);
    expect(seeds).toHaveLength(20);
    const near = seeds.filter((s) => s.isNearBoundaryAbstain).length;
    expect(near).toBe(10);
    expect(seeds.every((s) => s.intent === 'abstain' && !s.includeTaskB)).toBe(true);
  });

  it('samples all 7 categories and 4 closed intents cleanly with fresh 6-hex nonces and fills full-mode (8,000 * 1.55) pools', async () => {
    const squirtle = {
      slug: 'squirtle',
      speciesId: 7,
      name: 'Squirtle',
      genderRate: 1,
      canBeMale: true,
      canBeFemale: true,
      isGenderless: false,
      isDitto: false,
      isBaby: false,
      canBreed: true,
      hatchCycles: 20,
      baseStageSlug: 'squirtle',
      firstBreedableStageSlug: 'squirtle',
      requiresEverstoneForForm: false,
      isRegional: false,
      region: null,
    };
    const horsea = { ...squirtle, slug: 'horsea', speciesId: 116, name: 'Horsea', baseStageSlug: 'horsea', firstBreedableStageSlug: 'horsea', genderRate: 4 };
    const bulbasaur = { ...squirtle, slug: 'bulbasaur', speciesId: 1, name: 'Bulbasaur', baseStageSlug: 'bulbasaur', firstBreedableStageSlug: 'bulbasaur' };
    const wartortle = { ...squirtle, slug: 'wartortle', speciesId: 8, name: 'Wartortle', baseStageSlug: 'squirtle', firstBreedableStageSlug: 'squirtle' };
    const scyther = { ...squirtle, slug: 'scyther', speciesId: 123, name: 'Scyther', baseStageSlug: 'scyther', firstBreedableStageSlug: 'scyther', genderRate: 4 };
    const scizor = { ...scyther, slug: 'scizor', speciesId: 212, name: 'Scizor' };
    const mockRunner = {
      async query<T>(cypher: string, params?: Record<string, unknown>): Promise<T[]> {
        if (cypher.includes('RETURN p.slug AS slug')) {
          return [
            { slug: 'squirtle', baseStageSlug: 'squirtle', canBreed: true, isBaby: false, isDitto: false, isGenderless: false, requiresEverstoneForForm: false, genderRate: 1 },
            { slug: 'horsea', baseStageSlug: 'horsea', canBreed: true, isBaby: false, isDitto: false, isGenderless: false, requiresEverstoneForForm: false, genderRate: 4 },
            { slug: 'bulbasaur', baseStageSlug: 'bulbasaur', canBreed: true, isBaby: false, isDitto: false, isGenderless: false, requiresEverstoneForForm: false, genderRate: 1 },
            { slug: 'pichu', baseStageSlug: 'pichu', canBreed: false, isBaby: true, isDitto: false, isGenderless: false, requiresEverstoneForForm: false, genderRate: 4 },
            { slug: 'gengar', baseStageSlug: 'gengar', canBreed: true, isBaby: false, isDitto: false, isGenderless: false, requiresEverstoneForForm: false, genderRate: 4 },
            { slug: 'beldum', baseStageSlug: 'beldum', canBreed: true, isBaby: false, isDitto: false, isGenderless: true, requiresEverstoneForForm: false, genderRate: -1 },
          ] as T[];
        }
        if (cypher.includes('WHERE r.isEggMove = true')) {
          return [
            { targetSlug: 'squirtle', baseStageSlug: 'squirtle', isBaby: false, requiresEverstoneForForm: false, genderRate: 1, moveSlug: 'aqua-jet', mirrorHerbTransferable: true, specialItem: null },
            { targetSlug: 'pichu', baseStageSlug: 'pichu', isBaby: true, requiresEverstoneForForm: false, genderRate: 4, moveSlug: 'fake-out', mirrorHerbTransferable: true, specialItem: null },
          ] as T[];
        }
        if (cypher.includes('count(r) AS learnerCount')) {
          return [{ moveSlug: 'aqua-jet', learnerCount: 10 }, { moveSlug: 'fake-out', learnerCount: 15 }] as T[];
        }
        if (cypher.includes('r.isHidden AS isHidden')) {
          return [{ pokemonSlug: 'squirtle', abilitySlug: 'rain-dish', isHidden: true }] as T[];
        }
        if (cypher.includes('-[r:EVOLVES_TO]->')) {
          return [
            { fromSlug: 'squirtle', toSlug: 'wartortle', requiresTrade: false, requiresItem: false },
            { fromSlug: 'scyther', toSlug: 'scizor', requiresTrade: true, requiresItem: true },
          ] as T[];
        }
        if (cypher.includes('-[:EVOLVES_TO]->(:Pokemon)-[:EVOLVES_TO]->')) {
          return [{ fromSlug: 'squirtle', toSlug: 'blastoise' }] as T[];
        }
        if (cypher.includes('g1.slug < g2.slug')) {
          return [{ groupASlug: 'monster', groupBSlug: 'water1' }] as T[];
        }
        if (cypher.includes('isHatchBooster: true') && cypher.includes('ha.isHidden')) {
          return [{ pokemon: squirtle, abilitySlug: 'flame-body', abilityName: 'Flame Body', isHidden: false }] as T[];
        }
        if (cypher.includes('n:Nature')) {
          return [{ slug: 'adamant', name: 'Adamant', increasedStat: 'attack', decreasedStat: 'sp_atk', isNeutral: false }] as T[];
        }
        if (cypher.includes('ga.slug AS groupASlug')) {
          if (params?.groupA === 'no-eggs' || params?.groupA === 'ditto') return [] as T[];
          return [{ pokemon: squirtle, groupASlug: 'monster', groupAName: 'Monster', groupBSlug: 'water1', groupBName: 'Water 1' }] as T[];
        }
        if (cypher.includes('MATCH (n0:Pokemon)-[e1:EVOLVES_TO]->(n1:Pokemon)')) {
          const isTradeEdge = params?.fromPokemon === 'scyther' || params?.toPokemon === 'scizor';
          if (isTradeEdge) {
            if (cypher.includes('e1.requiresTrade = false') || cypher.includes('e1.requiresItem = false')) {
              return [] as T[];
            }
            return [{ pathNodes: [scyther, scizor], pathEdges: [{ from: 'scyther', fromName: 'Scyther', to: 'scizor', toName: 'Scizor', trigger: 'trade', minLevel: null, item: 'metal-coat', requiresTrade: true, requiresStone: false, requiresItem: true, requiresFriendship: false, timeOfDay: null, genderRequired: null, conditionNote: null }] }] as T[];
          }
          return [{ pathNodes: [squirtle, wartortle], pathEdges: [{ from: 'squirtle', fromName: 'Squirtle', to: 'wartortle', toName: 'Wartortle', trigger: 'level-up', minLevel: 16, item: null, requiresTrade: false, requiresStone: false, requiresItem: false, requiresFriendship: false, timeOfDay: null, genderRequired: null, conditionNote: null }] }] as T[];
        }
        if (cypher.includes('sharedGroupSlug')) {
          const t = String(params?.target ?? 'squirtle');
          const p = String(params?.partner ?? 'bulbasaur');
          if (t === 'ditto' || p === 'ditto') return [] as T[];
          if (t === 'squirtle' && p === 'horsea') {
            return [{ target: squirtle, partner: horsea, targetBreedable: squirtle, partnerBreedable: horsea, sharedGroupSlug: 'water1', sharedGroupName: 'Water 1' }] as T[];
          }
          return [{ target: squirtle, partner: bulbasaur, targetBreedable: squirtle, partnerBreedable: bulbasaur, sharedGroupSlug: null, sharedGroupName: null }] as T[];
        }
        if (cypher.includes('eggGroupSlug')) {
          const slug = String(params?.target ?? 'squirtle');
          const mon = slug === 'beldum' ? { ...squirtle, slug: 'beldum', name: 'Beldum', isGenderless: true, genderRate: -1, baseStageSlug: 'beldum', firstBreedableStageSlug: 'beldum' } : squirtle;
          return [{ target: mon, basePokemon: mon, breedablePokemon: mon, eggGroupSlug: 'water1', eggGroupName: 'Water 1' }] as T[];
        }
        if (cypher.includes('ha.isHidden AS isHidden')) {
          if (params?.target === 'gengar') return [] as T[];
          return [{ slug: 'rain-dish', name: 'Rain Dish', slot: 3, isHidden: true }] as T[];
        }
        if (cypher.includes('baseIsEggMove')) {
          return [{ moveSlug: 'aqua-jet', moveName: 'Aqua Jet', baseIsEggMove: true, baseCanBeDirectDonor: false, baseBestDirectMethod: null, baseLearnLevel: null, baseMirrorHerbTransferable: true, baseSpecialItem: null, targetIsEggMove: true, targetCanBeDirectDonor: false, targetBestDirectMethod: null, targetLearnLevel: null, targetMirrorHerbTransferable: true, targetSpecialItem: null }] as T[];
        }
        if (cypher.includes('eg1.slug AS eg1Slug') && !cypher.includes('eg2.slug')) {
          return [{ donor: horsea, bestDirectMethod: 'level-up', learnLevel: 20, specialItem: null, eg1Slug: 'water1', eg1Name: 'Water 1' }] as T[];
        }
        return [] as T[];
      },
    };

    const miniRes = await sampleScenarioSeeds({
      mode: 'mini',
      runner: mockRunner,
      oversampleFactor: 1.75,
      seed: 42,
    });
    expect(new Set(miniRes.seeds.map((s) => s.category)).size).toBe(7);
    expect(new Set(miniRes.seeds.map((s) => s.intent))).toEqual(
      new Set(['breeding_plan', 'evolution_path', 'egg_bridge', 'abstain'])
    );
    for (const s of miniRes.seeds) {
      expect(isDslEntitiesGbnfSafe(s.goldDsl)).toBe(true);
      expect(parseDsl(s.goldDsl, DEFAULT_SETTINGS).intent).toBe(s.intent);
      if (s.category === 'impossible_empty') expect(s.solveResponse?.status).toBe('empty');
      if (s.category === 'multi_hop_hard') expect(s.solveResponse?.status).toBe('ok');
      if (s.intent === 'abstain') expect(s.includeTaskB).toBe(false);
    }

    const n1 = generateHexNonce();
    expect(n1).toMatch(/^[a-f0-9]{6}$/);
    const sampleTaskB = miniRes.seeds.find((s) => s.includeTaskB && s.solveResponse);
    expect(serializeBrainPayload(sampleTaskB!.solveResponse!.brainPayload, n1)).toContain(
      `<SOLVER_RESULT nonce="${n1}">`
    );

    const fullRes = await sampleScenarioSeeds({
      mode: 'full',
      runner: mockRunner,
      oversampleFactor: 1.55,
      seed: 99,
    });
    expect(fullRes.seeds.length).toBeGreaterThanOrEqual(12400);
    const byIntent = {
      breeding_plan: fullRes.seeds.filter((s) => s.intent === 'breeding_plan').length,
      evolution_path: fullRes.seeds.filter((s) => s.intent === 'evolution_path').length,
      egg_bridge: fullRes.seeds.filter((s) => s.intent === 'egg_bridge').length,
      abstain: fullRes.seeds.filter((s) => s.intent === 'abstain').length,
    };
    expect(byIntent.breeding_plan / fullRes.seeds.length).toBeCloseTo(0.64, 1);
    expect(byIntent.evolution_path / fullRes.seeds.length).toBeCloseTo(0.14, 1);
    expect(byIntent.egg_bridge / fullRes.seeds.length).toBeCloseTo(0.1, 1);
    expect(byIntent.abstain / fullRes.seeds.length).toBeCloseTo(0.12, 1);

    // P0 #3 & P0 #5 on mockRunner pools
    const emptyBridges = fullRes.seeds.filter(
      (s) => s.category === 'impossible_empty' && s.intent === 'egg_bridge'
    );
    expect(emptyBridges.length).toBeGreaterThan(0);
    for (const eb of emptyBridges) {
      expect(eb.goldIr.entities.groupA).not.toBe('ditto');
      expect(eb.goldIr.entities.groupB).not.toBe('ditto');
    }
    expect(
      fullRes.seeds.some(
        (s) => s.intent === 'evolution_path' && !s.goldIr.entities.fromPokemon && Boolean(s.goldIr.entities.toPokemon)
      )
    ).toBe(true);
    expect(fullRes.seeds.some((s) => Boolean(s.goldIr.entities.hatchBooster))).toBe(true);
    expect(fullRes.seeds.some((s) => s.goldIr.constraints.excludedFamilies.length > 0)).toBe(true);
    expect(
      fullRes.seeds.some(
        (s) =>
          s.goldDsl.includes('ditto: allow') ||
          s.goldDsl.includes('mirror_herb: forbid') ||
          s.goldDsl.includes('trade: allow') ||
          s.goldDsl.includes('evo_items: allow')
      )
    ).toBe(true);

    // P0 #4 & P1 #7 on mockRunner pools: 0 self-contradictory exclude === from/to, >=1 constraint in multi_constraint
    const selfExclEvos = fullRes.seeds.filter(
      (s) =>
        s.intent === 'evolution_path' &&
        (s.goldIr.constraints.excludedFamilies.includes(s.goldIr.entities.fromPokemon ?? '') ||
          s.goldIr.constraints.excludedFamilies.includes(s.goldIr.entities.toPokemon ?? ''))
    );
    expect(selfExclEvos.length).toBe(0);

    const mcSeeds = fullRes.seeds.filter((s) => s.category === 'multi_constraint');
    for (const s of mcSeeds) {
      const hasMod =
        Boolean(s.goldIr.entities.ability) ||
        Boolean(s.goldIr.entities.nature) ||
        Boolean(s.goldIr.entities.natureUp) ||
        Boolean(s.goldIr.entities.natureDown) ||
        s.goldIr.constraints.excludedFamilies.length > 0 ||
        Object.keys(s.goldIr.overrides).length > 0;
      expect(hasMod, `multi_constraint seed missing constraint/modifier: ${s.goldDsl}`).toBe(true);
    }
  }, 60_000);

  it('loads real data/pokedex.rl pools cleanly and verifies genuine 2-hop/3-hop & to:-only paths', async () => {
    const rootDir = resolveRepoRoot();
    const runner = createRelateGraphRunner(join(rootDir, 'data', 'pokedex.rl'));
    const pools = await loadGraphPools(runner);
    const threeHops = pools.multiHopEggMoves.filter((m) => m.hopCount === 3);
    const twoHops = pools.multiHopEggMoves.filter((m) => m.hopCount === 2);
    expect(threeHops.length).toBeGreaterThan(0);
    expect(twoHops.length).toBeGreaterThan(10);

    // Verify fastest 3-hop & 2-hop pairs actually solve at >=2 hops against data/pokedex.rl
    const fastest3 = [...threeHops].sort((a, b) => a.learnerCount - b.learnerCount)[0]!;
    const solve3 = await solveBreederQuery(
      {
        schemaVersion: 'ir-v1',
        intent: 'breeding_plan',
        entities: { targetPokemon: fastest3.targetSlug, move: fastest3.moveSlug },
        constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
        overrides: {},
      },
      runner
    );
    expect(solve3.status).toBe('ok');
    expect(solve3.solutions[0]?.kind === 'breeding_plan' && solve3.solutions[0].hopCount).toBeGreaterThanOrEqual(2);

    // Verify to:-only evolution_path solves cleanly
    const toOnly = await solveBreederQuery(
      parseDsl('intent: evolution_path\nto: Kingambit', DEFAULT_SETTINGS),
      runner
    );
    expect(toOnly.status).toBe('ok');
  }, 20_000);
});
