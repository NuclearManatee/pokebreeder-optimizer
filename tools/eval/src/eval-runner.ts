/**
 * B05 D2 · Per-case evaluation runner (domain-eval-and-cli.md §3.1).
 *
 * Flow per golden case:
 *   1. Task A  (NL -> DSL)   — stateless llama-server call with per-request
 *      GBNF (`contracts/dsl.gbnf`), `temperature = 0`, `cache_prompt = false`,
 *      `enable_thinking = false`.
 *   2. Parse + Settings merge (TS) — `parseDsl(raw, session_settings)`.
 *   3. `abstain` short-circuit — 1 LLM call, 0 solver calls, 0 Task B calls.
 *   4. Compile & solve on `data/pokedex.rl` (read-only `CORE.3-R`).
 *   5. Task B  (BrainTop1Payload -> Prose) — no GBNF, predicted payload for
 *      end-to-end fidelity (also run for `empty` payloads so Metric #8 can
 *      audit honest `[]` reporting).
 *   6. Deterministic entity-hallucination scan + gemma4 hostile judge.
 *
 * The adapters (llama client, judge, solver) are injected so the whole loop is
 * unit-testable with mocks and no model artifact (C06a scope; the live run is
 * C06b after B04b).
 */
import {
  DEFAULT_SETTINGS,
  generateHexNonce,
  parseDsl,
  serializeBrainPayload,
  type BrainTop1Payload,
  type BreederQueryIR,
  type QueryIntent,
  type SessionSettings,
  type SolveResponse,
} from '@pokebreeder/core';
import type { GoldenEnrichedEntry } from './golden-set.ts';
import type {
  LlamaCompletionResult,
  PromptChatTemplate,
  TaskACompletionRequest,
  TaskBCompletionRequest,
} from './llama-client.ts';
import type { JudgeVerdict, ProseJudgeInput } from './judge-gemma4.ts';
import type { CaseObservations, ExpectedStatus } from './scorer-deterministic.ts';

export interface EvalLlamaClient {
  completeTaskA(request: TaskACompletionRequest): Promise<LlamaCompletionResult>;
  completeTaskB(request: TaskBCompletionRequest): Promise<LlamaCompletionResult>;
}

export interface EvalJudge {
  judgeProseFaithfulness(input: ProseJudgeInput): Promise<JudgeVerdict>;
}

export interface EvalSolver {
  solve(ir: BreederQueryIR): Promise<SolveResponse>;
}

export interface EvalHarnessPrompts {
  /** `tasks.dsl.system_prompt` (byte-identical source). */
  dslSystemPrompt: string;
  /** `tasks.prose.system_prompt` (byte-identical source). */
  proseSystemPrompt: string;
  /** `chat_template` block: assistant prefix + stop sequences. */
  chatTemplate: PromptChatTemplate;
  dsl: { maxTokens: number; repeatPenalty?: number; topP?: number };
  prose: { maxTokens: number; repeatPenalty?: number; topP?: number };
}

export interface EvalRunnerOptions {
  llama: EvalLlamaClient;
  solver: EvalSolver;
  /** null disables the judge: Metric #11 then aggregates to 0 (fail-closed). */
  judge?: EvalJudge | null;
  prompts: EvalHarnessPrompts;
  /** Raw `contracts/dsl.gbnf` text attached per-request to Task A only. */
  dslGbnf: string;
  /** Peak-RAM sampler in MB (Metric #12 stability input). */
  ramSampler?: () => number;
  now?: () => number;
  onCaseDone?: (record: CaseObservations, index: number) => void;
}

export interface RunnerProgress {
  completed: number;
  total: number;
  peakRamMb: number;
}

