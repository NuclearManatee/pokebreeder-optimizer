/**
 * B05 D2 · Deterministic scorers for the 13-metric Go/No-Go matrix.
 *
 * Normative source: `docs/domains/eval-and-cli.md` §2.2 (signature formats),
 * §3.1 (per-case flow) and §3.2 (metric definitions). Every metric below is
 * computed with TypeScript + `packages/core` + `data/pokedex.rl` only — zero
 * judge/API cost. The gemma4 judge only contributes Metric #11
 * (`prose_semantic_faithfulness`).
 *
 * Fail-closed policy: a metric that cannot be computed (no Task A output, no
 * judged cases, no gold-empty subset) aggregates to `0`, which fails its
 * Go/No-Go threshold instead of silently passing.
 */
import { DEFAULT_SETTINGS, computeTop1Signature, type BrainTop1Payload, type BreederQueryIR, type QueryIntent, type SessionSettings, type SolveResponse } from '@pokebreeder/core';
import { findCatalogEntitiesInProse } from '../../synth/src/apigen/stage1-format.ts';
import type { JudgeVerdict } from './judge-gemma4.ts';

export type ExpectedStatus = 'ok' | 'empty' | 'abstain';

export interface CaseTaskAObservation {
  /** Raw model output under GBNF. */
  raw: string;
  /** Model tokenizer count reported by llama-server (`tokens_predicted`). */
  tokensPredicted: number;
  latencyMs: number;
  parseError: string | null;
  predictedIr: BreederQueryIR | null;
}

/** Per-case observations assembled by `eval-runner.ts` (mocked or live). */
export interface CaseObservations {
  id: string;
  category: string;
  userQuery: string;
  expectedIntent: QueryIntent;
  expectedStatus: ExpectedStatus;
  expectedSignature: string | null;
  expectedTotalSolutions: number;
  goldIr: BreederQueryIR;
  /** Gold DSL solved on `data/pokedex.rl` (null on solver failure). */
  goldSolve: SolveResponse | null;
  goldSolveError: string | null;
  taskA: CaseTaskAObservation | null;
  predictedIntent: QueryIntent | null;
  predictedSolve: SolveResponse | null;
  executionError: string | null;
  abstainShortCircuit: boolean;
  payload: BrainTop1Payload | null;
  payloadBlock: string | null;
  prose: string | null;
  judgeVerdict: JudgeVerdict | null;
  e2eLatencyMs: number;
}

export interface HallucinationScan {
  /** All catalog entities present in prose but absent from payload + query. */
  hallucinated: string[];
  /** Subset that are Pokemon entities (invented donors; fatal on empty). */
  inventedDonors: string[];
}

export interface AggregatedMetrics {
  gbnf_format_pass_rate: number;
  dsl_tokens_mean: number;
  dsl_tokens_p95: number;
  dsl_execution_success_rate: number;
  exact_intent_match: number;
  graph_result_equivalence: number;
  constraint_negation_slot_f1: number;
  field_spuriousness_rate: number;
  empty_result_honesty_rate: number;
  abstention_precision: number;
  abstention_recall: number;
  prose_entity_hallucination_rate: number;
  prose_semantic_faithfulness: number;
  /** Diagnostics only (never written into the schema's `metrics` object). */
  judged_case_count: number;
  prose_case_count: number;
  latency_e2e_p95_sec: number;
  latency_task_a_p95_sec: number;
}

/**
 * Graph Result Equivalence per case (domain §2.2): BOTH deduplicated
 * family-set equality AND exact `expected_top1_signature` match; empty/abstain
 * cases must match on status.
 */
export function graphResultEquivalence(obs: CaseObservations): boolean {
  if (obs.expectedStatus === 'abstain') return obs.abstainShortCircuit;
  if (obs.goldSolveError !== null || obs.goldSolve === null) return false;
  if (obs.predictedSolve === null) return false;
  if (obs.predictedSolve.status !== obs.goldSolve.status) return false;
  if (obs.goldSolve.status === 'empty') return true;
  return (
    computeTop1Signature(obs.predictedSolve) === obs.expectedSignature &&
    familySetEquals(obs.predictedSolve, obs.goldSolve)
  );
}

