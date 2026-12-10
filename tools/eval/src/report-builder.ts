/**
 * B05 D2 · Eval report builder, schema validator and Go/No-Go gate.
 *
 * Thresholds are transcribed verbatim from `docs/domains/eval-and-cli.md`
 * §3.2 (13-metric matrix) and §3.3 (promotion decision rules). The report is
 * validated against `contracts/schemas/eval-report.schema.json` (Draft
 * 2020-12) before it is ever written.
 *
 * Fail-closed rule (TECH-LEAD correction 8): when the browser `wllama` parity
 * gate (Metric #13, C08/C06b) has not been executed, the gate decision is
 * NO_GO — never a silent pass.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import type { AggregatedMetrics, CaseObservations } from './scorer-deterministic.ts';
import { graphResultEquivalence, scanProseHallucinations } from './scorer-deterministic.ts';
import type { KvCacheType } from './llama-client.ts';

export const EVAL_REPORT_SCHEMA_VERSION = '1.0.0';
export const EVAL_GOLDEN_PATH = 'contracts/golden-eval.jsonl';
export const EVAL_JUDGE_MODEL = 'gemma4';

/** Metric #13 result (`browser_wllama_parity`). */
export interface BrowserWllamaParityResult {
  executed: boolean;
  passed: boolean;
  cases_tested: number;
  ir_parity_rate: number;
  hangs: number;
}

/** The schema's full `metrics` object (AggregatedMetrics + runner-sourced fields). */
export interface EvalMetrics extends AggregatedMetrics {
  delta_vs_silly_brain_pp: number;
  peak_ram_mb: number;
  browser_wllama_parity: BrowserWllamaParityResult;
}

/** Go `Q4_K_M` (Desktop) thresholds — domain-eval-and-cli.md §3.2. */
export const Q4_K_M_THRESHOLDS = {
  gbnfFormatPassRateMin: 0.99,
  dslTokensMeanMax: 35,
  dslTokensP95Max: 60,
  dslExecutionSuccessRateMin: 0.98,
  exactIntentMatchMin: 0.96,
  graphResultEquivalenceMin: 0.88,
  graphResultEquivalenceNoGoFloor: 0.86,
  deltaVsSillyBrainPpMin: 25,
  constraintNegationSlotF1Min: 0.93,
  fieldSpuriousnessRateMax: 0.03,
  emptyResultHonestyRateMin: 0.92,
  abstentionPrecisionMin: 0.95,
  abstentionRecallMin: 0.9,
  proseEntityHallucinationRateMax: 0.02,
  proseSemanticFaithfulnessMin: 0.92,
  latencyE2eP95SecMax: 12,
  latencyTaskAP95SecMax: 1.5,
  peakRamMbMax: 1792,
  browserWllamaParity: { irParityRateMin: 1, hangsMax: 0, casesRequired: 20 },
} as const;

/** Go `Q3_K_M` (iOS) thresholds — domain-eval-and-cli.md §3.2. */
export const Q3_K_M_THRESHOLDS = {
  ...Q4_K_M_THRESHOLDS,
  dslExecutionSuccessRateMin: 0.96,
  exactIntentMatchMin: 0.93,
  graphResultEquivalenceMin: 0.82,
  graphResultEquivalenceNoGoFloor: 0.82,
  maxDropPpVsQ4Km: 6,
  constraintNegationSlotF1Min: 0.89,
  fieldSpuriousnessRateMax: 0.05,
  emptyResultHonestyRateMin: 0.88,
  abstentionPrecisionMin: 0.92,
  abstentionRecallMin: 0.86,
  proseEntityHallucinationRateMax: 0.04,
  proseSemanticFaithfulnessMin: 0.87,
  latencyE2eP95SecMax: 22,
} as const;

/** `Q4_K_S` eligibility margin vs `Q4_K_M` graph equivalence (§3.3). */
export const Q4_K_S_MAX_DROP_PP_VS_Q4KM = 1.5;

export type GateStatus = 'BASELINE_ONLY' | 'GO' | 'CONDITIONAL_GO' | 'WAIVED_GO' | 'HACKATHON_GO' | 'NO_GO';

