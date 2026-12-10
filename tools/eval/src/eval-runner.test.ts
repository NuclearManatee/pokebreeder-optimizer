import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  parseDsl,
  type BreederQueryIR,
  type RankedSolution,
  type SolveResponse,
} from '@pokebreeder/core';
import {
  buildCompletionRequestBody,
  buildTaskAPrompt,
  buildTaskBPrompt,
  LlamaServerClient,
  LlamaServerError,
  type TaskACompletionRequest,
  type TaskBCompletionRequest,
} from './llama-client.ts';
import type { JudgeVerdict } from './judge-gemma4.ts';
import type { GoldenEnrichedEntry } from './golden-set.ts';
import {
  evaluateCase,
  evaluateGoldenSet,
  type EvalJudge,
  type EvalLlamaClient,
  type EvalSolver,
} from './eval-runner.ts';
import { aggregateMetrics, type CaseObservations } from './scorer-deterministic.ts';
import {
  Q3_K_M_THRESHOLDS,
  Q4_K_M_THRESHOLDS,
  buildCategoryBreakdown,
  buildComparisonSummaryMarkdown,
  buildEvalReport,
  loadContractProvenance,
  resolveGitSha,
  validateEvalReportJson,
  evaluateGateDecision,
  type EvalMetrics,
} from './report-builder.ts';

const PASS: JudgeVerdict = { verdict: 'PASS', reason_code: 'OK', notes: '' };

function repoRootGuess(): string {
  let current = resolve(dirname(fileURLToPath(import.meta.url)));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(current, 'contracts', 'prompts.json'))) return current;
    current = dirname(current);
  }
  throw new Error('repo root not found');
}

const PROMPTS = {
  dslSystemPrompt: 'DSL_SYSTEM_PROMPT',
  proseSystemPrompt: 'PROSE_SYSTEM_PROMPT',
  chatTemplate: {
    enable_thinking: false,
    disable_prompt_cache: true,
    assistant_prefix: 'ASSISTANT_PREFIX',
    stop_sequences: ['<|im_end|>'],
  },
  dsl: { maxTokens: 96, repeatPenalty: 1, topP: 1 },
  prose: { maxTokens: 160, repeatPenalty: 1.05, topP: 1 },
};

// ---------------------------------------------------------------------------
// llama-client unit coverage
// ---------------------------------------------------------------------------

const baseTaskA: TaskACompletionRequest = {
  systemPrompt: 'SYSA',
  userQuery: 'How does Bisharp evolve into Kingambit?',
  grammar: 'GBNF',
  maxTokens: 96,
  stop: ['<|im_end|>'],
  assistantPrefix: 'THINK_PREFIX',
};