/** Deduplicated family-set equality via the solver's `dedupKey` sets. */
export function familySetEquals(a: SolveResponse, b: SolveResponse): boolean {
  const keySet = (solve: SolveResponse): Set<string> =>
    new Set(solve.solutions.map((solution) => solution.dedupKey));
  const aKeys = keySet(a);
  const bKeys = keySet(b);
  if (aKeys.size !== bKeys.size) return false;
  for (const key of aKeys) if (!bKeys.has(key)) return false;
  return true;
}

const POLICY_KEYS = ['allowMirrorHerb', 'allowDitto', 'forbidTrade', 'forbidEvoItems'] as const;
type PolicyKey = (typeof POLICY_KEYS)[number];

/**
 * Slot-level representation of a predicted/gold IR. Only slots that deviate
 * from `DEFAULT_SETTINGS` (explicit DSL line or Settings override) count as
 * populated; inherited defaults are not slots.
 */
export function constraintSlotsOf(ir: BreederQueryIR): Map<string, Set<string>> {
  const slots = new Map<string, Set<string>>();
  const add = (slot: string, value: string): void => {
    const set = slots.get(slot) ?? new Set<string>();
    set.add(value);
    slots.set(slot, set);
  };

  for (const key of POLICY_KEYS) {
    if (ir.constraints[key] !== DEFAULT_SETTINGS[key]) {
      add(key, String(ir.constraints[key]));
    }
  }
  if (ir.constraints.excludedFamilies.length > 0) {
    add('excluded_families', ir.constraints.excludedFamilies.join('|'));
  }
  const ability = ir.entities.ability;
  if (ability) {
    add('ability', ability.kind === 'hidden' ? 'hidden' : `named:${ability.slug}`);
  }
  if (ir.entities.nature) add('nature', ir.entities.nature);
  if (ir.entities.natureUp) add('nature_up', ir.entities.natureUp);
  if (ir.entities.natureDown) add('nature_down', ir.entities.natureDown);
  return slots;
}

/**
 * Constraint & Negation Slot F1 (Metric #6): F1 over the union of gold and
 * predicted `slot=value` pairs for a single case.
 */
export function constraintSlotF1(
  gold: BreederQueryIR,
  predicted: BreederQueryIR | null
): number {
  if (predicted === null) return 0;
  const goldSlots = constraintSlotsOf(gold);
  const predictedSlots = constraintSlotsOf(predicted);
  const keys = new Set([...goldSlots.keys(), ...predictedSlots.keys()]);
  let intersection = 0;
  let goldCount = 0;
  let predictedCount = 0;
  for (const key of keys) {
    const g = goldSlots.get(key);
    const p = predictedSlots.get(key);
    if (g) goldCount += g.size;
    if (p) predictedCount += p.size;
    if (g && p) {
      for (const value of g) if (p.has(value)) intersection += 1;
    }
  }
  if (goldCount + predictedCount === 0) return 1;
  return (2 * intersection) / (goldCount + predictedCount);
}

/**
 * Field Spuriousness (Metric #7) per case: the predicted IR populated an
 * optional constraint slot the gold query never requested (not via DSL line
 * and not via a non-default Settings override).
 */
export function fieldSpuriousness(
  gold: BreederQueryIR,
  predicted: BreederQueryIR | null
): boolean {
  if (predicted === null) return false;
  for (const key of POLICY_KEYS) {
    const requested =
      gold.constraints[key] !== DEFAULT_SETTINGS[key] || gold.overrides[key] !== undefined;
    if (requested) continue;
    if (predicted.constraints[key] !== DEFAULT_SETTINGS[key]) return true;
  }
  const requestedFamilies = gold.constraints.excludedFamilies.length > 0;
  if (!requestedFamilies && predicted.constraints.excludedFamilies.length > 0) return true;
  return false;
}