export interface GateInput {
  role: 'silly_brain' | 'brain_plus';
  quant: 'Q4_K_M' | 'Q4_K_S' | 'Q3_K_M';
  metrics: EvalMetrics;
  sillyGraphResultEquivalence?: number | null;
  sillyEmptyResultHonestyRate?: number | null;
  sillyProseSemanticFaithfulness?: number | null;
  q4KmGraphResultEquivalence?: number | null;
  humanWaiver?: boolean;
  waiverReason?: string | null;
  /** Amended hackathon release (domain-eval-and-cli §3.3 HACKATHON_GO): ship undercompliant-but-better weights with recorded deficits. */
  hackathonGo?: boolean;
  /** Verified Graph-Eval improvement across the last two iterations (§3.3 Stop Rule). */
  plateauImprovementPp?: number | null;
  iosDeviceQaVerified?: boolean;
}

export interface GateDecision {
  status: GateStatus;
  promotable_to_r2: boolean;
  human_waiver: boolean;
  waiver_reason: string | null;
  ios_device_qa_verified: boolean;
  failed_thresholds: string[];
  notes: string;
}

export interface CategoryBreakdownEntry {
  category: string;
  case_count: number;
  graph_result_equivalence: number;
  prose_semantic_faithfulness: number | null;
  failed_case_ids: string[];
}

export interface EvalReportGoldenSet {
  path: typeof EVAL_GOLDEN_PATH;
  sha256: string;
  total_cases: number;
  judge_model: typeof EVAL_JUDGE_MODEL;
  inference_params: {
    temperature: 0;
    cache_prompt: false;
    enable_thinking: false;
    kv_cache_type: KvCacheType;
  };
}

export interface EvalReportEvaluation {
  model_role: 'silly_brain' | 'brain_plus';
  quant: 'Q4_K_M' | 'Q4_K_S' | 'Q3_K_M';
  artifact_filename: string;
  artifact_sha256: string;
  training_run_id: string | null;
  metrics: {
    gbnf_format_pass_rate: number;
    dsl_tokens_mean: number;
    dsl_tokens_p95: number;
    dsl_execution_success_rate: number;
    exact_intent_match: number;
    graph_result_equivalence: number;
    delta_vs_silly_brain_pp: number;
    constraint_negation_slot_f1: number;
    field_spuriousness_rate: number;
    empty_result_honesty_rate: number;
    abstention_precision: number;
    abstention_recall: number;
    prose_entity_hallucination_rate: number;
    prose_semantic_faithfulness: number;
    latency_e2e_p95_sec: number;
    latency_task_a_p95_sec: number;
    peak_ram_mb: number;
    browser_wllama_parity: BrowserWllamaParityResult;
  };
  category_breakdown: CategoryBreakdownEntry[];
  gate_decision: GateDecision;
  failed_cases_path: string;
}

/** Draft evaluation carrying the full internal metrics (diagnostics included). */
export interface EvalEvaluationDraft {
  model_role: 'silly_brain' | 'brain_plus';
  quant: 'Q4_K_M' | 'Q4_K_S' | 'Q3_K_M';
  artifact_filename: string;
  artifact_sha256: string;
  training_run_id: string | null;
  metrics: EvalMetrics;
  category_breakdown: CategoryBreakdownEntry[];
  gate_decision: GateDecision;
  failed_cases_path: string;
}

export interface EvalReport {
  schema_version: typeof EVAL_REPORT_SCHEMA_VERSION;
  eval_id: string;
  created_at: string;
  git_sha: string;
  contract_version: string;
  dsl_gbnf_sha256: string;
  pokedex_rl_sha256: string;
  golden_set: EvalReportGoldenSet;
  evaluations: EvalReportEvaluation[];
  comparison_summary_path: string;
}

export interface EvalProvenance {
  evalId: string;
  createdAt: string;
  gitSha: string;
  contractVersion: string;
  dslGbnfSha256: string;
  pokedexRlSha256: string;
  goldenSha256: string;
  goldenTotalCases: number;
  /** Carried from `loadContractProvenance`; defaults to q8_0. */
  kvCacheType?: KvCacheType;
}

// ---------------------------------------------------------------------------
// Provenance helpers
// ---------------------------------------------------------------------------

export function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

