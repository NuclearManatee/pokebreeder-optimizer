import { join } from 'node:path';
import {
  DEFAULT_SETTINGS,
  parseDsl,
  serializeBrainPayload,
  solveBreederQuery,
} from '@pokebreeder/core';
import { createRelateGraphRunner } from '@pokebreeder/relate-node';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../contracts-loader.ts';
import { OllamaCloudClient } from '../llm/ollama-client.ts';
import type { ScenarioSeed } from '../types.ts';
import {
  findProtectedAssetViolations,
  validateTaskAStage1,
  validateTaskBStage1,
} from './stage1-format.ts';
import { applyNaturalTypoPerturbation } from '../llm/teacher-router.ts';
import { validateTaskAStage2, validateTaskBStage2 } from './stage2-exec.ts';
import { judgeTaskAWithGemma4, parseAndValidateJudgeResponse } from './stage3-judge.ts';

describe('D3 · Three-Stage APIGen Verification', () => {
  it('Stage 1 ($0) accepts valid override-only DSL and rejects malformed, uncataloged, or redundant DSL', () => {
    const ok = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\ntrade: forbid',
      'How do I breed Dragon Dance onto Squirtle without trade evolutions?'
    );
    expect(ok.ok).toBe(true);

    // Uncataloged Pokemon
    const badMon = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Missingno\nmove: Dragon Dance',
      'How do I get Dragon Dance on Missingno?'
    );
    expect(badMon.ok).toBe(false);

    // Duplicate keys
    const dupKey = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\ntarget: Horsea',
      'Squirtle or Horsea?'
    );
    expect(dupKey.ok).toBe(false);

    // Non-override default emitted (ditto: allow is default)
    const redundant = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nditto: allow',
      'Breed Dragon Dance onto Squirtle'
    );
    expect(redundant.ok).toBe(false);

    // Out-of-order lines (move before target violates GBNF breeding-target sequence)
    const outOfOrder = validateTaskAStage1(
      'intent: breeding_plan\nmove: Aqua Jet\ntarget: Squirtle',
      'Breed Aqua Jet onto Squirtle'
    );
    expect(outOfOrder.ok).toBe(false);
  });

  it('Stage 1 ($0) detects hallucinated Pokemon/Moves/Donors in Task B prose', () => {
    const payload = {
      intent: 'breeding_plan' as const,
      status: 'empty' as const,
      total_solutions: 0,
      shown: 0 as const,
      active_constraints: ['allow_mirror_herb=false', 'forbid_trade=true'],
      top_solution: null,
      notes: [],
      empty_reason: 'No valid breeding chain satisfies all active constraints.',
    };
    const serialized = serializeBrainPayload(payload, 'a1b2c3');

    const honest = validateTaskBStage1(
      'No valid breeding chain satisfies all active constraints for Pichu with Volt Tackle because Mirror Herb is disabled and trade evolutions are forbidden.',
      payload,
      serialized,
      'Can I breed Volt Tackle onto Pichu without Mirror Herb or trades?'
    );
    expect(honest.ok).toBe(true);

    const hallucinated = validateTaskBStage1(
      'No chain was found, however you can use Charizard and Gyarados to pass the move instead.',
      payload,
      serialized,
      'Can I breed Volt Tackle onto Pichu without Mirror Herb or trades?'
    );
    expect(hallucinated.ok).toBe(false);
    expect(hallucinated.errors.some((e) => e.includes('pokemon:charizard'))).toBe(true);
  });

  it('Stage 2 ($0) executes against real data/pokedex.rl and rejects wrong status', async () => {
    const rootDir = resolveRepoRoot();
    const runner = createRelateGraphRunner(join(rootDir, 'data', 'pokedex.rl'));

    const dslOk = 'intent: breeding_plan\ntarget: Charmander\nmove: Belly Drum';
    const irOk = parseDsl(dslOk, DEFAULT_SETTINGS);
    const solveOk = await solveBreederQuery(irOk, runner);

    const seedGood: ScenarioSeed = {
      scenarioId: 'scn_test_1',
      category: 'direct',
      intent: 'breeding_plan',
      styleRegister: 'direct',
      splitGroupKey: 'breeding_plan::charmander::belly-drum',
      entityPairKey: 'bp:charmander:belly-drum',
      goldDsl: dslOk,
      goldIr: irOk,
      sessionSettings: DEFAULT_SETTINGS,
      solveResponse: solveOk,
      includeTaskB: true,
    };

    expect(await validateTaskAStage2(seedGood, runner)).toEqual({ ok: true, errors: [] });
    expect(await validateTaskBStage2(seedGood, solveOk.brainPayload, runner)).toEqual({
      ok: true,
      errors: [],
    });

    // Mismatched Category 4 (positive query mislabeled as impossible_empty)
    const seedBadCat: ScenarioSeed = { ...seedGood, category: 'impossible_empty' };
    expect((await validateTaskAStage2(seedBadCat, runner)).ok).toBe(false);

    // Tampered Task B payload (shown=0 on ok)
    const tampered = { ...solveOk.brainPayload, shown: 0 as const };
    expect((await validateTaskBStage2(seedGood, tampered, runner)).ok).toBe(false);
  }, 30_000);

  it('Stage 3 judge enforces verdict <-> reason_code consistency and retries malformed JSON', async () => {
    expect(() =>
      parseAndValidateJudgeResponse('{"verdict":"PASS","reason_code":"SLOT_MISMATCH","notes":"bad"}')
    ).toThrow();

    let calls = 0;
    const mockClient = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      now: () => new Date('2026-12-08T10:00:00Z'),
      fetchImpl: async () => {
        calls++;
        const content =
          calls === 1
            ? 'not valid json'
            : JSON.stringify({ verdict: 'PASS', reason_code: 'OK', notes: 'Exact slot match.' });
        return new Response(JSON.stringify({ message: { content } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const ir = parseDsl('intent: abstain\nreason: battle_stats', DEFAULT_SETTINGS);
    const seed: ScenarioSeed = {
      scenarioId: 'scn_abs_1',
      category: 'out_of_scope_abstain',
      intent: 'abstain',
      styleRegister: 'direct',
      splitGroupKey: 'abstain::battle_stats::scn_abs_1',
      entityPairKey: null,
      goldDsl: 'intent: abstain\nreason: battle_stats',
      goldIr: ir,
      sessionSettings: DEFAULT_SETTINGS,
      solveResponse: null,
      includeTaskB: false,
    };

    const verdict = await judgeTaskAWithGemma4(mockClient, seed, 'What EV spread should my Garchomp run?');
    expect(calls).toBe(2);
    expect(verdict).toEqual({ verdict: 'PASS', reason_code: 'OK', notes: 'Exact slot match.' });
  });

  it('Stage 1 ($0) rejects empty-result ungrounded items, invalid Eyes cue, nature donor chain, prompt echo, raw slugs, egg_bridge Ditto phrasing, and off-register styles', () => {
    const emptyPayload = {
      intent: 'evolution_path' as const,
      status: 'empty' as const,
      total_solutions: 0,
      shown: 0 as const,
      active_constraints: ['forbid_evo_items=true'],
      top_solution: null,
      notes: [],
      empty_reason: 'No valid evolution path satisfies all active constraints.',
    };
    const emptySerialized = serializeBrainPayload(emptyPayload, 'f1e2d3');

    // Empty-result ungrounded evolution item (Shiny Stone absent from query/payload)
    const badItem = validateTaskBStage1(
      'No valid evolution path exists without evolution items because Roselia normally requires a Shiny Stone to evolve into Roserade.',
      emptyPayload,
      emptySerialized,
      'How do I evolve Roselia to Roserade without evolution items?'
    );
    expect(badItem.ok).toBe(false);
    expect(badItem.errors.some((e) => e.includes('shiny stone'))).toBe(true);

    // Eyes panel cue on total_solutions === 1
    const singleOkPayload = {
      intent: 'breeding_plan' as const,
      status: 'ok' as const,
      total_solutions: 1,
      shown: 1 as const,
      active_constraints: ['allow_mirror_herb=false', 'allow_ditto=true', 'forbid_trade=false', 'forbid_evo_items=false'],
      top_solution: {
        headline: 'BEST_OPTION [direct plan]:',
        summaryTag: 'direct plan',
        steps: ['STEP 1 (Breed): Pikachu + compatible Pikachu / Egg Group mate -> Egg: Pichu'],
      },
      notes: ['Hatch cycles: 10 (~1,280 steps).'],
      empty_reason: null,
    };
    const singleSerialized = serializeBrainPayload(singleOkPayload, 'aa11bb');
    const badEyes = validateTaskBStage1(
      'Breed Pikachu with a compatible Egg Group partner to hatch Pichu (~1,280 hatch steps), and open the Eyes panel for other routes.',
      singleOkPayload,
      singleSerialized,
      'How do I breed a Pichu?'
    );
    expect(badEyes.ok).toBe(false);
    expect(badEyes.errors.some((e) => e.includes('Eyes panel'))).toBe(true);

    // System-prompt echo (Hidden Ability / Everstone absent from query/payload)
    const promptEcho = validateTaskBStage1(
      'Breed Pikachu with a compatible Egg Group mate to hatch Pichu (~1,280 hatch steps). Give a parent an Everstone if you want a regional form or Hidden Ability.',
      singleOkPayload,
      singleSerialized,
      'How do I breed a Pichu?'
    );
    expect(promptEcho.ok).toBe(false);
    expect(promptEcho.errors.some((e) => e.includes('System-prompt echo'))).toBe(true);

    // Nature lookup hallucinating "donor -> bridge -> target"
    const naturePayload = {
      intent: 'breeding_plan' as const,
      status: 'ok' as const,
      total_solutions: 1,
      shown: 1 as const,
      active_constraints: ['none'],
      top_solution: {
        headline: 'BEST_OPTION [nature]:',
        summaryTag: 'nature',
        steps: ['NATURE: Gentle (+Sp. Def, -Def)'],
      },
      notes: ['Nature pass rule: Equip an Everstone on either parent at Picnic to pass Gentle (100%).'],
      empty_reason: null,
    };
    const natureSerialized = serializeBrainPayload(naturePayload, '112233');
    const badNature = validateTaskBStage1(
      'Follow the donor -> bridge -> target route for Gentle (+Sp. Def, -Def) with an Everstone.',
      naturePayload,
      natureSerialized,
      'Which nature raises Sp. Def and lowers Defense?'
    );
    expect(badNature.ok).toBe(false);
    expect(badNature.errors.some((e) => e.includes('donor/bridge'))).toBe(true);

    // Raw slug leak check in <SOLVER_RESULT> / prose
    const rawSlugPayload = {
      intent: 'egg_bridge' as const,
      status: 'empty' as const,
      total_solutions: 0,
      shown: 0 as const,
      active_constraints: ['forbid_trade=false', 'forbid_evo_items=false'],
      top_solution: null,
      notes: [],
      empty_reason: 'No valid Pokémon bridge exists between no-eggs and indeterminate under active constraints.',
    };
    const rawSlugSerialized = serializeBrainPayload(rawSlugPayload, '998877');
    const badSlug = validateTaskBStage1(
      'No valid bridge exists between Undiscovered (no-eggs) and Amorphous (indeterminate) Egg Groups.',
      rawSlugPayload,
      rawSlugSerialized,
      'Which Pokémon bridges the Undiscovered and Amorphous egg groups?'
    );
    expect(badSlug.ok).toBe(false);
    expect(badSlug.errors.some((e) => e.includes('Raw PokéAPI slug'))).toBe(true);

    // Task A checks: egg_bridge Ditto phrasing banned, style_register enforced, reverse settings allowed with matching sessionSettings
    const badBridgeQuery = validateTaskAStage1(
      'intent: egg_bridge\ngroup_a: Undiscovered\ngroup_b: Mineral',
      'Can I breed a Ditto with a Mineral egg group Pokemon to make eggs?'
    );
    expect(badBridgeQuery.ok).toBe(false);

    const badTerse = validateTaskAStage1(
      'intent: evolution_path\nto: Kingambit',
      'How do I get a Kingambit in Pokemon Scarlet and Violet please tell me?',
      { styleRegister: 'terse_terminal' }
    );
    expect(badTerse.ok).toBe(false);

    const goodTypo = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance',
      'how do i breed Dragon Dance onto Squirtle pleaes',
      { styleRegister: 'mild_typo' }
    );
    expect(goodTypo.ok).toBe(true);

    // Reject static spam typos (brede/lerns/withot/pokmeon) & polarity word mutations
    const staticSpamTypo = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance',
      'How do I brede Dragon Dance onto Squirtle?',
      { styleRegister: 'mild_typo' }
    );
    expect(staticSpamTypo.ok).toBe(false);

    const negatedTypo = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Tinkatink\nmove: Quash',
      'How do I brdeing a Tinkatink wihout Quash?',
      { styleRegister: 'mild_typo' }
    );
    expect(negatedTypo.ok).toBe(false);

    // Stochastic natural perturbation never mutates with/without/no/not or injects brede/lerns
    for (let s = 0; s < 25; s++) {
      const perturbed = applyNaturalTypoPerturbation(
        'Can you run a Python script without sorting no lists and not breaking with anything?',
        s
      );
      expect(perturbed).toContain('without');
      expect(perturbed).toContain('with');
      expect(perturbed).toContain(' no ');
      expect(perturbed).toContain(' not ');
      expect(perturbed).not.toMatch(/\b(?:brede|lerns|withot|pokmeon)\b/i);
    }

    const missingTypo = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance',
      'How do I breed Dragon Dance onto Squirtle?',
      { styleRegister: 'mild_typo' }
    );
    expect(missingTypo.ok).toBe(false);

    const reversePolarityOk = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nditto: allow',
      'Can I breed Dragon Dance onto Squirtle using Ditto?',
      { sessionSettings: { ...DEFAULT_SETTINGS, allowDitto: false } }
    );
    expect(reversePolarityOk.ok).toBe(true);
  });

  it('Stage 1 ($0) rejects to:-only family leaks, to===exclude, snake_case DSL keys, 3-hop Male->Male compression, HATCH_BOOSTER header/donor leaks, and 0-constraint multi_constraint', () => {
    // Rejects to:-only evolution_path when pre-evolution appears in user_query
    const leakyToOnly = validateTaskAStage1(
      'intent: evolution_path\nto: Hakamo-o',
      'How does Jangmo-o evolve into Hakamo-o?'
    );
    expect(leakyToOnly.ok).toBe(false);
    expect(leakyToOnly.errors.some((e) => e.includes('from: slot'))).toBe(true);

    // Rejects self-contradictory exclude === to
    const selfExcl = validateTaskAStage1(
      'intent: evolution_path\nfrom: Froakie\nto: Frogadier\nexclude: Frogadier',
      'How do I evolve Froakie into Frogadier without Frogadier?'
    );
    expect(selfExcl.ok).toBe(false);
    expect(selfExcl.errors.some((e) => e.includes('Self-contradictory'))).toBe(true);

    // Rejects raw snake_case DSL stat token in user_query
    const snakeQuery = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Wooper\nmove: Spit Up\nnature_up: sp_def\nnature_down: speed',
      'how do i get a wooper with spit up, sp_def up and speed down?'
    );
    expect(snakeQuery.ok).toBe(false);

    // Accepts concise 15-word terse_terminal query (under <= 18 ceiling)
    const terse15 = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Azurill\nmove: Copycat\nability: hidden\nnature_up: sp_def\nnature_down: speed\nevo_items: forbid\nexclude: Swinub, Tentacool',
      'Azurill Copycat HA +SpDef -Speed no evo items exclude Swinub Tentacool',
      { styleRegister: 'terse_terminal' }
    );
    expect(terse15.ok).toBe(true);

    // Rejects 0-constraint egg_bridge tagged as multi_constraint
    const zeroConstraintMulti = validateTaskAStage1(
      'intent: egg_bridge\ngroup_a: Monster\ngroup_b: Field',
      'Which Pokémon bridges Monster and Field egg groups?',
      { category: 'multi_constraint' }
    );
    expect(zeroConstraintMulti.ok).toBe(false);

    // Rejects Male -> Male compressed 3-hop prose omitting Female <Bridge>
    const multiHopPayload = {
      intent: 'breeding_plan' as const,
      status: 'ok' as const,
      total_solutions: 2,
      shown: 1 as const,
      active_constraints: ['allow_mirror_herb=false', 'allow_ditto=true', 'forbid_trade=false', 'forbid_evo_items=false'],
      top_solution: {
        headline: 'BEST_OPTION [3-hop, level-up]:',
        summaryTag: '3-hop, level-up',
        steps: [
          'STEP 1 (Donor): Male Qwilfish (learns Destiny Bond at lv 40)',
          'STEP 2 (Bridge): Male Qwilfish + Female Inkay [Egg Group: Water 2] -> Egg: Male Inkay (Destiny Bond)',
          'STEP 3 (Bridge): Male Inkay + Female Delibird [Egg Group: Water 1] -> Egg: Male Delibird (Destiny Bond)',
          'STEP 4 (Final Breed): Male Delibird (Destiny Bond) + Female Maschiff [Egg Group: Field] -> Egg: Maschiff (Destiny Bond)',
        ],
      },
      notes: ['Hatch cycles: 20 (~2,560 steps).'],
      empty_reason: null,
    };
    const mhSerialized = serializeBrainPayload(multiHopPayload, 'c1d2e3');
    const compressedMaleMale = validateTaskBStage1(
      'Breed male Qwilfish -> male Inkay -> male Delibird -> female Maschiff to pass Destiny Bond (~2,560 steps). Open the Eyes panel to inspect the remaining 1 route.',
      multiHopPayload,
      mhSerialized,
      'How do I breed Destiny Bond onto Maschiff?'
    );
    expect(compressedMaleMale.ok).toBe(false);

    // Accepts proper Female <Bridge> 3-hop chain
    const good3Hop = validateTaskBStage1(
      'Start with Male Qwilfish (Destiny Bond at lv 40) + Female Inkay (Water 2) to hatch Male Inkay, breed Male Inkay + Female Delibird (Water 1) for Male Delibird, then pair Male Delibird + Female Maschiff (Field) for Maschiff (~2,560 hatch steps). Open the Eyes panel to inspect the remaining 1 route.',
      multiHopPayload,
      mhSerialized,
      'How do I breed Destiny Bond onto Maschiff?'
    );
    expect(good3Hop.ok).toBe(true);

    // Rejects donor/bridge and HATCH_BOOSTER raw header leak on hatch_booster prose
    const hbPayload = {
      intent: 'breeding_plan' as const,
      status: 'ok' as const,
      total_solutions: 10,
      shown: 1 as const,
      active_constraints: ['forbid_trade=false', 'forbid_evo_items=false', 'exclude=Litleo'],
      top_solution: {
        headline: 'BEST_OPTION [standard ability, base stage]:',
        summaryTag: 'standard ability, base stage',
        steps: ['HATCH_BOOSTER: Slugma (Ability: Flame Body — standard ability, halves egg hatch steps in party)'],
      },
      notes: ['Hatch speed note: Keep one Flame Body, Magma Armor, or Steam Engine Pokemon in party.'],
      empty_reason: null,
    };
    const hbSerialized = serializeBrainPayload(hbPayload, 'b5e6a1');
    const badHbHeader = validateTaskBStage1(
      'HATCH_BOOSTER: Slugma (Flame Body) halves hatch steps in party; keep one hatch booster only. Open the Eyes panel for the remaining 9 options.',
      hbPayload,
      hbSerialized,
      'hatch booster pokemon excluding Litleo'
    );
    expect(badHbHeader.ok).toBe(false);

    const badHbDonor = validateTaskBStage1(
      'Slugma (Flame Body) is your top party donor — no bridge needed. Keep one hatch booster in party, and open the Eyes panel for the remaining 9 options.',
      hbPayload,
      hbSerialized,
      'hatch booster pokemon excluding Litleo'
    );
    expect(badHbDonor.ok).toBe(false);

    // Fix #5 regression: natural mid-word typos (knwos, priec, konws) pass mild_typo;
    // conversational "how do i breed..." passes gamer_slang when slang shorthand (HA/SpDef/+Atk) is present;
    // Task B rejects garbled regional forms (Hisuarian/Alolian) absent from userQuery.
    for (const typoQuery of [
      'What pokemon knwos Dragon Dance for Squirtle?',
      'Which pokemon bridges the Mineral egg gorup?',
      'Which evo stone has the best priec for Eevee?',
      'What breedr konws Fake Out for Pichu?',
    ]) {
      const res = validateTaskAStage1(
        'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance',
        typoQuery,
        { styleRegister: 'mild_typo' }
      );
      expect(res.ok, `Expected mild_typo pass for "${typoQuery}": ${res.errors.join('; ')}`).toBe(true);
    }

    const slangConversational = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nability: hidden',
      'how do i breed Dragon Dance onto Squirtle with its HA and +SpDef -Spe?',
      { styleRegister: 'gamer_slang' }
    );
    expect(slangConversational.ok).toBe(true);

    const hisuiPayload = {
      intent: 'evolution_path' as const,
      status: 'ok' as const,
      total_solutions: 1,
      shown: 1 as const,
      active_constraints: ['forbid_trade=false', 'forbid_evo_items=false'],
      top_solution: {
        headline: 'BEST_OPTION [item, level-up]:',
        summaryTag: 'item, level-up',
        steps: ['STEP 1 (Evolve): Sneasel -> Sneasler (Razor Claw, Daytime level-up)'],
      },
      notes: [],
      empty_reason: null,
    };
    const hisuiSerialized = serializeBrainPayload(hisuiPayload, 'h15u10');
    const badRegionalTaskB = validateTaskBStage1(
      'Evolve Hisuarian Sneasel during the daytime while holding Razor Claw to get Sneasler.',
      hisuiPayload,
      hisuiSerialized,
      'How do I evolve Hisuian Sneasel into Sneasler?'
    );
    expect(badRegionalTaskB.ok).toBe(false);
    expect(badRegionalTaskB.errors.some((e) => e.includes('regional form'))).toBe(true);
  });

  it('Stage 3 judge propagates fatal auth/quota errors instead of checkpointing them as FAIL', async () => {
    const mockClient = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      now: () => new Date('2026-12-08T10:00:00Z'),
      fetchImpl: async () => new Response('quota exhausted', { status: 402 }),
    });
    const ir = parseDsl('intent: abstain\nreason: battle_stats', DEFAULT_SETTINGS);
    const seed: ScenarioSeed = {
      scenarioId: 'scn_abs_fatal',
      category: 'out_of_scope_abstain',
      intent: 'abstain',
      styleRegister: 'direct',
      splitGroupKey: 'abstain::battle_stats::scn_abs_fatal',
      entityPairKey: null,
      goldDsl: 'intent: abstain\nreason: battle_stats',
      goldIr: ir,
      sessionSettings: DEFAULT_SETTINGS,
      solveResponse: null,
      includeTaskB: false,
    };
    await expect(
      judgeTaskAWithGemma4(mockClient, seed, 'What EV spread should my Garchomp run?')
    ).rejects.toThrow(/402/);
  });

  it('falls back to data.response when message.content is empty, and reports empty-response diagnostics', async () => {
    const offpeakNow = () => new Date('2026-12-08T10:00:00Z');
    const fallbackClient = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      now: offpeakNow,
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: { content: '' }, response: 'OK' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    });
    await expect(
      fallbackClient.chat({ model: 'gemma4', messages: [{ role: 'user', content: 'x' }] })
    ).resolves.toBe('OK');

    const emptyClient = new OllamaCloudClient({
      apiKey: 'test-key-1234',
      now: offpeakNow,
      maxRetries: 0,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            message: { content: '', thinking: 'hidden reasoning' },
            done_reason: 'length',
            eval_count: 256,
            prompt_eval_count: 42,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    await expect(
      emptyClient.chat({ model: 'gemma4', messages: [{ role: 'user', content: 'x' }] })
    ).rejects.toThrow(/done_reason=length.*eval_count=256.*thinking=present/);
  });
});

