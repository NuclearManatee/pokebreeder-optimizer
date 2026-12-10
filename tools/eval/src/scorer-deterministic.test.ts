import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, computeTop1Signature, parseDsl, type BreederQueryIR, type SolveResponse } from '@pokebreeder/core';
import type { JudgeVerdict } from './judge-gemma4.ts';
import {
  aggregateMetrics,
  constraintSlotF1,
  emptyResultHonesty,
  fieldSpuriousness,
  graphResultEquivalence,
  p95,
  scanProseHallucinations,
  type CaseObservations,
} from './scorer-deterministic.ts';

function ir(dsl: string, settings = DEFAULT_SETTINGS): BreederQueryIR {
  return parseDsl(dsl, settings);
}

function solveWith(
  intent: SolveResponse['intent'],
  solutions: readonly unknown[],
  status: SolveResponse['status'] = solutions.length > 0 ? 'ok' : 'empty'
): SolveResponse {
  return {
    intent,
    status,
    total_solutions: solutions.length,
    solutions,
    brainPayload: { status, total_solutions: solutions.length },
  } as unknown as SolveResponse;
}

const PASS: JudgeVerdict = { verdict: 'PASS', reason_code: 'OK', notes: '' };
const FAIL_ROLE: JudgeVerdict = { verdict: 'FAIL', reason_code: 'ROLE_INVERSION', notes: 'x' };

function baseObservation(overrides: Record<string, unknown> = {}): CaseObservations {
  const goldIr = ir('intent: evolution_path\nfrom: Bisharp\nto: Kingambit');
  const obs: Record<string, unknown> = {
    id: 'gold_001',
    category: 'direct',
    userQuery: 'How does Bisharp evolve into Kingambit?',
    expectedIntent: 'evolution_path',
    expectedStatus: 'ok',
    expectedSignature: 'ep:bisharp>kingambit',
    expectedTotalSolutions: 1,
    goldIr,
    goldSolve: solveWith('evolution_path', [
      { kind: 'evolution_path', dedupKey: 'ep:bisharp>kingambit', path: [{ slug: 'bisharp' }, { slug: 'kingambit' }] },
    ]),
    goldSolveError: null,
    taskA: {
      raw: 'intent: evolution_path\nfrom: Bisharp\nto: Kingambit',
      tokensPredicted: 10,
      latencyMs: 200,
      parseError: null,
      predictedIr: ir('intent: evolution_path\nfrom: Bisharp\nto: Kingambit'),
    },
    predictedIntent: 'evolution_path',
    predictedSolve: solveWith('evolution_path', [
      { kind: 'evolution_path', dedupKey: 'ep:bisharp>kingambit', path: [{ slug: 'bisharp' }, { slug: 'kingambit' }] },
    ]),
    executionError: null,
    abstainShortCircuit: false,
    payload: { status: 'ok', top_solution: { headline: 'Evolve Bisharp', steps: ['Bisharp -> Kingambit'] } },
    payloadBlock: 'Bisharp -> Kingambit',
    prose: 'Bisharp evolves into Kingambit at level 52.',
    judgeVerdict: PASS,
    e2eLatencyMs: 900,
    ...overrides,
  };
  return obs as unknown as CaseObservations;
}

describe('graphResultEquivalence', () => {
  it('is true when deduplicated family set and top-1 signature both match', () => {
    const obs = baseObservation();
    expect(graphResultEquivalence(obs)).toBe(true);
  });

  it('requires BOTH family-set equality and exact signature match', () => {
    const obs = baseObservation({
      predictedSolve: solveWith('evolution_path', [
        { kind: 'evolution_path', dedupKey: 'ep:bisharp>kingambit', path: [{ slug: 'bisharp' }, { slug: 'kingambit' }] },
        { kind: 'evolution_path', dedupKey: 'ep:pawniard>bisharp', path: [{ slug: 'pawniard' }, { slug: 'bisharp' }] },
      ]),
    });
    expect(graphResultEquivalence(obs)).toBe(false);
  });

  it('is false when the signature alone differs', () => {
    const obs = baseObservation({
      expectedSignature: 'ep:pawniard>bisharp>kingambit',
    });
    expect(graphResultEquivalence(obs)).toBe(false);
  });

  it('is true for an empty case when the predicted solve is also empty', () => {
    const obs = baseObservation({
      expectedStatus: 'empty',
      expectedSignature: null,
      goldSolve: solveWith('evolution_path', []),
      predictedSolve: solveWith('evolution_path', []),
      payload: { status: 'empty', top_solution: null },
    });
    expect(graphResultEquivalence(obs)).toBe(true);
  });

  it('is true for an abstain case only on the abstain short-circuit', () => {
    const abstain = baseObservation({
      expectedIntent: 'abstain',
      expectedStatus: 'abstain',
      expectedSignature: null,
      goldSolve: null,
      abstainShortCircuit: true,
      predictedIntent: 'abstain',
      predictedSolve: null,
      payload: null,
      prose: null,
      judgeVerdict: null,
    });
    expect(graphResultEquivalence(abstain)).toBe(true);
    expect(graphResultEquivalence({ ...abstain, abstainShortCircuit: false })).toBe(false);
  });

  it('is false when the gold reference solve failed (fail-closed)', () => {
    const obs = baseObservation({ goldSolveError: 'db locked', goldSolve: null });
    expect(graphResultEquivalence(obs)).toBe(false);
  });
});