/** Resolves the current git HEAD sha (fail-closed, never an all-zero sha). */
export function resolveGitSha(repoRoot: string): string {
  const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (!/^[a-f0-9]{40}$/.test(sha)) {
    throw new Error(`Cannot resolve a valid git HEAD sha (got "${sha.slice(0, 64)}")`);
  }
  return sha;
}

export function findRepoRoot(startDir: string): string {
  let current = startDir;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(current, 'contracts', 'prompts.json'))) return current;
    const parent = join(current, '..');
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`Cannot locate repository root from ${startDir}`);
}

/**
 * Loads contract provenance and cross-checks that the recomputed
 * `contracts/dsl.gbnf` SHA-256 matches the frozen hash in
 * `contracts/prompts.json` (fail-closed on stale contracts).
 */
export function loadContractProvenance(
  repoRoot: string,
  options: { goldenPath?: string; kvCacheType?: KvCacheType } = {}
): {
  contractVersion: string;
  dslGbnfSha256: string;
  pokedexRlSha256: string;
  goldenSha256: string;
  kvCacheType: KvCacheType;
} {
  const prompts = JSON.parse(
    readFileSync(join(repoRoot, 'contracts', 'prompts.json'), 'utf8')
  ) as { contract_version?: string; dsl_gbnf_sha256?: string };
  if (typeof prompts.contract_version !== 'string' || typeof prompts.dsl_gbnf_sha256 !== 'string') {
    throw new Error('contracts/prompts.json is missing contract_version/dsl_gbnf_sha256');
  }
  const dslGbnfSha256 = sha256File(join(repoRoot, 'contracts', 'dsl.gbnf'));
  if (dslGbnfSha256 !== prompts.dsl_gbnf_sha256) {
    throw new Error(
      `dsl.gbnf SHA mismatch: recomputed ${dslGbnfSha256}, frozen ${prompts.dsl_gbnf_sha256}`
    );
  }
  return {
    contractVersion: prompts.contract_version,
    dslGbnfSha256,
    pokedexRlSha256: sha256File(join(repoRoot, 'data', 'pokedex.rl')),
    goldenSha256: sha256File(join(repoRoot, options.goldenPath ?? EVAL_GOLDEN_PATH)),
    kvCacheType: options.kvCacheType ?? 'q8_0',
  };
}

export function makeEvalId(now: Date, slug: string): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  // eval-<YYYYMMDD>T<HHMMSS>Z-<slug>
  const safeSlug = slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'run';
  return `eval-${stamp}-${safeSlug}`;
}

// ---------------------------------------------------------------------------
// Go / No-Go gate (§3.2 thresholds + §3.3 decision rules)
// ---------------------------------------------------------------------------

type ThresholdCheck = { name: string; failed: string | null; hard: boolean };

function num(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
}

function minCheck(name: string, value: number, min: number, hard: boolean): ThresholdCheck {
  const failed = value < min ? `${name} ${num(value)} < min ${num(min)}` : null;
  return { name, failed, hard };
}

function maxCheck(name: string, value: number, max: number, hard: boolean): ThresholdCheck {
  const failed = value > max ? `${name} ${num(value)} > max ${num(max)}` : null;
  return { name, failed, hard };
}

function parityCheck(metrics: EvalMetrics, hard: boolean): ThresholdCheck {
  const parity = metrics.browser_wllama_parity;
  const thresholds = Q4_K_M_THRESHOLDS.browserWllamaParity;
  let failure: string | null = null;
  if (!parity.executed) failure = 'browser_wllama_parity not executed (Metric #13 unavailable)';
  else if (!parity.passed || parity.hangs > thresholds.hangsMax) {
    failure = `browser_wllama_parity passed=${parity.passed} hangs=${parity.hangs}`;
  } else if (
    parity.ir_parity_rate < thresholds.irParityRateMin ||
    parity.cases_tested < thresholds.casesRequired
  ) {
    failure = `browser_wllama_parity ir_parity_rate=${num(parity.ir_parity_rate)} cases=${parity.cases_tested}`;
  }
  return { name: 'browser_wllama_parity', failed: failure, hard };
}