describe('C04 · B03-M5 / B03-L2 · Stage 2 depth and Stage 1 protected-asset filtering', () => {
  it('Stage 2 Task B compares ALL contract-relevant payload fields, not only five', async () => {
    const runner = createRelateGraphRunner(join(resolveRepoRoot(), 'data', 'pokedex.rl'));

    const dsl = 'intent: breeding_plan\ntarget: Charmander\nmove: Belly Drum';
    const ir = parseDsl(dsl, DEFAULT_SETTINGS);
    const solve = await solveBreederQuery(ir, runner);
    const seed: ScenarioSeed = {
      scenarioId: 'scn_stage2_depth',
      category: 'direct',
      intent: 'breeding_plan',
      styleRegister: 'direct',
      splitGroupKey: 'breeding_plan::charmander::belly-drum',
      entityPairKey: 'bp:charmander:belly-drum',
      goldDsl: dsl,
      goldIr: ir,
      sessionSettings: DEFAULT_SETTINGS,
      solveResponse: solve,
      includeTaskB: true,
    };

    expect((await validateTaskBStage2(seed, solve.brainPayload, runner)).ok).toBe(true);

    // Tampered fields that previously slipped through the 5-field comparison:
    const top = solve.brainPayload.top_solution!;
    const tamperedSteps = {
      ...solve.brainPayload,
      top_solution: { ...top, steps: [...top.steps, 'STEP 99 (Evolve): Fake Step'] },
    };
    const tamperedNotes = { ...solve.brainPayload, notes: [...solve.brainPayload.notes, 'Injected fake note.'] };
    const tamperedConstraints = {
      ...solve.brainPayload,
      active_constraints: [...solve.brainPayload.active_constraints, 'forbid_trade=true'],
    };
    const tamperedHeadline = {
      ...solve.brainPayload,
      top_solution: { ...top, headline: `${top.headline} TAMPERED` },
    };
    for (const [label, payload] of [
      ['steps', tamperedSteps],
      ['notes', tamperedNotes],
      ['active_constraints', tamperedConstraints],
      ['headline', tamperedHeadline],
    ] as const) {
      const res = await validateTaskBStage2(seed, payload, runner);
      expect(res.ok, `expected tampered ${label} to fail`).toBe(false);
      expect(res.errors.some((e) => e.includes('diverged from live solver output'))).toBe(true);
    }
  }, 30_000);

  it('Stage 1 rejects protected-asset and flavor-text references in Task A queries and Task B prose', () => {
    // Unit: the filter itself.
    expect(findProtectedAssetViolations('How do I breed Dragon Dance onto Squirtle?')).toEqual([]);
    expect(findProtectedAssetViolations('What does the Pokedex flavor text say about Garchomp?').length).toBeGreaterThan(0);
    expect(findProtectedAssetViolations('Show me the shiny sprite of Pikachu').length).toBeGreaterThan(0);
    expect(findProtectedAssetViolations('Where can I find official artwork of Miraidon?').length).toBeGreaterThan(0);

    // Task A integration.
    const flavor = validateTaskAStage1(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance',
      'What does the flavor text in the Pokedex entry say about Squirtle?'
    );
    expect(flavor.ok).toBe(false);
    expect(flavor.errors.some((e) => e.includes('protected asset'))).toBe(true);

    // Task B integration.
    const payload = {
      intent: 'breeding_plan' as const,
      status: 'ok' as const,
      total_solutions: 1,
      shown: 1 as const,
      active_constraints: ['none'],
      top_solution: {
        headline: 'BEST_OPTION [direct plan]:',
        summaryTag: 'direct plan',
        steps: ['STEP 1 (Breed): Pikachu + compatible Pikachu / Egg Group mate -> Egg: Pichu'],
      },
      notes: ['Hatch cycles: 10 (~1,280 steps).'],
      empty_reason: null,
    };
    const serialized = serializeBrainPayload(payload, 'ab01cd');
    const badProse = validateTaskBStage1(
      'Breed Pikachu with a compatible Egg Group partner to hatch Pichu, just like in the official artwork sprites.',
      payload,
      serialized,
      'How do I breed a Pichu?'
    );
    expect(badProse.ok).toBe(false);
    expect(badProse.errors.some((e) => e.includes('protected asset'))).toBe(true);
  });
});