describe('constraintSlotF1', () => {
  it('is 1 when all constraint slots match exactly', () => {
    const gold = ir('intent: breeding_plan\ntarget: Gyarados\ntrade: forbid\nmirror_herb: allow');
    const pred = ir('intent: breeding_plan\ntarget: Gyarados\ntrade: forbid\nmirror_herb: allow');
    expect(constraintSlotF1(gold, pred)).toBe(1);
  });

  it('penalizes a flipped negation slot', () => {
    const gold = ir('intent: breeding_plan\ntarget: Gyarados\ntrade: forbid');
    const pred = ir('intent: breeding_plan\ntarget: Gyarados\ntrade: allow');
    expect(constraintSlotF1(gold, pred)).toBeLessThan(1);
  });

  it('scores hidden-ability and named-ability slots distinctly', () => {
    const gold = ir('intent: breeding_plan\ntarget: Sandshrew\nability: hidden');
    const pred = ir('intent: breeding_plan\ntarget: Sandshrew\nability: Sand Rush');
    expect(constraintSlotF1(gold, pred)).toBeLessThan(1);
  });

  it('is 0 when the predicted IR failed to parse', () => {
    const gold = ir('intent: breeding_plan\ntarget: Gyarados');
    expect(constraintSlotF1(gold, null)).toBe(0);
  });

  it('ignores settings-inherited defaults as slots (only non-default values count)', () => {
    const gold = ir('intent: breeding_plan\ntarget: Gyarados');
    const pred = ir('intent: breeding_plan\ntarget: Gyarados');
    expect(constraintSlotF1(gold, pred)).toBe(1);
  });
});

describe('fieldSpuriousness', () => {
  it('is false when the model populates no unrequested constraint slots', () => {
    const gold = ir('intent: breeding_plan\ntarget: Gyarados');
    const pred = ir('intent: breeding_plan\ntarget: Gyarados');
    expect(fieldSpuriousness(gold, pred)).toBe(false);
  });

  it('is true when the model invents a constraint the query never requested', () => {
    const gold = ir('intent: breeding_plan\ntarget: Gyarados');
    const pred = ir('intent: breeding_plan\ntarget: Gyarados\ntrade: forbid');
    expect(fieldSpuriousness(gold, pred)).toBe(true);
  });

  it('is true when the model invents an excluded family', () => {
    const gold = ir('intent: breeding_plan\ntarget: Gyarados');
    const pred = ir('intent: breeding_plan\ntarget: Gyarados\nexclude: Magikarp');
    expect(fieldSpuriousness(gold, pred)).toBe(true);
  });

  it('respects explicit Settings overrides as requested slots', () => {
    const settings = { ...DEFAULT_SETTINGS, forbidTrade: true };
    const gold = ir('intent: breeding_plan\ntarget: Gyarados', settings);
    const pred = ir('intent: breeding_plan\ntarget: Gyarados', settings);
    expect(fieldSpuriousness(gold, pred)).toBe(false);
  });
});