function thresholdChecks(metrics: EvalMetrics, quant: 'Q4_K_M' | 'Q4_K_S' | 'Q3_K_M'): {
  checks: ThresholdCheck[];
} {
  const t = quant === 'Q3_K_M' ? Q3_K_M_THRESHOLDS : Q4_K_M_THRESHOLDS;
  return {
    checks: [
      minCheck('gbnf_format_pass_rate', metrics.gbnf_format_pass_rate, t.gbnfFormatPassRateMin, true),
      { name: 'dsl_tokens_mean', failed: metrics.dsl_tokens_mean > t.dslTokensMeanMax ? `dsl_tokens_mean ${num(metrics.dsl_tokens_mean)} > max ${t.dslTokensMeanMax}` : null, hard: false },
      { name: 'dsl_tokens_p95', failed: metrics.dsl_tokens_p95 > t.dslTokensP95Max ? `dsl_tokens_p95 ${num(metrics.dsl_tokens_p95)} > max ${t.dslTokensP95Max}` : null, hard: false },
      minCheck('dsl_execution_success_rate', metrics.dsl_execution_success_rate, t.dslExecutionSuccessRateMin, true),
      minCheck('exact_intent_match', metrics.exact_intent_match, t.exactIntentMatchMin, false),
      minCheck('graph_result_equivalence', metrics.graph_result_equivalence, t.graphResultEquivalenceMin, false),
      minCheck('graph_result_equivalence_nogo_floor', metrics.graph_result_equivalence, t.graphResultEquivalenceNoGoFloor, true),
      minCheck('constraint_negation_slot_f1', metrics.constraint_negation_slot_f1, t.constraintNegationSlotF1Min, false),
      maxCheck('field_spuriousness_rate', metrics.field_spuriousness_rate, t.fieldSpuriousnessRateMax, false),
      minCheck('empty_result_honesty_rate', metrics.empty_result_honesty_rate, t.emptyResultHonestyRateMin, false),
      minCheck('abstention_precision', metrics.abstention_precision, t.abstentionPrecisionMin, false),
      minCheck('abstention_recall', metrics.abstention_recall, t.abstentionRecallMin, false),
      maxCheck('prose_entity_hallucination_rate', metrics.prose_entity_hallucination_rate, t.proseEntityHallucinationRateMax, true),
      minCheck('prose_semantic_faithfulness', metrics.prose_semantic_faithfulness, t.proseSemanticFaithfulnessMin, false),
      maxCheck('latency_e2e_p95_sec', metrics.latency_e2e_p95_sec, t.latencyE2eP95SecMax, true),
      maxCheck('latency_task_a_p95_sec', metrics.latency_task_a_p95_sec, t.latencyTaskAP95SecMax, true),
      maxCheck('peak_ram_mb', metrics.peak_ram_mb, t.peakRamMbMax, true),
      parityCheck(metrics, true),
    ],
  };
}

