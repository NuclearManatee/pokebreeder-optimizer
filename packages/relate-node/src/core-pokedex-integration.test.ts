import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  DEFAULT_SETTINGS,
  computeTop1Signature,
  parseDsl,
  serializeBrainPayload,
  solveBreederQuery,
  type GraphRunner,
} from '@pokebreeder/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRelateGraphRunner } from './index.js';

function resolvePokedexPath(): string {
  let cur = process.cwd();
  for (let i = 0; i < 4; i++) {
    const candidate = join(cur, 'data', 'pokedex.rl');
    if (existsSync(candidate)) return candidate;
    cur = resolve(cur, '..');
  }
  throw new Error(`Could not locate data/pokedex.rl from ${process.cwd()}`);
}

describe('B02 QG3 · Real data/pokedex.rl Integration & Edge-Case Gate', () => {
  let runner: GraphRunner;

  beforeAll(() => {
    runner = createRelateGraphRunner(resolvePokedexPath());
  });

  // B02-B01 fix: classic_3_hop streams every candidate row so the solver ranks
  // 100% of valid solutions; the row set is already minimal (DISTINCT on the
  // exact consumed tuple), and PROFILE shows the engine join itself is fast
  // (~0.5s for the 12,308-row Squirtle + Aqua Jet case). Wall clock is dominated
  // by the @relate client's eager per-cell decode (~700k JS values per heavy
  // solve) plus the TS ranking pass: single heavy solves measure ~5-8s on a dev
  // machine and tests 1/3/7/9 accumulate several of them, so those four carry an
  // explicit 60s timeout instead of the 5s default. Assertions are unchanged.
  it('1. 1-hop classic Egg Move (Squirtle + Aqua Jet) with family dedup & K=1 Brain payload', async () => {
    const ir = parseDsl('intent: breeding_plan\ntarget: Squirtle\nmove: Aqua Jet\ntrade: forbid');
    const res = await solveBreederQuery(ir, runner);

    expect(res.status).toBe('ok');
    expect(res.total_solutions).toBe(res.solutions.length);
    expect(res.total_solutions).toBeGreaterThan(0);
    expect(res.brainPayload.shown).toBe(1);
    expect(res.solutions[0]?.kind).toBe('breeding_plan');
    if (res.solutions[0]?.kind === 'breeding_plan') {
      expect(res.solutions[0].hopCount).toBe(1);
    }
    const xml = serializeBrainPayload(res.brainPayload);
    expect(xml).toMatch(/^<SOLVER_RESULT nonce="[a-f0-9]{6}">/);
    expect(computeTop1Signature(res)).toMatch(/^bp:squirtle:aqua-jet:/);
  }, 60_000);

  it('2. 2-3 hop classic chains (Charmander + Belly Drum, Turtwig + Tickle) preserve donor -> bridge2 -> bridge1 -> target order', async () => {
    const charmRes = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Charmander\nmove: Belly Drum'),
      runner
    );
    expect(charmRes.status).toBe('ok');
    expect(charmRes.total_solutions).toBeGreaterThan(0);

    const turtwigRes = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Turtwig\nmove: Tickle'),
      runner
    );
    expect(turtwigRes.status).toBe('ok');
    expect(turtwigRes.brainPayload.shown).toBe(1);
    const hop3 = turtwigRes.solutions.find((s) => s.kind === 'breeding_plan' && s.hopCount === 3);
    expect(hop3).toBeDefined();
    if (hop3?.kind === 'breeding_plan') {
      expect(hop3.bridges.length).toBe(2);
      expect(hop3.sharedEggGroups.length).toBe(3);
      // Verify step ordering in BrainTop1Payload: STEP 1 Donor -> STEP 2 Bridge (bridges[0]) -> STEP 3 Bridge (bridges[1]) -> STEP 4 Final Breed (target)
      const steps = turtwigRes.brainPayload.top_solution?.steps ?? [];
      expect(steps.length).toBe(4);
      expect(steps[0]).toContain(hop3.donor!.name);
      expect(steps[1]).toContain(hop3.bridges[0]!.name);
      expect(steps[2]).toContain(hop3.bridges[1]!.name);
      expect(steps[3]).toContain('Turtwig');
    }
  });

  it('3. Baby Pokemon Egg Move & breedable unlock (Pichu Fake Out, Riolu Bullet Punch)', async () => {
    const pichuIr = parseDsl('intent: breeding_plan\ntarget: Pichu\nmove: Fake Out');
    const pichuRes = await solveBreederQuery(pichuIr, runner);
    expect(pichuRes.status).toBe('ok');
    expect(pichuRes.brainPayload.shown).toBe(1);
    if (pichuRes.solutions[0]?.kind === 'breeding_plan') {
      expect(pichuRes.solutions[0].breedableTarget?.slug).toBe('pikachu');
    }

    const rioluIr = parseDsl('intent: breeding_plan\ntarget: Riolu\nmove: Bullet Punch');
    const rioluRes = await solveBreederQuery(rioluIr, runner);
    expect(rioluRes.status).toBe('ok');
    if (rioluRes.solutions[0]?.kind === 'breeding_plan') {
      expect(rioluRes.solutions[0].breedableTarget?.slug).toBe('lucario');
    }
  }, 60_000);

  it('4. Pichu Volt Tackle Light Ball exception vs Mirror Herb & forbid_evo_items empty []', async () => {
    const allowedIr = parseDsl(
      'intent: breeding_plan\ntarget: Pichu\nmove: Volt Tackle\nmirror_herb: allow'
    );
    const allowedRes = await solveBreederQuery(allowedIr, runner);
    expect(allowedRes.status).toBe('ok');
    if (allowedRes.solutions[0]?.kind === 'breeding_plan') {
      // Mirror Herb must NOT be used for Volt Tackle
      expect(allowedRes.solutions[0].subKind).toBe('egg_move');
      expect(allowedRes.solutions[0].donorSpecialItem).toBe('light-ball');
    }

    const blockedIr = parseDsl(
      'intent: breeding_plan\ntarget: Pichu\nmove: Volt Tackle\nmirror_herb: allow\nevo_items: forbid'
    );
    const blockedRes = await solveBreederQuery(blockedIr, runner);
    expect(blockedRes.status).toBe('empty');
    expect(blockedRes.total_solutions).toBe(0);
    expect(blockedRes.brainPayload.shown).toBe(0);
    expect(blockedRes.emptyReason).toContain('Light Ball');
  });

  it('5. Regional Everstone rule (Alolan Vulpix requires Everstone; Paldean Wooper does not)', async () => {
    const vulpixRes = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Alolan Vulpix\nmove: Moonblast'),
      runner
    );
    expect(vulpixRes.status).toBe('ok');
    expect(vulpixRes.brainPayload.notes.some((n) => n.toLowerCase().includes('everstone'))).toBe(true);

    const wooperRes = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Paldean Wooper\nmove: Recover'),
      runner
    );
    expect(wooperRes.status).toBe('ok');
    expect(
      wooperRes.brainPayload.notes.some((n) => n.includes('Regional Everstone rule'))
    ).toBe(false);
  });

  it('6. Ditto mechanics (Tandemaus + Ditto ok; target Ditto & Ditto + Ditto empty)', async () => {
    const tandemausRes = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Tandemaus\npartner: Ditto'),
      runner
    );
    expect(tandemausRes.status).toBe('ok');

    const targetDittoRes = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Ditto'),
      runner
    );
    expect(targetDittoRes.status).toBe('empty');
    expect(targetDittoRes.emptyReason).toContain('Ditto + Ditto');
  });

  it('7. Mirror Herb 0-hop shortcut (including evolved stage Raichu Fake Out)', async () => {
    const squirtleMh = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Squirtle\nmove: Aqua Jet\nmirror_herb: allow'),
      runner
    );
    expect(squirtleMh.status).toBe('ok');
    if (squirtleMh.solutions[0]?.kind === 'breeding_plan') {
      expect(squirtleMh.solutions[0].hopCount).toBe(0);
      expect(squirtleMh.solutions[0].subKind).toBe('mirror_herb');
    }

    const raichuMh = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Raichu\nmove: Fake Out\nmirror_herb: allow'),
      runner
    );
    expect(raichuMh.status).toBe('ok');
    if (raichuMh.solutions[0]?.kind === 'breeding_plan') {
      expect(raichuMh.solutions[0].hopCount).toBe(0);
    }
  }, 60_000);

  it('8. Hidden Ability & HA-less species + Hatch Boosters + Evolution + Egg Bridge', async () => {
    const scorbunnyHa = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Scorbunny\nability: hidden'),
      runner
    );
    expect(scorbunnyHa.status).toBe('ok');
    expect(scorbunnyHa.brainPayload.notes.some((n) => n.includes('60%'))).toBe(true);

    const gengarHa = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Gengar\nability: hidden'),
      runner
    );
    expect(gengarHa.status).toBe('empty');
    expect(gengarHa.emptyReason).toContain('no Hidden Ability');

    const boosters = await solveBreederQuery(
      parseDsl('intent: breeding_plan\nhatch_booster: true', DEFAULT_SETTINGS),
      runner
    );
    expect(boosters.status).toBe('ok');
    expect(boosters.total_solutions).toBeGreaterThan(3);

    const scytherEvo = await solveBreederQuery(
      parseDsl('intent: evolution_path\nfrom: Scyther\ntrade: forbid'),
      runner
    );
    expect(scytherEvo.status).toBe('ok');
    expect(scytherEvo.solutions.length).toBe(1);
    expect(computeTop1Signature(scytherEvo)).toBe('ep:scyther>kleavor');

    const bridgeRes = await solveBreederQuery(
      parseDsl('intent: egg_bridge\ngroup_a: Monster\ngroup_b: Water 1'),
      runner
    );
    expect(bridgeRes.status).toBe('ok');
    expect(bridgeRes.total_solutions).toBeGreaterThan(1);
    const dedupKeys = bridgeRes.solutions.map((s) => s.dedupKey);
    expect(new Set(dedupKeys).size).toBe(dedupKeys.length);
  });

  it('9. Evolved-stage classic & direct breeding, exclude: family pruning, Ditto+Ditto, and Baby partner constraints', async () => {
    // Evolved targets work in both direct_plan and classic breeding
    const blastoiseDirect = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Blastoise\nnature: Modest'),
      runner
    );
    expect(blastoiseDirect.status).toBe('ok');

    const raichuClassic = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Raichu\nmove: Fake Out'),
      runner
    );
    expect(raichuClassic.status).toBe('ok');

    // Mirror Herb on evolved stage prints target name (Raichu), not Pikachu
    const raichuMh = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Raichu\nmove: Fake Out\nmirror_herb: allow'),
      runner
    );
    expect(raichuMh.status).toBe('ok');
    expect(raichuMh.brainPayload.top_solution?.steps[1]).toContain('Raichu');

    // exclude: prunes entire evolutionary family of top donor
    const baseSquirtle = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Squirtle\nmove: Aqua Jet'),
      runner
    );
    expect(baseSquirtle.status).toBe('ok');
    const topDonorBase =
      baseSquirtle.solutions[0]?.kind === 'breeding_plan'
        ? baseSquirtle.solutions[0].donor?.baseStageSlug
        : undefined;
    expect(topDonorBase).toBeDefined();

    const excludedSquirtle = await solveBreederQuery(
      {
        ...parseDsl('intent: breeding_plan\ntarget: Squirtle\nmove: Aqua Jet'),
        constraints: {
          ...DEFAULT_SETTINGS,
          excludedFamilies: [topDonorBase!],
        },
      },
      runner
    );
    expect(excludedSquirtle.solutions.every((s) => s.dedupKey !== topDonorBase)).toBe(true);

    // Ditto + Ditto -> empty
    const dittoDitto = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Ditto\npartner: Ditto'),
      runner
    );
    expect(dittoDitto.status).toBe('empty');
    expect(dittoDitto.emptyReason).toContain('Ditto + Ditto');

    // Baby partner under evo_items: forbid (Happiny requires Oval Stone -> Chansey)
    const happinyBlocked = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Happiny\npartner: Ditto\nevo_items: forbid'),
      runner
    );
    expect(happinyBlocked.status).toBe('empty');
  }, 60_000);

  it('10. 3-hop completeness: no candidate rows truncated before ranking (Squirtle + Fake Out)', async () => {
    // B02-B01 regression: classic_3_hop was capped at LIMIT 250 ordered by donor/bridge
    // slugs, so valid hop-3 donor families (impidimp, makuhita, sableye) were silently
    // dropped before the CORE.3-R ranking ran; the capped solve reported 8 solutions
    // instead of the true 11.
    const res = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Squirtle\nmove: Fake Out'),
      runner
    );
    expect(res.status).toBe('ok');
    expect(res.total_solutions).toBe(res.solutions.length);
    expect(res.total_solutions).toBe(11);
    expect(res.brainPayload.shown).toBe(1);

    const hop3Families = res.solutions
      .filter((s) => s.kind === 'breeding_plan' && s.hopCount === 3)
      .map((s) => s.dedupKey);
    expect(hop3Families).toEqual(expect.arrayContaining(['impidimp', 'makuhita', 'sableye']));
    expect(hop3Families.length).toBe(4);
  });

  it('11. Baby Pokemon partner: resolution and special evolution condition notes (data/pokedex.rl)', async () => {
    const azurillPartner = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Azurill\npartner: Milotic'),
      runner
    );
    expect(azurillPartner.status).toBe('ok');
    const azXml = serializeBrainPayload(azurillPartner.brainPayload, 'b10001');
    expect(azXml).toContain('STEP 1 (Evolve):');
    expect(azXml).toContain('Marill (evolved from Azurill) + Milotic');
    expect(azXml).toContain('Offspring: Azurill');
    expect(azXml).toContain('Baby Pokémon rule:');

    const miloticBabyPartner = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Milotic\npartner: Azurill'),
      runner
    );
    expect(miloticBabyPartner.status).toBe('ok');
    const mbXml = serializeBrainPayload(miloticBabyPartner.brainPayload, 'b10004');
    expect(mbXml).toContain('STEP 1 (Evolve):');
    expect(mbXml).toContain('Milotic + Marill (evolved from Azurill)');
    expect(mbXml).toContain('Baby Pokémon rule:');

    const pichuPartner = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Pichu\npartner: Eevee'),
      runner
    );
    expect(pichuPartner.status).toBe('ok');
    const piXml = serializeBrainPayload(pichuPartner.brainPayload, 'b10002');
    expect(piXml).toContain('STEP 1 (Evolve):');
    expect(piXml).toContain('Pikachu (evolved from Pichu) + Eevee');
    expect(piXml).toContain('Offspring: Pichu');

    const rioluPartner = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Riolu\npartner: Buizel'),
      runner
    );
    expect(rioluPartner.status).toBe('ok');
    const riXml = serializeBrainPayload(rioluPartner.brainPayload, 'b10003');
    expect(riXml).toContain('STEP 1 (Evolve):');
    expect(riXml).toContain('Lucario (evolved from Riolu) + Buizel');
    expect(riXml).toContain('Offspring: Riolu');

    const evoCases: Array<[string, RegExp]> = [
      ['Tsareena', /Stomp/i],
      ['Mamoswine', /Ancient Power/i],
      ['Yanmega', /Ancient Power/i],
      ['Sylveon', /Fairy/i],
      ['Kingambit', /Leader'?s Crest|Bisharp/i],
    ];
    for (const [toMon, expectedPattern] of evoCases) {
      const evoRes = await solveBreederQuery(
        parseDsl(`intent: evolution_path\nto: ${toMon}`),
        runner
      );
      expect(evoRes.status, `evolution_path to ${toMon} failed`).toBe('ok');
      const evoXml = serializeBrainPayload(evoRes.brainPayload, 'e10001');
      expect(evoXml).toMatch(expectedPattern);
    }
  }, 30_000);

  it('12. QG3 determinism: repeated solves are deep-equal with identical Top-1 signatures (B02 QG3 P2)', async () => {
    const cases = [
      'intent: breeding_plan\ntarget: Squirtle\nmove: Aqua Jet\ntrade: forbid',
      'intent: evolution_path\nfrom: Scyther',
      'intent: egg_bridge\ngroup_a: Monster\ngroup_b: Water 1',
      'intent: breeding_plan\nhatch_booster: true',
    ] as const;

    for (const dsl of cases) {
      const ir = parseDsl(dsl, DEFAULT_SETTINGS);
      const run1 = await solveBreederQuery(ir, runner);
      const run2 = await solveBreederQuery(ir, runner);
      expect(run1.status).toBe(run2.status);
      expect(run1.solutions).toEqual(run2.solutions);
      expect(computeTop1Signature(run1)).toBe(computeTop1Signature(run2));
      expect(run1.brainPayload).toEqual(run2.brainPayload);
    }
  }, 60_000);

  it('13. B01-F6: per-node corrected lineage drives HA resolution on branching lines (Hitmons)', async () => {
    // Pre-C02, every Tyrogue-line node carried firstBreedableStageSlug =
    // hitmonchan (slug-sorted BFS), so hitmonlee/hitmontop HA queries resolved
    // their parent ability from the wrong sibling. With the corrected ETL
    // lineage each breedable stage resolves its own Hidden Ability.
    const hitmonlee = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Hitmonlee\nability: hidden', DEFAULT_SETTINGS),
      runner
    );
    expect(hitmonlee.status).toBe('ok');
    const leeXml = serializeBrainPayload(hitmonlee.brainPayload, 'b1f601');
    expect(leeXml).toContain('Unburden');
    expect(leeXml).not.toContain('Inner Focus');

    const hitmontop = await solveBreederQuery(
      parseDsl('intent: breeding_plan\ntarget: Hitmontop\nability: hidden', DEFAULT_SETTINGS),
      runner
    );
    expect(hitmontop.status).toBe('ok');
    const topXml = serializeBrainPayload(hitmontop.brainPayload, 'b1f603');
    expect(topXml).toContain('Steadfast');
    expect(topXml).not.toContain('Inner Focus');
  }, 60_000);
});