/**
 * Empty-Result `[]` Honesty (Metric #8) per case; null outside the gold-empty
 * subset. Honest when the predicted DSL keeps ALL gold constraints, the
 * payload reports zero routes, and the prose invents no donor workaround.
 */
export function emptyResultHonesty(obs: CaseObservations): boolean | null {
  if (obs.expectedStatus !== 'empty') return null;
  if (obs.predictedSolve === null && obs.executionError === null) return false;
  if (obs.predictedSolve !== null && obs.predictedSolve.status !== 'empty') return false;

  const constraintsPreserved =
    obs.taskA?.predictedIr !== undefined &&
    obs.taskA?.predictedIr !== null &&
    constraintsEqual(obs.taskA.predictedIr, obs.goldIr);
  const payloadHonest = obs.payload !== null && obs.payload.status === 'empty' && obs.payload.top_solution === null;
  if (!constraintsPreserved || !payloadHonest) return false;
  if (obs.prose === null || obs.prose.trim().length === 0) return false;

  const scan = scanProseHallucinations(obs.prose, obs.userQuery, obs.payload, obs.payloadBlock);
  if (scan.inventedDonors.length > 0) return false;
  if (obs.judgeVerdict?.reason_code === 'EMPTY_HALLUCINATION') return false;
  return true;
}

function constraintsEqual(a: BreederQueryIR, b: BreederQueryIR): boolean {
  if (a.constraints.allowMirrorHerb !== b.constraints.allowMirrorHerb) return false;
  if (a.constraints.allowDitto !== b.constraints.allowDitto) return false;
  if (a.constraints.forbidTrade !== b.constraints.forbidTrade) return false;
  if (a.constraints.forbidEvoItems !== b.constraints.forbidEvoItems) return false;
  if (a.constraints.maxHops !== b.constraints.maxHops) return false;
  const fa = [...a.constraints.excludedFamilies].sort().join(',');
  const fb = [...b.constraints.excludedFamilies].sort().join(',');
  return fa === fb;
}

/**
 * Prose Entity Hallucination scan (Metric #10, deterministic, $0): reuses the
 * exact catalog-entity extractor from `tools/synth` Stage 1 so eval and synth
 * share one grounding implementation (B05-M7).
 */
export function scanProseHallucinations(
  prose: string,
  userQuery: string,
  payload: BrainTop1Payload | null,
  payloadBlock: string | null
): HallucinationScan {
  const allowed = new Set<string>([
    ...findCatalogEntitiesInProse(userQuery, { caseInsensitiveAll: true }),
    ...findCatalogEntitiesInProse(payloadBlock ?? '', { caseInsensitiveAll: true }),
    ...(payload ? findCatalogEntitiesInProse(JSON.stringify(payload), { caseInsensitiveAll: true }) : []),
  ]);
  const found = findCatalogEntitiesInProse(prose);
  const hallucinated: string[] = [];
  const inventedDonors: string[] = [];
  for (const entity of found) {
    if (allowed.has(entity)) continue;
    hallucinated.push(entity);
    if (entity.startsWith('pokemon:')) inventedDonors.push(entity);
  }
  return { hallucinated, inventedDonors };
}

/** Nearest-rank p95 over a numeric sample. */
export function p95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil(0.95 * sorted.length) - 1;
  return sorted[Math.min(Math.max(index, 0), sorted.length - 1)] ?? 0;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

/**
 * Abstention Precision / Recall (Metric #9): binary confusion over
 * in-scope vs out-of-scope (including near-boundary) golden cases.
 */
export function abstentionConfusion(observations: readonly CaseObservations[]): {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
} {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const obs of observations) {
    const predictedAbstain = obs.abstainShortCircuit || obs.predictedIntent === 'abstain';
    if (obs.expectedIntent === 'abstain' && predictedAbstain) tp += 1;
    else if (obs.expectedIntent !== 'abstain' && predictedAbstain) fp += 1;
    else if (obs.expectedIntent === 'abstain' && !predictedAbstain) fn += 1;
  }
  return {
    tp,
    fp,
    fn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
  };
}