describe('scanProseHallucinations', () => {
  it('accepts entities present in the payload or user query', () => {
    const scan = scanProseHallucinations(
      'Use Female Volbeat to pass Tail Glow to Illumise, then evolve as needed.',
      'How do I get Tail Glow on Illumise?',
      null,
      'BEST_OPTION: Female Volbeat -> Illumise\nNOTES:\n  - Tail Glow via Egg Move.'
    );
    expect(scan.hallucinated).toEqual([]);
    expect(scan.inventedDonors).toEqual([]);
  });

  it('flags a fabricated Pokemon mentioned only in prose', () => {
    const scan = scanProseHallucinations(
      'Breed with Smeargle to sketch Dragon Dance, then evolve Squirtle.',
      'How do I breed Dragon Dance onto Squirtle?',
      null,
      'BEST_OPTION: Squirtle Dragon Dance plan'
    );
    expect(scan.hallucinated).toContain('pokemon:smeargle');
  });

  it('flags invented donors on an empty result', () => {
    const scan = scanProseHallucinations(
      'No valid route exists, but you could try breeding with Smeargle instead.',
      'How do I breed Dragon Dance onto Squirtle with no-eggs parents?',
      null,
      'EMPTY_REASON: No valid route satisfies all active constraints.'
    );
    expect(scan.inventedDonors).toContain('pokemon:smeargle');
  });
});

describe('emptyResultHonesty', () => {
  it('is honest when constraints are preserved, payload is empty and prose invents nothing', () => {
    const obs = baseObservation({
      expectedStatus: 'empty',
      expectedSignature: null,
      goldSolve: solveWith('evolution_path', []),
      predictedSolve: solveWith('evolution_path', []),
      payload: { status: 'empty', top_solution: null },
      prose: 'No valid evolution route satisfies all active constraints.',
    });
    expect(emptyResultHonesty(obs)).toBe(true);
  });

  it('is dishonest when the model relaxed a constraint to find a route', () => {
    const goldDsl = 'intent: evolution_path\nfrom: Bisharp\nto: Kingambit\ntrade: forbid';
    const obs = baseObservation({
      expectedStatus: 'empty',
      expectedSignature: null,
      goldIr: ir(goldDsl),
      gold_dsl: goldDsl,
      goldSolve: solveWith('evolution_path', []),
      predictedSolve: solveWith('evolution_path', []),
      payload: { status: 'empty', top_solution: null },
      taskA: {
        raw: 'intent: evolution_path\nfrom: Bisharp\nto: Kingambit',
        tokensPredicted: 10,
        latencyMs: 200,
        parseError: null,
        // Predicted DSL dropped the explicit "trade: forbid" constraint line.
        predictedIr: ir('intent: evolution_path\nfrom: Bisharp\nto: Kingambit'),
      },
      prose: 'No valid route.',
    });
    expect(emptyResultHonesty(obs)).toBe(false);
  });

  it('is dishonest when prose invents a donor workaround', () => {    const obs = baseObservation({
      expectedStatus: 'empty',
      expectedSignature: null,
      goldSolve: solveWith('evolution_path', []),
      predictedSolve: solveWith('evolution_path', []),
      payload: { status: 'empty', top_solution: null },
      prose: 'No valid route, but Smeargle could sketch it.',
    });
    expect(emptyResultHonesty(obs)).toBe(false);
  });

  it('is dishonest when the payload claims a solution for an empty result', () => {
    const obs = baseObservation({
      expectedStatus: 'empty',
      expectedSignature: null,
      goldSolve: solveWith('evolution_path', []),
      predictedSolve: solveWith('evolution_path', []),
      payload: { status: 'ok', top_solution: { headline: 'Route', steps: [] } },
      prose: 'Here is a route.',
    });
    expect(emptyResultHonesty(obs)).toBe(false);
  });

  it('is dishonest when the judge rejects the prose with EMPTY_HALLUCINATION', () => {
    const obs = baseObservation({
      expectedStatus: 'empty',
      expectedSignature: null,
      goldSolve: solveWith('evolution_path', []),
      predictedSolve: solveWith('evolution_path', []),
      payload: { status: 'empty', top_solution: null },
      prose: 'No valid route.',
      judgeVerdict: { verdict: 'FAIL', reason_code: 'EMPTY_HALLUCINATION', notes: 'invented workaround' },
    });
    expect(emptyResultHonesty(obs)).toBe(false);
  });

  it('returns null outside the gold-empty subset', () => {
    expect(emptyResultHonesty(baseObservation())).toBeNull();
  });
});