/** Evaluates the Go/No-Go decision for one evaluated model (§3.3). */
export function evaluateGateDecision(input: GateInput): GateDecision {
  if (input.role === 'silly_brain') {
    return {
      status: 'BASELINE_ONLY',
      promotable_to_r2: false,
      human_waiver: false,
      waiver_reason: null,
      ios_device_qa_verified: false,
      failed_thresholds: [],
      notes: 'Silly Brain baseline: evaluated for delta comparison only (BASELINE_ONLY per schema allOf).',
    };
  }

  const { checks } = thresholdChecks(input.metrics, input.quant);
  const t = input.quant === 'Q3_K_M' ? Q3_K_M_THRESHOLDS : Q4_K_M_THRESHOLDS;
  const failures: string[] = [];
  let hardFailed = false;
  for (const check of checks) {
    if (check.failed === null) continue;
    failures.push(check.failed);
    if (check.hard) hardFailed = true;
  }

  // Cross-model comparisons (fail-closed on missing baselines).
  let delta = input.metrics.delta_vs_silly_brain_pp;
  if (
    input.sillyGraphResultEquivalence === null ||
    input.sillyGraphResultEquivalence === undefined
  ) {
    delta = Number.NEGATIVE_INFINITY;
  } else {
    delta = Number((((input.metrics.graph_result_equivalence - input.sillyGraphResultEquivalence) * 100)).toFixed(4));
  }
  if (delta < t.deltaVsSillyBrainPpMin) {
    failures.push(
      Number.isFinite(delta)
        ? `delta_vs_silly_brain_pp ${num(delta)} < min ${t.deltaVsSillyBrainPpMin}`
        : 'delta_vs_silly_brain_pp: silly_brain baseline missing'
    );
  }

  if (input.quant === 'Q3_K_M') {
    if (input.q4KmGraphResultEquivalence === null || input.q4KmGraphResultEquivalence === undefined) {
      failures.push('q3_k_m_max_drop_vs_q4km: Q4_K_M baseline missing (q4_k_m baseline required)');
    } else {
      const dropPp = Number(
        ((input.q4KmGraphResultEquivalence - input.metrics.graph_result_equivalence) * 100).toFixed(4)
      );
      if (dropPp > Q3_K_M_THRESHOLDS.maxDropPpVsQ4Km) {
        failures.push(`q3_k_m_max_drop ${num(dropPp)}pp > max ${Q3_K_M_THRESHOLDS.maxDropPpVsQ4Km}pp vs Q4_K_M`);
      }
    }
    if (input.iosDeviceQaVerified !== true) {
      failures.push('ios_device_qa_verified false (B12 QA-05 physical iPhone verification required)');
    }
  }

  if (input.quant === 'Q4_K_S') {
    if (input.q4KmGraphResultEquivalence === null || input.q4KmGraphResultEquivalence === undefined) {
      failures.push('q4_k_s_within_1.5pp: Q4_K_M baseline missing (q4_k_m baseline required)');
    } else {
      const dropPp = Number(
        ((input.q4KmGraphResultEquivalence - input.metrics.graph_result_equivalence) * 100).toFixed(4)
      );
      if (dropPp > Q4_K_S_MAX_DROP_PP_VS_Q4KM) {
        failures.push(`q4_k_s_within_1.5pp ${num(dropPp)}pp > max ${Q4_K_S_MAX_DROP_PP_VS_Q4KM}pp vs Q4_K_M`);
      }
    }
  }

  // Hard gate summary (safety/runtime): gbnf, execution, hallucination,
  // latency, RAM, wllama parity, GRE floor.
  const hardFailures = failures.filter((f) =>
    /^(gbnf_format_pass_rate|dsl_execution_success_rate|prose_entity_hallucination_rate|latency_|peak_ram_mb|browser_wllama_parity|graph_result_equivalence_nogo_floor)/.test(f)
  );
  hardFailed = hardFailed || hardFailures.length > 0;

  const beatsSilly = delta > 0;

  const decision = (
    status: GateStatus,
    promotable: boolean,
    notes: string
  ): GateDecision => ({
    status,
    promotable_to_r2: promotable,
    human_waiver: input.humanWaiver === true,
    waiver_reason: input.waiverReason ?? null,
    ios_device_qa_verified: input.iosDeviceQaVerified === true,
    failed_thresholds: failures,
    notes,
  });

  if (hardFailed) {
    // Amended hackathon release (HACKATHON_GO, domain-eval-and-cli §3.3, added
    // 2026-12-10): distinct from WAIVED_GO — it never rewrites the thresholds
    // and never hides the deficit. It is only legal when the human lead
    // explicitly accepts shipping a checkpoint that beats Silly Brain while
    // hard safety/runtime gates remain failed. The failing thresholds stay in
    // `failed_thresholds[]` (schema allOf enforces minItems: 1).
    if (input.hackathonGo === true && input.humanWaiver === true && input.quant === 'Q4_K_M') {
      const reason = input.waiverReason ?? '';
      if (reason.trim().length >= 5 && beatsSilly && failures.length > 0) {
        return decision(
          'HACKATHON_GO',
          true,
          `HACKATHON_GO authorized by the human lead (amended domain §3.3): shipping undercompliant-but-better weights for the hackathon deadline. Accepted deficits: ${failures.join('; ')}. Waiver: ${reason.trim()} UI/README disclaimers mandatory.`
        );
      }
      return decision(
        'NO_GO',
        false,
        'HACKATHON_GO requires: Q4_K_M only, a human waiver reason (>= 5 chars), beating Silly Brain, and non-empty failed thresholds.'
      );
    }
    return decision(
      'NO_GO',
      false,
      'Hard safety/runtime gate failed; R2 promotion blocked (domain §3.3 NO_GO).'
    );
  }

  // Human waiver path (§3.3 WAIVED_GO): Q4_K_M only, hard gates already proven
  // to pass, must beat Silly Brain, and requires an explicit human reason.
  if (input.humanWaiver === true) {
    const reason = input.waiverReason ?? '';
    if (input.quant !== 'Q4_K_M') {
      return decision(
        'NO_GO',
        false,
        'WAIVED_GO permits promotable_to_r2 for Q4_K_M only (schema allOf).'
      );
    }
    if (reason.trim().length < 5 || !beatsSilly) {
      return decision(
        'NO_GO',
        false,
        'WAIVED_GO requires a human waiver reason and beating Silly Brain.'
      );
    }
    if (
      input.plateauImprovementPp === null ||
      input.plateauImprovementPp === undefined ||
      input.plateauImprovementPp >= 1.5
    ) {
      return decision(
        'NO_GO',
        false,
        'WAIVED_GO requires verified plateau evidence: two consecutive iterations improving Graph Result Equivalence by < 1.5 pp (domain §3.3).'
      );
    }
    return decision(
      'WAIVED_GO',
      true,
      `WAIVED_GO authorized by the human lead. Waiver: ${reason.trim()}`
    );
  }

  const clearGains =
    typeof input.sillyEmptyResultHonestyRate === 'number' &&
    typeof input.sillyProseSemanticFaithfulness === 'number' &&
    input.sillyEmptyResultHonestyRate < input.metrics.empty_result_honesty_rate &&
    input.sillyProseSemanticFaithfulness < input.metrics.prose_semantic_faithfulness;

  if (failures.length === 0 && clearGains) {
    return decision(
      'GO',
      true,
      'All 13 metric thresholds met; decisive improvement over Silly Brain.'
    );
  }

  // CONDITIONAL_GO: at most ONE non-critical metric trailing its target by
  // <= 2pp (rates) / <= 2 (token counts). The primary graph_result_equivalence
  // metric is deliberately NOT non-critical.
  const trailing: string[] = [];
  const rateTrailing = (name: string, value: number, min: number): void => {
    if (value < min && min - value <= 0.02) trailing.push(name);
  };
  rateTrailing('exact_intent_match', input.metrics.exact_intent_match, t.exactIntentMatchMin);
  rateTrailing('constraint_negation_slot_f1', input.metrics.constraint_negation_slot_f1, t.constraintNegationSlotF1Min);
  rateTrailing('empty_result_honesty_rate', input.metrics.empty_result_honesty_rate, t.emptyResultHonestyRateMin);
  rateTrailing('abstention_precision', input.metrics.abstention_precision, t.abstentionPrecisionMin);
  rateTrailing('abstention_recall', input.metrics.abstention_recall, t.abstentionRecallMin);
  rateTrailing('prose_semantic_faithfulness', input.metrics.prose_semantic_faithfulness, t.proseSemanticFaithfulnessMin);
  if (
    input.metrics.field_spuriousness_rate > t.fieldSpuriousnessRateMax &&
    input.metrics.field_spuriousness_rate - t.fieldSpuriousnessRateMax <= 0.02
  ) {
    trailing.push('field_spuriousness_rate');
  }
  if (input.metrics.dsl_tokens_mean > t.dslTokensMeanMax && input.metrics.dsl_tokens_mean - t.dslTokensMeanMax <= 2) {
    trailing.push('dsl_tokens_mean');
  }
  if (input.metrics.dsl_tokens_p95 > t.dslTokensP95Max && input.metrics.dsl_tokens_p95 - t.dslTokensP95Max <= 2) {
    trailing.push('dsl_tokens_p95');
  }
  const failureTokens = failures.map((failure) => failure.split(' ')[0] ?? '');
  if (failureTokens.length === 1 && trailing.includes(failureTokens[0] ?? '') && clearGains) {
    const metric = failureTokens[0] ?? 'metric';
    return decision(
      'CONDITIONAL_GO',
      true,
      `CONDITIONAL_GO: ${metric} trails target by <= 2pp; logged for an optional targeted patch (domain §3.3).`
    );
  }

  return decision(
    'NO_GO',
    false,
    'Go/No-Go thresholds not met (domain §3.3); R2 promotion blocked.'
  );
}

