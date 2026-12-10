/**
 * B05 D2 · Report builder, 13-metric threshold matrix & Go/No-Go decisions
 * (domain-eval-and-cli §2.3, §3.2, §3.3).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type BreederQueryIR, type SolveResponse } from '@pokebreeder/core';
import type { CaseObservations } from './scorer-deterministic.ts';
import {
  buildCategoryBreakdown,
  buildComparisonSummaryMarkdown,
  buildEvalReport,
  buildFailureTraceLines,
  evaluateGateDecision,
  loadContractProvenance,
  makeEvalId,
  validateEvalReportJson,
  type EvalMetrics,
  type EvalProvenance,
  type EvalEvaluationDraft,
  type GateInput,
} from './report-builder.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const PARITY_PASS = {
  executed: true,
  passed: true,
  cases_tested: 20,
  ir_parity_rate: 1,
  hangs: 0,
} as const;

function metrics(overrides: Partial<EvalMetrics> = {}): EvalMetrics {
  return {
    gbnf_format_pass_rate: 1,
    dsl_tokens_mean: 30,
    dsl_tokens_p95: 50,
    dsl_execution_success_rate: 1,
    exact_intent_match: 1,
    graph_result_equivalence: 0.9,
    constraint_negation_slot_f1: 1,
    field_spuriousness_rate: 0,
    empty_result_honesty_rate: 1,
    abstention_precision: 1,
    abstention_recall: 1,
    prose_entity_hallucination_rate: 0,
    prose_semantic_faithfulness: 1,
    judged_case_count: 10,
    prose_case_count: 10,
    latency_e2e_p95_sec: 5,
    latency_task_a_p95_sec: 1,
    peak_ram_mb: 1024,
    delta_vs_silly_brain_pp: 30,
    browser_wllama_parity: { ...PARITY_PASS },
    ...overrides,
  };
}

function gateInput(overrides: Partial<GateInput> = {}): GateInput {
  return {
    role: 'brain_plus',
    quant: 'Q4_K_M',
    metrics: metrics(),
    sillyGraphResultEquivalence: 0.6,
    sillyEmptyResultHonestyRate: 0.8,
    sillyProseSemanticFaithfulness: 0.8,
    q4KmGraphResultEquivalence: 0.9,
    humanWaiver: false,
    waiverReason: null,
    iosDeviceQaVerified: false,
    ...overrides,
  };
}

const IR: BreederQueryIR = {
  schemaVersion: 'ir-v1',
  intent: 'breeding_plan',
  entities: { targetPokemon: 'squirtle' },
  constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
  overrides: {},
};

function taskA(overrides: Partial<NonNullable<CaseObservations['taskA']>> = {}) {
  return {
    raw: 'intent: breeding_plan\ntarget: Squirtle',
    tokensPredicted: 10,
    latencyMs: 100,
    parseError: null,
    predictedIr: IR,
    ...overrides,
  };
}

function observation(
  overrides: Partial<CaseObservations> & { id: string; category: string }
): CaseObservations {
  return {
    userQuery: 'Which Pokemon can breed with Squirtle?',
    expectedIntent: 'breeding_plan',
    expectedStatus: 'ok',
    expectedSignature: null,
    expectedTotalSolutions: 1,
    goldIr: IR,
    goldSolve: null,
    goldSolveError: null,
    taskA: taskA(),
    predictedIntent: 'breeding_plan',
    predictedSolve: null,
    executionError: null,
    abstainShortCircuit: false,
    payload: null,
    payloadBlock: null,
    prose: null,
    judgeVerdict: null,
    e2eLatencyMs: 500,
    ...overrides,
  };
}

const SOLVE: SolveResponse = {
  intent: 'breeding_plan',
  status: 'ok',
  total_solutions: 1,
  solutions: [],
  brainPayload: {
    intent: 'breeding_plan',
    status: 'ok',
    total_solutions: 1,
    shown: 1,
    active_constraints: [],
    top_solution: null,
    notes: [],
    empty_reason: null,
  },
};

const PROVENANCE: EvalProvenance = {
  evalId: 'eval-20261210T180000Z-brain-plus-q4-k-m',
  createdAt: '2026-12-10T18:00:00Z',
  gitSha: 'a'.repeat(40),
  contractVersion: 'dsl-v1-799c85c7dbf5',
  dslGbnfSha256: 'b'.repeat(64),
  pokedexRlSha256: 'c'.repeat(64),
  goldenSha256: 'd'.repeat(64),
  goldenTotalCases: 250,
};

function evaluation(
  overrides: Partial<EvalEvaluationDraft> = {}
): EvalEvaluationDraft {
  return {
    model_role: 'brain_plus',
    quant: 'Q4_K_M',
    artifact_filename: 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf',
    artifact_sha256: 'e'.repeat(64),
    training_run_id: 'train-20261210T144619Z-full',
    metrics: metrics(),
    category_breakdown: buildCategoryBreakdown([]),
    gate_decision: evaluateGateDecision(gateInput()),
    failed_cases_path: 'docs/reports/failures-brain_plus-q4km.jsonl',
    ...overrides,
  };
}

describe('B05 D2 · evaluateGateDecision (13 metrics)', () => {
  it('marks silly_brain as BASELINE_ONLY and never promotable', () => {
    const decision = evaluateGateDecision(gateInput({ role: 'silly_brain' }));
    expect(decision.status).toBe('BASELINE_ONLY');
    expect(decision.promotable_to_r2).toBe(false);
  });

  it('returns GO when all 13 gates pass and Silly Brain is beaten decisively', () => {
    const decision = evaluateGateDecision(gateInput());
    expect(decision.failed_thresholds).toEqual([]);
    expect(decision.status).toBe('GO');
    expect(decision.promotable_to_r2).toBe(true);
  });

  it('returns NO_GO when a hard safety gate fails (GBNF pass rate)', () => {
    const decision = evaluateGateDecision(
      gateInput({ metrics: metrics({ gbnf_format_pass_rate: 0.98 }) })
    );
    expect(decision.status).toBe('NO_GO');
    expect(decision.promotable_to_r2).toBe(false);
    expect(decision.failed_thresholds.some((f) => f.startsWith('gbnf_format_pass_rate'))).toBe(true);
  });

  it('returns NO_GO below the 86% Graph Result Equivalence floor', () => {
    const decision = evaluateGateDecision(
      gateInput({
        metrics: metrics({ graph_result_equivalence: 0.85 }),
        sillyGraphResultEquivalence: 0.5,
      })
    );
    expect(decision.status).toBe('NO_GO');
    expect(
      decision.failed_thresholds.some((f) => f.startsWith('graph_result_equivalence_nogo_floor'))
    ).toBe(true);
  });

  it('returns NO_GO above the 2% entity-hallucination ceiling', () => {
    const decision = evaluateGateDecision(
      gateInput({ metrics: metrics({ prose_entity_hallucination_rate: 0.03 }) })
    );
    expect(decision.status).toBe('NO_GO');
  });

  it('returns NO_GO when the browser parity gate was not executed', () => {
    const decision = evaluateGateDecision(
      gateInput({
        metrics: metrics({
          browser_wllama_parity: {
            executed: false,
            passed: false,
            cases_tested: 0,
            ir_parity_rate: 0,
            hangs: 0,
          },
        }),
      })
    );
    expect(decision.status).toBe('NO_GO');
    expect(decision.failed_thresholds.some((f) => f.startsWith('browser_wllama_parity'))).toBe(
      true
    );
  });

  it('returns NO_GO when Graph Result Equivalence fails to beat Silly Brain by 25 pp', () => {
    const decision = evaluateGateDecision(
      gateInput({ sillyGraphResultEquivalence: 0.7 })
    );
    expect(decision.failed_thresholds.some((f) => f.startsWith('delta_vs_silly_brain_pp'))).toBe(
      true
    );
  });

  it('returns CONDITIONAL_GO for exactly one non-critical metric within 2 pp', () => {
    const decision = evaluateGateDecision(
      gateInput({ metrics: metrics({ exact_intent_match: 0.95 }) })
    );
    expect(decision.status).toBe('CONDITIONAL_GO');
    expect(decision.promotable_to_r2).toBe(true);
  });

  it('returns NO_GO when two non-critical metrics trail target', () => {
    const decision = evaluateGateDecision(
      gateInput({
        metrics: metrics({ exact_intent_match: 0.95, abstention_recall: 0.89 }),
      })
    );
    expect(decision.status).toBe('NO_GO');
  });

  it('grants WAIVED_GO only with a human waiver, plateau evidence and all hard gates passing', () => {
    const decision = evaluateGateDecision(
      gateInput({
        metrics: metrics({ graph_result_equivalence: 0.87 }),
        humanWaiver: true,
        waiverReason: 'Plateaued after two iterations (<1.5 pp).',
        plateauImprovementPp: 0.5,
      })
    );
    expect(decision.status).toBe('WAIVED_GO');
    expect(decision.promotable_to_r2).toBe(true);
    expect(decision.human_waiver).toBe(true);
  });

  it('rejects a waiver without verified plateau evidence', () => {
    const decision = evaluateGateDecision(
      gateInput({
        metrics: metrics({ graph_result_equivalence: 0.87 }),
        humanWaiver: true,
        waiverReason: 'Looks fine to me.',
        plateauImprovementPp: 4.2,
      })
    );
    expect(decision.status).toBe('NO_GO');
  });

  it('never waives a Q3_K_M variant to promotable', () => {
    const decision = evaluateGateDecision(
      gateInput({
        quant: 'Q3_K_M',
        metrics: metrics({ graph_result_equivalence: 0.85 }),
        humanWaiver: true,
        waiverReason: 'Plateaued after two iterations.',
        iosDeviceQaVerified: true,
      })
    );
    expect(decision.status).toBe('NO_GO');
    expect(decision.promotable_to_r2).toBe(false);
  });

  it('rejects a waiver without a reason', () => {
    const decision = evaluateGateDecision(
      gateInput({
        metrics: metrics({ graph_result_equivalence: 0.87 }),
        humanWaiver: true,
        waiverReason: '',
      })
    );
    expect(decision.status).toBe('NO_GO');
  });

  it('rejects a waiver that does not beat Silly Brain', () => {
    const decision = evaluateGateDecision(
      gateInput({
        metrics: metrics({ graph_result_equivalence: 0.87 }),
        sillyGraphResultEquivalence: 0.9,
        humanWaiver: true,
        waiverReason: 'Plateaued after two iterations.',
      })
    );
    expect(decision.status).toBe('NO_GO');
  });

  it('keeps Q3_K_M promotable at false until the physical iPhone QA is verified', () => {
    const q3Metrics = metrics({
      dsl_execution_success_rate: 0.97,
      exact_intent_match: 0.94,
      graph_result_equivalence: 0.85,
      constraint_negation_slot_f1: 0.9,
      field_spuriousness_rate: 0.04,
      empty_result_honesty_rate: 0.9,
      abstention_precision: 0.93,
      abstention_recall: 0.87,
      prose_entity_hallucination_rate: 0.03,
      prose_semantic_faithfulness: 0.88,
      latency_e2e_p95_sec: 20,
    });
    const blocked = evaluateGateDecision(
      gateInput({ quant: 'Q3_K_M', metrics: q3Metrics, sillyGraphResultEquivalence: 0.6 })
    );
    expect(blocked.promotable_to_r2).toBe(false);
    const allowed = evaluateGateDecision(
      gateInput({
        quant: 'Q3_K_M',
        metrics: q3Metrics,
        sillyGraphResultEquivalence: 0.6,
        iosDeviceQaVerified: true,
      })
    );
    expect(allowed.status).toBe('GO');
    expect(allowed.promotable_to_r2).toBe(true);
  });

  it('rejects Q4_K_S when it drops more than 1.5 pp vs Q4_K_M', () => {
    const decision = evaluateGateDecision(
      gateInput({
        quant: 'Q4_K_S',
        metrics: metrics({ graph_result_equivalence: 0.85 }),
        q4KmGraphResultEquivalence: 0.9,
      })
    );
    expect(decision.status).toBe('NO_GO');
    expect(decision.failed_thresholds.some((f) => f.startsWith('q4_k_s_within_1.5pp'))).toBe(true);
  });
});

describe('B05 D2 · report assembly & schema validation', () => {
  it('builds a schema-valid report with silly_brain and brain_plus evaluations', () => {
    const silly = evaluation({
      model_role: 'silly_brain',
      training_run_id: null,
      gate_decision: evaluateGateDecision(gateInput({ role: 'silly_brain' })),
      failed_cases_path: 'docs/reports/failures-silly_brain-q4km.jsonl',
    });
    const report = buildEvalReport({
      provenance: PROVENANCE,
      evaluations: [silly, evaluation()],
      comparisonSummaryPath: 'docs/reports/comparison-summary.md',
    });
    const schema = JSON.parse(
      readFileSync(join(repoRoot, 'contracts', 'schemas', 'eval-report.schema.json'), 'utf8')
    ) as object;
    const result = validateEvalReportJson(report, schema);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(report.golden_set.inference_params.cache_prompt).toBe(false);
  });

  it('fails closed on an invalid report', () => {
    const report = buildEvalReport({
      provenance: PROVENANCE,
      evaluations: [evaluation()],
      comparisonSummaryPath: 'docs/reports/comparison-summary.md',
    });
    const broken = { ...report, pokedex_rl_sha256: undefined };
    const schema = JSON.parse(
      readFileSync(join(repoRoot, 'contracts', 'schemas', 'eval-report.schema.json'), 'utf8')
    ) as object;
    expect(validateEvalReportJson(broken, schema).ok).toBe(false);
  });

  it('builds exactly 7 category entries with counts, equivalence and failed ids', () => {
    const observations = [
      observation({ id: 'gold_001', category: 'direct' }),
      observation({
        id: 'gold_002',
        category: 'direct',
        taskA: taskA({ parseError: 'bad dsl' }),
      }),
      observation({ id: 'gold_003', category: 'out_of_scope_abstain', expectedStatus: 'abstain', abstainShortCircuit: true }),
      observation({
        id: 'gold_004',
        category: 'multi_constraint',
        judgeVerdict: { verdict: 'PASS', reason_code: 'OK', notes: '' },
        prose: 'ok prose',
      }),
    ];
    const breakdown = buildCategoryBreakdown(observations);
    expect(breakdown).toHaveLength(7);
    const direct = breakdown.find((entry) => entry.category === 'direct');
    expect(direct?.case_count).toBe(2);
    expect(direct?.failed_case_ids).toEqual(['gold_001', 'gold_002']);
    const abstain = breakdown.find((entry) => entry.category === 'out_of_scope_abstain');
    expect(abstain?.prose_semantic_faithfulness).toBeNull();
    expect(abstain?.graph_result_equivalence).toBe(1);
  });

  it('renders every metric row in the comparison summary', () => {
    const md = buildComparisonSummaryMarkdown([
      evaluation({ model_role: 'silly_brain' }),
      evaluation(),
    ]);
    for (const label of [
      'graph_result_equivalence',
      'prose_entity_hallucination_rate',
      'browser_wllama_parity',
      'peak_ram_mb',
    ]) {
      expect(md).toContain(label);
    }
    expect(md).toContain('silly_brain (Q4_K_M)');
    expect(md).toContain('brain_plus (Q4_K_M)');
  });

  it('emits failure traces only for failed cases', () => {
    const traces = buildFailureTraceLines([
      observation({ id: 'gold_001', category: 'direct' }),
      observation({ id: 'gold_002', category: 'direct', taskA: taskA({ parseError: 'bad dsl' }) }),
      observation({
        id: 'gold_003',
        category: 'multi_constraint',
        judgeVerdict: { verdict: 'FAIL', reason_code: 'ROLE_INVERSION', notes: 'swapped' },
        prose: 'Swapped donor and target.',
      }),
    ]);
    expect(traces.map((trace) => trace.id)).toEqual(['gold_001', 'gold_002', 'gold_003']);
    expect(traces.find((trace) => trace.id === 'gold_003')?.judge_verdict?.reason_code).toBe(
      'ROLE_INVERSION'
    );
  });

  it('formats eval ids and loads live contract provenance', () => {
    expect(makeEvalId(new Date('2026-12-10T18:00:00Z'), 'Brain Plus Q4_K_M')).toBe(
      'eval-20261210T180000Z-brain-plus-q4-k-m'
    );
    const provenance = loadContractProvenance(repoRoot);
    expect(provenance.contractVersion).toMatch(/^dsl-v1-[a-f0-9]{12}$/);
    expect(provenance.dslGbnfSha256).toHaveLength(64);
    expect(provenance.pokedexRlSha256).toHaveLength(64);
    expect(provenance.goldenSha256).toHaveLength(64);
  });
});