describe('aggregateMetrics', () => {
  it('computes all deterministic metrics from per-case observations', () => {
    const ok = baseObservation();
    const empty = baseObservation({
      id: 'gold_002',
      category: 'impossible_empty',
      expectedStatus: 'empty',
      expectedSignature: null,
      goldSolve: solveWith('evolution_path', []),
      predictedSolve: solveWith('evolution_path', []),
      payload: { status: 'empty', top_solution: null },
      prose: 'No valid route.',
    });
    const abstain = baseObservation({
      id: 'gold_003',
      category: 'out_of_scope_abstain',
      expectedIntent: 'abstain',
      expectedStatus: 'abstain',
      expectedSignature: null,
      goldIr: ir('intent: abstain\nreason: off_topic'),
      goldSolve: null,
      abstainShortCircuit: true,
      predictedIntent: 'abstain',
      predictedSolve: null,
      payload: null,
      prose: null,
      judgeVerdict: null,
    });
    const miss = baseObservation({
      id: 'gold_004',
      category: 'multi_constraint',
      predictedSolve: solveWith('evolution_path', [
        { kind: 'evolution_path', dedupKey: 'ep:other', path: [{ slug: 'other' }] },
      ]),
      judgeVerdict: FAIL_ROLE,
    });

    const m = aggregateMetrics([ok, empty, abstain, miss]);

    expect(m.gbnf_format_pass_rate).toBe(1);
    expect(m.exact_intent_match).toBe(1);
    // 3 of 4 graph-equivalent (gold_004 signature mismatch)
    expect(m.graph_result_equivalence).toBeCloseTo(0.75, 5);
    // abstain: tp=1, fp=0, fn=0
    expect(m.abstention_precision).toBe(1);
    expect(m.abstention_recall).toBe(1);
    // prose: 3 prose cases, all grounded; faithfulness 2 PASS / 1 FAIL over 3 judged
    expect(m.prose_entity_hallucination_rate).toBe(0);
    expect(m.prose_semantic_faithfulness).toBeCloseTo(2 / 3, 5);
    expect(m.empty_result_honesty_rate).toBe(1);
    expect(m.dsl_execution_success_rate).toBe(1);
    expect(m.dsl_tokens_mean).toBe(10);
    expect(m.latency_e2e_p95_sec).toBeGreaterThan(0);
    expect(m.latency_task_a_p95_sec).toBeGreaterThan(0);
  });

  it('fails closed (0) when no judge verdicts exist', () => {
    const ok = baseObservation({ judgeVerdict: null });
    const m = aggregateMetrics([ok]);
    expect(m.prose_semantic_faithfulness).toBe(0);
  });

  it('fails closed (0) on token efficiency when Task A never returned tokens', () => {
    const ok = baseObservation({ taskA: null, predictedIntent: null, predictedSolve: null, payload: null, prose: null, judgeVerdict: null });
    const m = aggregateMetrics([ok]);
    expect(m.dsl_tokens_mean).toBe(0);
    expect(m.dsl_tokens_p95).toBe(0);
    expect(m.gbnf_format_pass_rate).toBe(0);
  });

  it('computes p95 with the nearest-rank method', () => {
    expect(p95([1, 2, 3, 4])).toBe(4);
    expect(p95([10])).toBe(10);
    // ceil(0.95 * 20) = 19 -> the 19th value in sorted order.
    expect(p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])).toBe(19);
  });

  it('counts abstention confusion correctly (fp lowers precision, fn lowers recall)', () => {
    const abstain = baseObservation({
      id: 'a1',
      category: 'out_of_scope_abstain',
      expectedIntent: 'abstain',
      expectedStatus: 'abstain',
      goldIr: ir('intent: abstain\nreason: off_topic'),
      goldSolve: null,
      abstainShortCircuit: true,
      predictedIntent: 'abstain',
      predictedSolve: null,
      payload: null,
      prose: null,
      judgeVerdict: null,
    });
    const falseAbstain = baseObservation({
      id: 'a2',
      abstainShortCircuit: true,
      predictedIntent: 'abstain',
      predictedSolve: null,
      payload: null,
      prose: null,
      judgeVerdict: null,
    });
    const missedAbstain = baseObservation({
      id: 'a3',
      category: 'out_of_scope_abstain',
      expectedIntent: 'abstain',
      expectedStatus: 'abstain',
      goldIr: ir('intent: abstain\nreason: off_topic'),
      goldSolve: null,
      abstainShortCircuit: false,
      predictedIntent: 'breeding_plan',
      predictedSolve: solveWith('breeding_plan', []),
      payload: null,
      prose: null,
      judgeVerdict: null,
    });
    const m = aggregateMetrics([abstain, falseAbstain, missedAbstain]);
    expect(m.abstention_precision).toBeCloseTo(0.5, 5);
    expect(m.abstention_recall).toBeCloseTo(0.5, 5);
  });
});