// ---------------------------------------------------------------------------
// Category breakdown + report assembly
// ---------------------------------------------------------------------------

const ALL_CATEGORIES = [
  'direct',
  'multi_constraint',
  'colloquial_slang',
  'impossible_empty',
  'out_of_scope_abstain',
  'multi_hop_hard',
  'in_domain_utility',
] as const;

function caseFailed(obs: CaseObservations): boolean {
  if (obs.goldSolveError !== null) return true;
  if (obs.taskA === null || obs.taskA.parseError !== null) return true;
  if (!obs.abstainShortCircuit && obs.executionError !== null) return true;
  if (obs.judgeVerdict?.verdict === 'FAIL') return true;
  if (obs.judgeVerdict === null && obs.prose !== null) return true; // judged coverage gap
  // A wrong family set / Top-1 signature is a failure even without a typed error.
  if (!graphResultEquivalence(obs)) return true;
  return false;
}

/** Builds the exactly-7-item `category_breakdown` required by the schema. */
export function buildCategoryBreakdown(
  observations: readonly CaseObservations[]
): CategoryBreakdownEntry[] {
  return ALL_CATEGORIES.map((category) => {
    const cases = observations.filter((o) => o.category === category);
    const equivalent = cases.filter((o) => graphResultEquivalence(o)).length;
    const judged = cases.filter((o) => o.judgeVerdict !== null);
    const judgedPasses = judged.filter((o) => o.judgeVerdict?.verdict === 'PASS').length;
    return {
      category,
      case_count: cases.length,
      graph_result_equivalence: cases.length === 0 ? 0 : equivalent / cases.length,
      prose_semantic_faithfulness: category === 'out_of_scope_abstain' ? null : judged.length === 0 ? 0 : judgedPasses / judged.length,
      failed_case_ids: cases.filter((o) => caseFailed(o)).map((o) => o.id),
    };
  });
}