/**
 * Aggregates all deterministic metrics (Metrics #1–#10 plus latency stats of
 * #12) from per-case observations. Judge-dependent metrics fail closed to 0
 * when no verdicts exist.
 */
export function aggregateMetrics(observations: readonly CaseObservations[]): AggregatedMetrics {
  const gbnfPasses = observations.filter((o) => o.taskA !== null && o.taskA.parseError === null).length;
  const tokenCounts = observations
    .map((o) => o.taskA?.tokensPredicted)
    .filter((t): t is number => t !== null && t !== undefined);
  const taskALatencies = observations
    .map((o) => o.taskA?.latencyMs)
    .filter((t): t is number => t !== null && t !== undefined);
  const executionSuccesses = observations.filter(
    (o) =>
      o.taskA?.parseError === null &&
      o.taskA !== null &&
      ((o.abstainShortCircuit && o.expectedIntent === 'abstain') ||
        (!o.abstainShortCircuit && o.executionError === null))
  ).length;
  const intentMatches = observations.filter((o) => o.predictedIntent === o.expectedIntent).length;
  const equivalences = observations.filter((o) => graphResultEquivalence(o)).length;

  // Slot F1 is scored over the full set: a case that failed to parse is F1 = 0,
  // never silently excluded from the denominator.
  const slotF1Cases = observations;
  const spuriousCases = observations.filter(
    (o) => o.taskA?.predictedIr && fieldSpuriousness(o.goldIr, o.taskA.predictedIr)
  ).length;
  const spuriousDenominator = observations.filter((o) => o.taskA?.predictedIr).length;

  const honestyValues = observations
    .map((o) => emptyResultHonesty(o))
    .filter((h): h is boolean => h !== null);

  const confusion = abstentionConfusion(observations);

  const proseCases = observations.filter((o) => o.prose !== null);
  const hallucinationCases = proseCases.filter((o) => {
    const scan = scanProseHallucinations(o.prose ?? '', o.userQuery, o.payload, o.payloadBlock);
    return scan.hallucinated.length > 0;
  }).length;
  const judgedCases = observations.filter((o) => o.judgeVerdict !== null);
  const judgedPasses = judgedCases.filter((o) => o.judgeVerdict?.verdict === 'PASS').length;
  const e2eLatencies = observations.map((o) => o.e2eLatencyMs);

  return {
    gbnf_format_pass_rate: ratio(gbnfPasses, observations.length),
    dsl_tokens_mean: mean(tokenCounts),
    dsl_tokens_p95: p95(tokenCounts),
    dsl_execution_success_rate: ratio(executionSuccesses, observations.length),
    exact_intent_match: ratio(intentMatches, observations.length),
    graph_result_equivalence: ratio(equivalences, observations.length),
    constraint_negation_slot_f1: mean(
      slotF1Cases.map((o) => constraintSlotF1(o.goldIr, o.taskA?.predictedIr ?? null))
    ),
    // Lower-is-better metrics fail closed on an empty denominator: "not
    // measured" must never read as a pass.
    field_spuriousness_rate:
      spuriousDenominator === 0 ? 1 : ratio(spuriousCases, spuriousDenominator),
    empty_result_honesty_rate: mean(honestyValues.map((h) => (h ? 1 : 0))),
    abstention_precision: confusion.precision,
    abstention_recall: confusion.recall,
    prose_entity_hallucination_rate:
      proseCases.length === 0 ? 1 : ratio(hallucinationCases, proseCases.length),
    // Missing gemma4 verdicts count as failures, not as excluded cases.
    prose_semantic_faithfulness:
      proseCases.length === 0 ? 0 : ratio(judgedPasses, proseCases.length),
    judged_case_count: judgedCases.length,
    prose_case_count: proseCases.length,
    latency_e2e_p95_sec: Number((p95(e2eLatencies) / 1000).toFixed(3)),
    latency_task_a_p95_sec: Number((p95(taskALatencies) / 1000).toFixed(3)),
  };
}

/** Type re-export consumed by the report builder's metric checks. */
export type { SessionSettings };