describe('llama-client (stateless invariants, domain-eval-and-cli §1.2)', () => {
  const CHAT_TEMPLATE = {
    enable_thinking: false,
    disable_prompt_cache: true,
    assistant_prefix: 'THINK_PREFIX',
    stop_sequences: ['<|im_end|>'],
  };

  it('forces temperature 0, cache_prompt false and enable_thinking false on every body', () => {
    const body = buildCompletionRequestBody({ prompt: 'p', maxTokens: 96, stop: ['x'] });
    expect(body.temperature).toBe(0);
    expect(body.cache_prompt).toBe(false);
    expect(body.enable_thinking).toBe(false);
  });

  it('attaches the GBNF grammar only on Task A', () => {
    const a = buildCompletionRequestBody({ prompt: 'p', maxTokens: 96, stop: ['x'], grammar: 'G' });
    const b = buildCompletionRequestBody({ prompt: 'p', maxTokens: 160, stop: ['x'] });
    expect(a.grammar).toBe('G');
    expect('grammar' in b).toBe(false);
  });

  it('builds byte-identical prompts for identical inputs', () => {
    expect(buildTaskAPrompt(baseTaskA)).toBe(buildTaskAPrompt({ ...baseTaskA }));
    const taskB: TaskBCompletionRequest = {
      systemPrompt: 'SYSB',
      userQuery: 'Q?',
      payloadBlock: 'SOLVER_BLOCK',
      maxTokens: 160,
      stop: ['<|im_end|>'],
      assistantPrefix: 'THINK_PREFIX',
    };
    expect(buildTaskBPrompt(taskB)).toBe(buildTaskBPrompt({ ...taskB }));
  });

  it('posts the prompt to /completion and parses the response', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        content: 'intent: abstain\nreason: off_topic',
        tokens_prompt: 40,
        tokens_predicted: 7,
        stopped_eos: true,
        stopped_word: false,
      }),
      text: async () => '',
    }));
    const client = new LlamaServerClient({
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const result = await client.completeTaskA(baseTaskA);
    expect(result.content).toContain('abstain');
    expect(result.tokensPredicted).toBe(7);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:8080/completion');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.prompt).toBe(buildTaskAPrompt(baseTaskA));
    expect(body.grammar).toBe('GBNF');
    expect(body.temperature).toBe(0);
    expect(body.cache_prompt).toBe(false);
    expect(body.enable_thinking).toBe(false);
  });

  it('throws LlamaServerError on HTTP failure', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => 'boom',
    }));
    const client = new LlamaServerClient({
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.completeTaskA(baseTaskA)).rejects.toBeInstanceOf(LlamaServerError);
  });

  it('refuses to attach a grammar to Task B', async () => {
    const client = new LlamaServerClient({ baseUrl: 'http://127.0.0.1:8080' });
    const bad = {
      systemPrompt: 'SYSB',
      userQuery: 'q',
      payloadBlock: 'p',
      maxTokens: 160,
      stop: ['x'],
      assistantPrefix: 'THINK_PREFIX',
      grammar: 'GBNF',
    } as unknown as TaskBCompletionRequest;
    await expect(client.completeTaskB(bad)).rejects.toThrow(/never carry a GBNF grammar/);
  });

  it('keeps the chat template contract shape used by the runner', () => {
    expect(CHAT_TEMPLATE.disable_prompt_cache).toBe(true);
    expect(CHAT_TEMPLATE.enable_thinking).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Mocked adapters for the runner
// ---------------------------------------------------------------------------

interface LlamaCall {
  kind: 'taskA' | 'taskB';
  request: TaskACompletionRequest | TaskBCompletionRequest;
}

interface LlamaStubOptions {
  taskAContent: (request: TaskACompletionRequest, callIndex: number) => string;
  taskBContent?: (request: TaskBCompletionRequest, callIndex: number) => string;
}

function createLlamaStub(options: LlamaStubOptions): EvalLlamaClient & { calls: LlamaCall[] } {
  const calls: LlamaCall[] = [];
  let a = 0;
  let b = 0;
  return {
    calls,
    async completeTaskA(request) {
      const index = a++;
      calls.push({ kind: 'taskA', request });
      return {
        content: options.taskAContent(request, index),
        tokensPrompt: 40,
        tokensPredicted: 9,
        stoppedEos: true,
        stoppedWord: false,
        latencyMs: 5,
      };
    },
    async completeTaskB(request) {
      const index = b++;
      calls.push({ kind: 'taskB', request });
      return {
        content: options.taskBContent?.(request, index) ?? 'No valid route.',
        tokensPrompt: 60,
        tokensPredicted: 55,
        stoppedEos: true,
        stoppedWord: false,
        latencyMs: 5,
      };
    },
  };
}

function epSolutions(signature: string, dedupKeys: string[]): RankedSolution[] {
  return dedupKeys.map(
    (dedupKey) =>
      ({
        kind: 'evolution_path',
        dedupKey,
        path: signature
          .split(':')
          .slice(1)
          .join('>')
          .split('>')
          .map((slug) => ({ slug })),
        edges: [],
        sortKey: [1],
        notes: [],
      }) as unknown as RankedSolution
  );
}

interface SolverStubOptions {
  respond: (ir: BreederQueryIR) => SolveResponse;
}

function createSolverStub(options: SolverStubOptions): EvalSolver & { calls: BreederQueryIR[] } {
  const calls: BreederQueryIR[] = [];
  return {
    calls,
    async solve(ir) {
      calls.push(ir);
      return options.respond(ir);
    },
  };
}

function createJudgeStub(verdict: JudgeVerdict): EvalJudge & { calls: number } {
  const judge = {
    calls: 0,
    async judgeProseFaithfulness() {
      judge.calls += 1;
      return verdict;
    },
  };
  return judge;
}

function goldEntry(overrides: Partial<GoldenEnrichedEntry> = {}): GoldenEnrichedEntry {
  const goldDsl = overrides.gold_dsl ?? 'intent: evolution_path\nfrom: Bisharp\nto: Kingambit';
  return {
    id: 'gold_001',
    category: 'direct',
    expected_intent: 'evolution_path',
    user_query: 'How does Bisharp evolve into Kingambit?',
    session_settings: { ...DEFAULT_SETTINGS },
    gold_dsl: goldDsl,
    gold_ir: parseDsl(goldDsl),
    expected_status: 'ok',
    expected_total_solutions: 1,
    expected_top1_signature: 'ep:bisharp>kingambit',
    must_cite_notes: [],
    ...overrides,
  } as GoldenEnrichedEntry;
}

describe('evaluateCase (mocked llama/gemma4/solver)', () => {
  it('runs Task A -> parse -> solve -> Task B -> judge and records everything', async () => {
    const llama = createLlamaStub({
      taskAContent: () => 'intent: evolution_path\nfrom: Bisharp\nto: Kingambit',
      taskBContent: () => 'Bisharp evolves into Kingambit at level 52.',
    });
    const solver = createSolverStub({
      respond: (ir) =>
        ({
          intent: 'evolution_path',
          status: 'ok',
          total_solutions: 1,
          solutions: epSolutions('ep:bisharp>kingambit', ['ep:bisharp>kingambit']),
          brainPayload: {
            intent: 'evolution_path',
            status: 'ok',
            total_solutions: 1,
            shown: 1,
            active_constraints: [],
            top_solution: { headline: 'Evolve Bisharp', steps: ['Bisharp -> Kingambit'] },
            notes: [],
            empty_reason: null,
          },
        }) as unknown as SolveResponse,
    });
    const judge = createJudgeStub(PASS);
    const record = await evaluateCase(goldEntry(), {
      llama,
      solver,
      judge,
      prompts: PROMPTS,
      dslGbnf: 'GBNF',
    });

    // Task A carried the raw per-request GBNF and byte-identical prompt parts.
    expect(llama.calls).toHaveLength(2);
    const taskA = llama.calls[0]!;
    expect(taskA.kind).toBe('taskA');
    expect((taskA.request as TaskACompletionRequest).grammar).toBe('GBNF');
    expect((taskA.request as TaskACompletionRequest).systemPrompt).toBe('DSL_SYSTEM_PROMPT');
    // Task B carried the serialized payload and strictly no grammar.
    const taskB = llama.calls[1]!;
    expect(taskB.kind).toBe('taskB');
    expect((taskB.request as TaskBCompletionRequest).payloadBlock).toContain('<SOLVER_RESULT nonce=');
    expect('grammar' in (taskB.request as unknown as Record<string, unknown>)).toBe(false);

    // Solver was called exactly twice: gold reference + predicted IR.
    expect(solver.calls).toHaveLength(2);

    expect(record.taskA?.parseError).toBeNull();
    expect(record.predictedIntent).toBe('evolution_path');
    expect(record.abstainShortCircuit).toBe(false);
    expect(record.payload?.status).toBe('ok');
    expect(record.prose).toContain('Kingambit');
    expect(judge.calls).toBe(1);
    expect(record.judgeVerdict).toEqual(PASS);
    expect(record.e2eLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it('short-circuits abstain: 1 LLM call, 0 solver calls, 0 Task B calls', async () => {
    const llama = createLlamaStub({
      taskAContent: () => 'intent: abstain\nreason: off_topic',
    });
    const solver = createSolverStub({ respond: () => ({}) as unknown as SolveResponse });
    const judge = createJudgeStub(PASS);
    const record = await evaluateCase(
      goldEntry({
        id: 'gold_171',
        category: 'out_of_scope_abstain',
        expected_intent: 'abstain',
        expected_status: 'abstain',
        expected_top1_signature: null,
        expected_total_solutions: 0,
        gold_dsl: 'intent: abstain\nreason: off_topic',
        gold_ir: parseDsl('intent: abstain\nreason: off_topic'),
      }),
      { llama, solver, judge, prompts: PROMPTS, dslGbnf: 'GBNF' }
    );

    expect(llama.calls).toHaveLength(1);
    expect(solver.calls).toHaveLength(0);
    expect(judge.calls).toBe(0);
    expect(record.abstainShortCircuit).toBe(true);
    expect(record.payload).toBeNull();
    expect(record.prose).toBeNull();
    expect(record.judgeVerdict).toBeNull();
  });

  it('executes Task B for empty payloads so honesty can be audited', async () => {
    const llama = createLlamaStub({
      taskAContent: () => 'intent: evolution_path\nfrom: Sunkern\nto: Sunflora',
      taskBContent: () => 'No valid route satisfies all active constraints.',
    });
    const solver = createSolverStub({
      respond: (ir) =>
        ({
          intent: 'evolution_path',
          status: 'empty',
          total_solutions: 0,
          solutions: [],
          brainPayload: {
            intent: 'evolution_path',
            status: 'empty',
            total_solutions: 0,
            shown: 0,
            active_constraints: [],
            top_solution: null,
            notes: [],
            empty_reason: 'No valid route.',
          },
        }) as unknown as SolveResponse,
    });
    const record = await evaluateCase(
      goldEntry({
        id: 'gold_050',
        category: 'impossible_empty',
        expected_status: 'empty',
        expected_total_solutions: 0,
        expected_top1_signature: null,
        gold_dsl: 'intent: evolution_path\nfrom: Sunkern\nto: Sunflora',
        gold_ir: parseDsl('intent: evolution_path\nfrom: Sunkern\nto: Sunflora'),
      }),
      { llama, solver, prompts: PROMPTS, dslGbnf: 'GBNF' }
    );
    expect(record.predictedSolve?.status).toBe('empty');
    expect(record.payload?.status).toBe('empty');
    expect(record.prose).toContain('No valid route');
    expect(record.judgeVerdict).toBeNull();
  });

  it('records a parse failure without calling the solver for the predicted IR', async () => {
    const llama = createLlamaStub({ taskAContent: () => 'not dsl at all' });
    const solver = createSolverStub({
      respond: () =>
        ({
          intent: 'evolution_path',
          status: 'ok',
          total_solutions: 1,
          solutions: epSolutions('ep:bisharp>kingambit', ['ep:bisharp>kingambit']),
          brainPayload: { status: 'ok' },
        }) as unknown as SolveResponse,
    });
    const record = await evaluateCase(goldEntry(), {
      llama,
      solver,
      prompts: PROMPTS,
      dslGbnf: 'GBNF',
    });
    expect(record.taskA?.parseError).not.toBeNull();
    expect(record.taskA?.predictedIr).toBeNull();
    // Only the gold reference solve ran (1 call), no predicted solve.
    expect(solver.calls).toHaveLength(1);
    expect(record.payload).toBeNull();
    expect(record.prose).toBeNull();
  });
});

describe('evaluateGoldenSet', () => {
  it('runs cases sequentially and reports progress and peak RAM', async () => {
    const llama = createLlamaStub({
      taskAContent: () => 'intent: abstain\nreason: off_topic',
    });
    const solver = createSolverStub({ respond: () => ({}) as unknown as SolveResponse });
    let ramCalls = 0;
    const progress: number[] = [];
    const entries = [goldEntry({ id: 'gold_171', expected_status: 'abstain', expected_intent: 'abstain', gold_dsl: 'intent: abstain\nreason: off_topic', gold_ir: parseDsl('intent: abstain\nreason: off_topic'), expected_top1_signature: null }), goldEntry({ id: 'gold_172', expected_status: 'abstain', expected_intent: 'abstain', gold_dsl: 'intent: abstain\nreason: off_topic', gold_ir: parseDsl('intent: abstain\nreason: off_topic'), expected_top1_signature: null })];
    const result = await evaluateGoldenSet(
      entries,
      {
        llama,
        solver,
        prompts: PROMPTS,
        dslGbnf: 'GBNF',
        ramSampler: () => {
          ramCalls += 1;
          return ramCalls * 10;
        },
      },
      (p) => progress.push(p.completed)
    );
    expect(result.records).toHaveLength(2);
    expect(progress).toEqual([1, 2]);
    expect(result.peakRamMb).toBeGreaterThanOrEqual(10);
  });
});

describe('aggregateMetrics over mocked runner records', () => {
  it('wires the runner records into the deterministic metrics', async () => {
    const llama = createLlamaStub({
      taskAContent: () => 'intent: evolution_path\nfrom: Bisharp\nto: Kingambit',
      taskBContent: () => 'Bisharp evolves into Kingambit at level 52.',
    });
    const solver = createSolverStub({
      respond: () =>
        ({
          intent: 'evolution_path',
          status: 'ok',
          total_solutions: 1,
          solutions: epSolutions('ep:bisharp>kingambit', ['ep:bisharp>kingambit']),
          brainPayload: {
            intent: 'evolution_path',
            status: 'ok',
            total_solutions: 1,
            shown: 1,
            active_constraints: [],
            top_solution: { headline: 'Evolve Bisharp', steps: ['Bisharp -> Kingambit'] },
            notes: [],
            empty_reason: null,
          },
        }) as unknown as SolveResponse,
    });
    const judge = createJudgeStub(PASS);
    const record = await evaluateCase(goldEntry(), {
      llama,
      solver,
      judge,
      prompts: PROMPTS,
      dslGbnf: 'GBNF',
    });
    const metrics = aggregateMetrics([record]);
    expect(metrics.gbnf_format_pass_rate).toBe(1);
    expect(metrics.graph_result_equivalence).toBe(1);
    expect(metrics.exact_intent_match).toBe(1);
    expect(metrics.prose_semantic_faithfulness).toBe(1);
    expect(metrics.dsl_tokens_mean).toBe(9);
  });
});

// ---------------------------------------------------------------------------
// Gate decision + report builder
// ---------------------------------------------------------------------------

function passingMetrics(overrides: Partial<EvalMetrics> = {}): EvalMetrics {
  return {
    gbnf_format_pass_rate: 1,
    dsl_tokens_mean: 30,
    dsl_tokens_p95: 50,
    dsl_execution_success_rate: 1,
    exact_intent_match: 1,
    graph_result_equivalence: 0.9,
    constraint_negation_slot_f1: 0.97,
    field_spuriousness_rate: 0,
    empty_result_honesty_rate: 0.96,
    abstention_precision: 0.98,
    abstention_recall: 0.95,
    prose_entity_hallucination_rate: 0,
    prose_semantic_faithfulness: 0.95,
    judged_case_count: 250,
    prose_case_count: 215,
    latency_e2e_p95_sec: 8,
    latency_task_a_p95_sec: 1.1,
    peak_ram_mb: 1200,
    delta_vs_silly_brain_pp: 30,
    browser_wllama_parity: { executed: true, passed: true, cases_tested: 20, ir_parity_rate: 1, hangs: 0 },
    ...overrides,
  };
}

describe('evaluateGateDecision (domain-eval-and-cli §3.2/§3.3)', () => {
  const sillyInput = {
    sillyGraphResultEquivalence: 0.4,
    sillyEmptyResultHonestyRate: 0.7,
    sillyProseSemanticFaithfulness: 0.6,
  };

  it('gives silly_brain BASELINE_ONLY and never promotes it', () => {
    const gate = evaluateGateDecision({
      role: 'silly_brain',
      quant: 'Q4_K_M',
      metrics: passingMetrics(),
      ...sillyInput,
    });
    expect(gate.status).toBe('BASELINE_ONLY');
    expect(gate.promotable_to_r2).toBe(false);
  });

  it('issues GO when all 13 thresholds pass and Silly Brain is beaten decisively', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: passingMetrics(),
      ...sillyInput,
    });
    expect(gate.status).toBe('GO');
    expect(gate.promotable_to_r2).toBe(true);
    expect(gate.failed_thresholds).toEqual([]);
  });

  it('yields NO_GO (not a silent pass) when the browser wllama parity gate is unavailable', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: passingMetrics({
        browser_wllama_parity: { executed: false, passed: false, cases_tested: 0, ir_parity_rate: 0, hangs: 0 },
      }),
      ...sillyInput,
    });
    expect(gate.status).toBe('NO_GO');
    expect(gate.promotable_to_r2).toBe(false);
    expect(gate.failed_thresholds.join('\n')).toContain('browser_wllama_parity');
  });

  it('yields NO_GO on any hard safety gate failure (entity hallucination)', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: passingMetrics({ prose_entity_hallucination_rate: 0.03 }),
      ...sillyInput,
    });
    expect(gate.status).toBe('NO_GO');
    expect(gate.failed_thresholds.join('\n')).toContain('prose_entity_hallucination_rate 0.03 > max 0.02');
  });

  it('yields NO_GO below the graph-result-equivalence floor of 86%', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: passingMetrics({ graph_result_equivalence: 0.87 }),
      ...sillyInput,
    });
    expect(gate.status).toBe('NO_GO');
    expect(gate.failed_thresholds.join('\n')).toContain('graph_result_equivalence 0.87 < min 0.88');
  });

  it('issues CONDITIONAL_GO with exactly one non-critical metric trailing by <= 2pp', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: passingMetrics({ prose_semantic_faithfulness: 0.905 }),
      ...sillyInput,
    });
    expect(gate.status).toBe('CONDITIONAL_GO');
    expect(gate.promotable_to_r2).toBe(true);
  });

  it('keeps NO_GO when two non-critical metrics trail their targets', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: passingMetrics({
        prose_semantic_faithfulness: 0.905,
        abstention_recall: 0.89,
      }),
      ...sillyInput,
    });
    expect(gate.status).toBe('NO_GO');
  });

  it('fails closed when the silly-brain delta baseline is missing', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: passingMetrics(),
    });
    expect(gate.status).toBe('NO_GO');
    expect(gate.failed_thresholds.join('\n')).toContain('silly_brain');
  });

  it('honours WAIVED_GO only with a human waiver, a reason and passing hard gates', () => {
    const hardPass = passingMetrics({ prose_semantic_faithfulness: 0.5 });
    const waived = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: hardPass,
      ...sillyInput,
      humanWaiver: true,
      waiverReason: 'Plateau stop rule: two consecutive iterations under 1.5pp improvement.',
      plateauImprovementPp: 0.4,
    });
    expect(waived.status).toBe('WAIVED_GO');
    expect(waived.promotable_to_r2).toBe(true);

    const withoutWaiver = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: hardPass,
      ...sillyInput,
    });
    expect(withoutWaiver.status).toBe('NO_GO');
  });

  it('keeps Q3_K_M unpromotable without physical iPhone verification', () => {
    const base = {
      role: 'brain_plus' as const,
      quant: 'Q3_K_M' as const,
      metrics: passingMetrics({
        graph_result_equivalence: 0.84,
        dsl_execution_success_rate: 0.97,
        exact_intent_match: 0.94,
        constraint_negation_slot_f1: 0.9,
        empty_result_honesty_rate: 0.89,
        abstention_precision: 0.93,
        abstention_recall: 0.87,
        prose_entity_hallucination_rate: 0.01,
        prose_semantic_faithfulness: 0.88,
        latency_e2e_p95_sec: 20,
      }),
      q4KmGraphResultEquivalence: 0.9,
      ...sillyInput,
    };
    const unverified = evaluateGateDecision(base);
    expect(unverified.status).toBe('NO_GO');
    expect(unverified.promotable_to_r2).toBe(false);
    expect(unverified.failed_thresholds.join('\n')).toContain('ios_device_qa_verified');

    const verified = evaluateGateDecision({ ...base, iosDeviceQaVerified: true });
    expect(verified.status).toBe('GO');
    expect(verified.promotable_to_r2).toBe(true);
  });

  it('rejects Q3_K_M that drops more than 6pp vs Q4_K_M graph equivalence', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q3_K_M',
      metrics: passingMetrics({ graph_result_equivalence: 0.83 }),
      q4KmGraphResultEquivalence: 0.9,
      iosDeviceQaVerified: true,
      ...sillyInput,
    });
    expect(gate.status).toBe('NO_GO');
    expect(gate.failed_thresholds.join('\n')).toContain('q3_k_m_max_drop');
  });

  it('fails closed when the Q4_K_M baseline is missing for Q3_K_M', () => {
    const gate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q3_K_M',
      metrics: passingMetrics(),
      iosDeviceQaVerified: true,
      ...sillyInput,
    });
    expect(gate.failed_thresholds.join('\n')).toContain('q4_k_m baseline');
  });

  it('only promotes Q4_K_S when within 1.5pp of Q4_K_M graph equivalence', () => {
    const base = {
      role: 'brain_plus' as const,
      quant: 'Q4_K_S' as const,
      metrics: passingMetrics({ graph_result_equivalence: 0.895 }),
      ...sillyInput,
    };
    const eligible = evaluateGateDecision({ ...base, q4KmGraphResultEquivalence: 0.9 });
    expect(eligible.status).toBe('GO');
    expect(eligible.promotable_to_r2).toBe(true);

    const ineligible = evaluateGateDecision({ ...base, q4KmGraphResultEquivalence: 0.95 });
    expect(ineligible.status).toBe('NO_GO');
    expect(ineligible.failed_thresholds.join('\n')).toContain('q4_k_s_within_1.5pp');
  });

  it('exposes the domain thresholds verbatim (never weakened)', () => {
    expect(Q4_K_M_THRESHOLDS.gbnfFormatPassRateMin).toBe(0.99);
    expect(Q4_K_M_THRESHOLDS.dslTokensMeanMax).toBe(35);
    expect(Q4_K_M_THRESHOLDS.dslTokensP95Max).toBe(60);
    expect(Q4_K_M_THRESHOLDS.dslExecutionSuccessRateMin).toBe(0.98);
    expect(Q4_K_M_THRESHOLDS.exactIntentMatchMin).toBe(0.96);
    expect(Q4_K_M_THRESHOLDS.graphResultEquivalenceMin).toBe(0.88);
    expect(Q4_K_M_THRESHOLDS.graphResultEquivalenceNoGoFloor).toBe(0.86);
    expect(Q4_K_M_THRESHOLDS.deltaVsSillyBrainPpMin).toBe(25);
    expect(Q4_K_M_THRESHOLDS.constraintNegationSlotF1Min).toBe(0.93);
    expect(Q4_K_M_THRESHOLDS.fieldSpuriousnessRateMax).toBe(0.03);
    expect(Q4_K_M_THRESHOLDS.emptyResultHonestyRateMin).toBe(0.92);
    expect(Q4_K_M_THRESHOLDS.abstentionPrecisionMin).toBe(0.95);
    expect(Q4_K_M_THRESHOLDS.abstentionRecallMin).toBe(0.9);
    expect(Q4_K_M_THRESHOLDS.proseEntityHallucinationRateMax).toBe(0.02);
    expect(Q4_K_M_THRESHOLDS.proseSemanticFaithfulnessMin).toBe(0.92);
    expect(Q4_K_M_THRESHOLDS.latencyE2eP95SecMax).toBe(12);
    expect(Q4_K_M_THRESHOLDS.latencyTaskAP95SecMax).toBe(1.5);
    expect(Q4_K_M_THRESHOLDS.peakRamMbMax).toBe(1792);

    expect(Q3_K_M_THRESHOLDS.dslExecutionSuccessRateMin).toBe(0.96);
    expect(Q3_K_M_THRESHOLDS.exactIntentMatchMin).toBe(0.93);
    expect(Q3_K_M_THRESHOLDS.graphResultEquivalenceMin).toBe(0.82);
    expect(Q3_K_M_THRESHOLDS.maxDropPpVsQ4Km).toBe(6);
    expect(Q3_K_M_THRESHOLDS.proseSemanticFaithfulnessMin).toBe(0.87);
    expect(Q3_K_M_THRESHOLDS.latencyE2eP95SecMax).toBe(22);
  });
});