function toSchemaMetrics(metrics: EvalMetrics): EvalReportEvaluation['metrics'] {
  const { judged_case_count, prose_case_count, ...schemaMetrics } = metrics;
  void judged_case_count;
  void prose_case_count;
  return schemaMetrics;
}

export function buildEvalReport(input: {
  provenance: EvalProvenance;
  evaluations: EvalEvaluationDraft[];
  comparisonSummaryPath: string;
}): EvalReport {
  return {
    schema_version: EVAL_REPORT_SCHEMA_VERSION,
    eval_id: input.provenance.evalId,
    created_at: input.provenance.createdAt,
    git_sha: input.provenance.gitSha,
    contract_version: input.provenance.contractVersion,
    dsl_gbnf_sha256: input.provenance.dslGbnfSha256,
    pokedex_rl_sha256: input.provenance.pokedexRlSha256,
    golden_set: {
      path: EVAL_GOLDEN_PATH,
      sha256: input.provenance.goldenSha256,
      total_cases: input.provenance.goldenTotalCases,
      judge_model: EVAL_JUDGE_MODEL,
      inference_params: {
        temperature: 0,
        cache_prompt: false,
        enable_thinking: false,
        kv_cache_type: input.provenance.kvCacheType ?? 'q8_0',
      },
    },
    evaluations: input.evaluations.map((evaluation) => ({
      ...evaluation,
      metrics: toSchemaMetrics(evaluation.metrics),
    })),
    comparison_summary_path: input.comparisonSummaryPath,
  };
}

const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Validates a report against the Draft 2020-12 schema (fail-closed). */
export function validateEvalReportJson(
  report: unknown,
  schema: object
): { ok: boolean; errors: string[] } {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addFormat('date-time', DATE_TIME_RE);
  const validate = ajv.compile(schema);
  const ok = validate(report) as boolean;
  const errors = (validate.errors ?? []).map(
    (issue) => `${issue.instancePath || '/'} ${issue.message ?? 'invalid'}`
  );
  return { ok, errors };
}

// ---------------------------------------------------------------------------
// D6 artifacts: comparison summary + failure traces
// ---------------------------------------------------------------------------