export async function evaluateCase(
  entry: GoldenEnrichedEntry,
  options: EvalRunnerOptions
): Promise<CaseObservations> {
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const userQuery = entry.user_query;
  const settings: SessionSettings = { ...DEFAULT_SETTINGS, ...(entry.session_settings ?? {}) };
  const stop = options.prompts.chatTemplate.stop_sequences;
  const assistantPrefix = options.prompts.chatTemplate.assistant_prefix;

  // Gold reference solve (deterministic, $0).
  let goldSolve: SolveResponse | null = null;
  let goldSolveError: string | null = null;
  if (entry.expected_status !== 'abstain') {
    try {
      goldSolve = await options.solver.solve(entry.gold_ir);
    } catch (err) {
      goldSolveError = err instanceof Error ? err.message : String(err);
    }
  }

  // 1. Task A — stateless NL -> DSL with per-request GBNF.
  let taskA: CaseObservations['taskA'] = null;
  try {
    const result = await options.llama.completeTaskA({
      systemPrompt: options.prompts.dslSystemPrompt,
      userQuery,
      grammar: options.dslGbnf,
      maxTokens: options.prompts.dsl.maxTokens,
      stop,
      assistantPrefix,
      repeatPenalty: options.prompts.dsl.repeatPenalty,
      topP: options.prompts.dsl.topP,
    });
    let predictedIr: BreederQueryIR | null = null;
    let parseError: string | null = null;
    try {
      predictedIr = parseDsl(result.content, settings);
    } catch (err) {
      parseError = err instanceof Error ? err.message : String(err);
    }
    taskA = {
      raw: result.content,
      tokensPredicted: result.tokensPredicted,
      latencyMs: result.latencyMs,
      parseError,
      predictedIr,
    };
  } catch (err) {
    void err; // Transport failure: recorded by leaving taskA null (fail-closed).
  }

  // 2/3. Predicted intent and abstain short-circuit (1 LLM call total).
  const predictedIntent: QueryIntent | null = taskA?.predictedIr?.intent ?? null;
  const abstainShortCircuit = predictedIntent === 'abstain';

  // 4. Compile & solve on data/pokedex.rl.
  let predictedSolve: SolveResponse | null = null;
  let executionError: string | null = null;
  if (taskA?.predictedIr && !abstainShortCircuit) {
    try {
      predictedSolve = await options.solver.solve(taskA.predictedIr);
    } catch (err) {
      executionError = err instanceof Error ? err.message : String(err);
    }
  }

  const payload: BrainTop1Payload | null = predictedSolve?.brainPayload ?? null;
  const payloadBlock =
    payload && taskA?.predictedIr
      ? serializeBrainPayload(payload, generateHexNonce())
      : null;

  // 5/6. Task B for valid in-domain executions (ok or empty) + judge.
  let prose: string | null = null;
  let judgeVerdict: JudgeVerdict | null = null;
  if (payload !== null && payloadBlock !== null) {
    try {
      const result = await options.llama.completeTaskB({
        systemPrompt: options.prompts.proseSystemPrompt,
        userQuery,
        payloadBlock,
        maxTokens: options.prompts.prose.maxTokens,
        stop,
        assistantPrefix,
        repeatPenalty: options.prompts.prose.repeatPenalty,
        topP: options.prompts.prose.topP,
      });
      prose = result.content;
      if (options.judge && prose.trim().length > 0) {
        try {
          judgeVerdict = await options.judge.judgeProseFaithfulness({
            userQuery,
            payloadBlock,
            prose,
          });
        } catch (err) {
          void err; // Judge failure -> verdict stays null (fail-closed metric).
        }
      }
    } catch (err) {
      void err; // Task B failure -> prose stays null (fail-closed metrics).
    }
  }

  return {
    id: entry.id,
    category: entry.category,
    userQuery,
    expectedIntent: entry.expected_intent as QueryIntent,
    expectedStatus: entry.expected_status as ExpectedStatus,
    expectedSignature: entry.expected_top1_signature,
    expectedTotalSolutions: entry.expected_total_solutions,
    goldIr: entry.gold_ir,
    goldSolve,
    goldSolveError,
    taskA,
    predictedIntent,
    predictedSolve,
    executionError,
    abstainShortCircuit,
    payload,
    payloadBlock,
    prose,
    judgeVerdict,
    e2eLatencyMs: now() - startedAt,
  };
}

export interface EvalSetResult {
  records: CaseObservations[];
  peakRamMb: number;
}

/** Runs every golden case sequentially (domain §3.1: sequential, stateless). */
export async function evaluateGoldenSet(
  entries: readonly GoldenEnrichedEntry[],
  options: EvalRunnerOptions,
  onProgress?: (progress: RunnerProgress) => void
): Promise<EvalSetResult> {
  const ramSampler = options.ramSampler ?? (() => 0);
  let peakRamMb = ramSampler();
  const records: CaseObservations[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!entry) continue;
    const record = await evaluateCase(entry, options);
    records.push(record);
    peakRamMb = Math.max(peakRamMb, ramSampler());
    options.onCaseDone?.(record, index);
    onProgress?.({ completed: index + 1, total: entries.length, peakRamMb });
  }
  return { records, peakRamMb };
}