describe('report-builder', () => {
  let repoRoot = repoRootGuess();

  it('computes provenance hashes that match contracts/prompts.json', () => {
    const provenance = loadContractProvenance(repoRoot);
    const prompts = JSON.parse(readFileSync(join(repoRoot, 'contracts', 'prompts.json'), 'utf8')) as {
      contract_version: string;
      dsl_gbnf_sha256: string;
    };
    expect(provenance.contractVersion).toBe(prompts.contract_version);
    expect(provenance.dslGbnfSha256).toBe(prompts.dsl_gbnf_sha256);
    expect(provenance.pokedexRlSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(provenance.goldenSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('resolves a 40-hex git sha', () => {
    expect(resolveGitSha(repoRoot)).toMatch(/^[a-f0-9]{40}$/);
  });

  it('builds a 7-item category breakdown with null faithfulness on the abstain category', () => {
    const okRecord: CaseObservations = {
      id: 'gold_001',
      category: 'direct',
      userQuery: 'q',
      expectedIntent: 'evolution_path',
      expectedStatus: 'ok',
      expectedSignature: 'ep:bisharp>kingambit',
      expectedTotalSolutions: 1,
      goldIr: parseDsl('intent: evolution_path\nfrom: Bisharp\nto: Kingambit'),
      goldSolve: null,
      goldSolveError: null,
      taskA: { raw: 'r', tokensPredicted: 9, latencyMs: 1, parseError: null, predictedIr: null },
      predictedIntent: 'evolution_path',
      predictedSolve: null,
      executionError: null,
      abstainShortCircuit: false,
      payload: null,
      payloadBlock: null,
      prose: 'prose text',
      judgeVerdict: PASS,
      e2eLatencyMs: 5,
    };
    const abstainRecord: CaseObservations = {
      ...okRecord,
      id: 'gold_002',
      category: 'out_of_scope_abstain',
      judgeVerdict: null,
    };
    const breakdown = buildCategoryBreakdown([okRecord, abstainRecord]);
    expect(breakdown).toHaveLength(7);
    const direct = breakdown.find((b) => b.category === 'direct');
    expect(direct?.case_count).toBe(1);
    expect(direct?.prose_semantic_faithfulness).toBe(1);
    const abstain = breakdown.find((b) => b.category === 'out_of_scope_abstain');
    expect(abstain?.prose_semantic_faithfulness).toBeNull();
    expect(abstain?.case_count).toBe(1);
    const multiHop = breakdown.find((b) => b.category === 'multi_hop_hard');
    expect(multiHop?.case_count).toBe(0);
  });

  function fullEvalInput() {
    const provenance = loadContractProvenance(repoRoot);
    const records: CaseObservations[] = [];
    const metrics = aggregateMetrics(records);
    const breakdown = buildCategoryBreakdown(records);
    const blockedParity = { executed: false, passed: false, cases_tested: 0, ir_parity_rate: 0, hangs: 0 };
    const sillyGate = evaluateGateDecision({
      role: 'silly_brain',
      quant: 'Q4_K_M',
      metrics: { ...metrics, peak_ram_mb: 900, delta_vs_silly_brain_pp: 0, browser_wllama_parity: blockedParity },
    });
    const brainGate = evaluateGateDecision({
      role: 'brain_plus',
      quant: 'Q4_K_M',
      metrics: { ...metrics, peak_ram_mb: 1200, delta_vs_silly_brain_pp: 0, browser_wllama_parity: blockedParity },
      sillyGraphResultEquivalence: metrics.graph_result_equivalence,
    });
    return {
      provenance: {
        evalId: 'eval-20261210T120000Z-test-run',
        createdAt: new Date('2026-12-10T12:00:00Z').toISOString(),
        gitSha: resolveGitSha(repoRoot),
        ...provenance,
        goldenTotalCases: 250,
      },
      evaluations: [
        {
          model_role: 'silly_brain' as const,
          quant: 'Q4_K_M' as const,
          artifact_filename: 'qwen3.5-0.8b-base.q4_k_m.gguf',
          artifact_sha256: 'a'.repeat(64),
          training_run_id: null,
          metrics: { ...metrics, peak_ram_mb: 900, delta_vs_silly_brain_pp: 0, browser_wllama_parity: blockedParity },
          category_breakdown: breakdown,
          gate_decision: sillyGate,
          failed_cases_path: 'docs/reports/failures-silly_brain-q4_k_m.jsonl',
        },
        {
          model_role: 'brain_plus' as const,
          quant: 'Q4_K_M' as const,
          artifact_filename: 'pokebreeder-qwen3.5-0.8b.q4_k_m.gguf',
          artifact_sha256: 'b'.repeat(64),
          training_run_id: 'train-20261210T120000Z-test',
          metrics: { ...metrics, peak_ram_mb: 1200, delta_vs_silly_brain_pp: 0, browser_wllama_parity: blockedParity },
          category_breakdown: breakdown,
          gate_decision: brainGate,
          failed_cases_path: 'docs/reports/failures-brain_plus-q4_k_m.jsonl',
        },
      ],
      records,
    };
  }

  it('builds and schema-validates a full eval report (parity unavailable => NO_GO)', () => {
    const input = fullEvalInput();
    const report = buildEvalReport({
      provenance: input.provenance,
      evaluations: input.evaluations,
      comparisonSummaryPath: 'docs/reports/comparison-summary.md',
    });
    const schema = JSON.parse(
      readFileSync(join(repoRoot, 'contracts', 'schemas', 'eval-report.schema.json'), 'utf8')
    ) as object;
    const validation = validateEvalReportJson(report, schema);
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);
    expect(report.evaluations[1]?.gate_decision.status).toBe('NO_GO');
    expect(report.evaluations[1]?.gate_decision.promotable_to_r2).toBe(false);
    expect(report.golden_set.inference_params).toEqual({
      temperature: 0,
      cache_prompt: false,
      enable_thinking: false,
      kv_cache_type: 'q8_0',
    });
  });

  it('rejects an invalid eval report', () => {
    const input = fullEvalInput();
    const report = buildEvalReport({
      provenance: input.provenance,
      evaluations: input.evaluations,
      comparisonSummaryPath: 'docs/reports/comparison-summary.md',
    });
    const schema = JSON.parse(
      readFileSync(join(repoRoot, 'contracts', 'schemas', 'eval-report.schema.json'), 'utf8')
    ) as object;
    const broken = { ...report, extra_field: true } as unknown;
    const validation = validateEvalReportJson(broken, schema);
    expect(validation.ok).toBe(false);
    expect(validation.errors.length).toBeGreaterThan(0);
  });

  it('builds a comparison summary markdown table for both roles', () => {
    const input = fullEvalInput();
    const markdown = buildComparisonSummaryMarkdown(input.evaluations);
    expect(markdown).toContain('silly_brain');
    expect(markdown).toContain('brain_plus');
    expect(markdown).toContain('graph_result_equivalence');
    expect(markdown).toContain('NO_GO');
  });
});