const SUMMARY_METRICS: ReadonlyArray<{ label: string; pick: (m: EvalReportEvaluation['metrics']) => string }> = [
  { label: 'gbnf_format_pass_rate', pick: (m) => num(m.gbnf_format_pass_rate) },
  { label: 'dsl_tokens_mean', pick: (m) => num(m.dsl_tokens_mean) },
  { label: 'dsl_tokens_p95', pick: (m) => num(m.dsl_tokens_p95) },
  { label: 'dsl_execution_success_rate', pick: (m) => num(m.dsl_execution_success_rate) },
  { label: 'exact_intent_match', pick: (m) => num(m.exact_intent_match) },
  { label: 'graph_result_equivalence', pick: (m) => num(m.graph_result_equivalence) },
  { label: 'delta_vs_silly_brain_pp', pick: (m) => num(m.delta_vs_silly_brain_pp) },
  { label: 'constraint_negation_slot_f1', pick: (m) => num(m.constraint_negation_slot_f1) },
  { label: 'field_spuriousness_rate', pick: (m) => num(m.field_spuriousness_rate) },
  { label: 'empty_result_honesty_rate', pick: (m) => num(m.empty_result_honesty_rate) },
  { label: 'abstention_precision', pick: (m) => num(m.abstention_precision) },
  { label: 'abstention_recall', pick: (m) => num(m.abstention_recall) },
  { label: 'prose_entity_hallucination_rate', pick: (m) => num(m.prose_entity_hallucination_rate) },
  { label: 'prose_semantic_faithfulness', pick: (m) => num(m.prose_semantic_faithfulness) },
  { label: 'latency_e2e_p95_sec', pick: (m) => num(m.latency_e2e_p95_sec) },
  { label: 'latency_task_a_p95_sec', pick: (m) => num(m.latency_task_a_p95_sec) },
  { label: 'peak_ram_mb', pick: (m) => num(m.peak_ram_mb) },
  {
    label: 'browser_wllama_parity',
    pick: (m) =>
      `${m.browser_wllama_parity.executed ? 'executed' : 'blocked'} parity=${num(m.browser_wllama_parity.ir_parity_rate)} hangs=${m.browser_wllama_parity.hangs}`,
  },
];

/** Side-by-side Silly Brain vs Brain Plus table for `docs/reports/comparison-summary.md`. */
export function buildComparisonSummaryMarkdown(evaluations: EvalReportEvaluation[]): string {
  const header = ['| Metric', ...evaluations.map((e) => `${e.model_role} (${e.quant}) |`)].join(' ');
  const divider = `|${Array.from({ length: evaluations.length + 1 }, () => ' :--- |').join('')}`;
  const rows = SUMMARY_METRICS.map((metric) => {
    const cells = evaluations.map((e) => ` ${metric.pick(e.metrics)} |`).join('');
    return `| ${metric.label} |${cells}`;
  });
  const gates = evaluations
    .map((e) => `**${e.model_role} (${e.quant})**: ${e.gate_decision.status} (promotable_to_r2=${e.gate_decision.promotable_to_r2})`)
    .join(' · ');
  return [
    '# Silly Brain vs Brain Plus — 13-metric Go/No-Go comparison',
    '',
    `Gate decisions: ${gates}`,
    '',
    header,
    divider,
    ...rows,
    '',
  ].join('\n');
}

export interface FailureTraceLine {
  id: string;
  category: string;
  expected_intent: string;
  expected_status: string;
  predicted_intent: string | null;
  parse_error: string | null;
  execution_error: string | null;
  gold_solve_error: string | null;
  judge_verdict: JudgeLike | null;
  hallucinated_entities: string[];
}

interface JudgeLike {
  verdict: string;
  reason_code: string;
  notes: string;
}

/** Per-case failure audit trace (`docs/reports/failures-<role>-<quant>.jsonl`). */
export function buildFailureTraceLines(
  observations: readonly CaseObservations[]
): FailureTraceLine[] {
  return observations
    .filter((o) => caseFailed(o) || o.goldSolveError !== null)
    .map((o) => ({
      id: o.id,
      category: o.category,
      expected_intent: o.expectedIntent,
      expected_status: o.expectedStatus,
      predicted_intent: o.predictedIntent,
      parse_error: o.taskA?.parseError ?? null,
      execution_error: o.executionError,
      gold_solve_error: o.goldSolveError,
      judge_verdict: o.judgeVerdict ? { ...o.judgeVerdict } : null,
      hallucinated_entities: o.prose
        ? scanProseHallucinations(o.prose, o.userQuery, o.payload, o.payloadBlock).hallucinated
        : [],
    }));
}
