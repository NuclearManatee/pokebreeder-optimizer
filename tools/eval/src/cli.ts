#!/usr/bin/env node
/**
 * B05 D2 · `npm run eval:run` CLI for the 13-metric Go/No-Go harness.
 *
 * Locked flags (docs/domains/eval-and-cli.md §2.5):
 *   --models <models-config.json>        Model candidates to evaluate
 *   --model role=...,quant=...,path=...,trainingRunId=...   (repeatable)
 *   --llama-url <http://127.0.0.1:8080>  Local llama-server (Task A + Task B)
 *   --golden <contracts/golden-eval.jsonl>
 *   --out <artifacts/eval/>
 *   --promote   Write tracked docs/reports/* when brain_plus Q4_K_M is GO/CONDITIONAL_GO/WAIVED_GO/HACKATHON_GO
 *   --json      Machine-readable run summary on stdout
 *   --help
 *
 * C06a scope: the harness code + unit tests with mocked adapters. A live run
 * (C06b) additionally requires the B04b GGUF artifacts and a reachable
 * llama-server; this CLI fails closed with exit code 2 when they are absent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { solveBreederQuery } from '@pokebreeder/core';
import { createRelateGraphRunner } from '@pokebreeder/relate-node';
import { Gemma4Judge, OllamaCloudJudgeTransport, type JudgeTransport } from './judge-gemma4.ts';
import { LlamaServerClient, type KvCacheType, type PromptChatTemplate } from './llama-client.ts';
import { startLlamaServer, type ManagedLlamaServer } from './llama-server-process.ts';
import { loadParityArtifact, unexecutedParity } from './parity-results.ts';
import { evaluateGoldenSet } from './eval-runner.ts';
import { aggregateMetrics, type CaseObservations } from './scorer-deterministic.ts';
import {
  EVAL_REPORT_SCHEMA_VERSION,
  buildCategoryBreakdown,
  buildComparisonSummaryMarkdown,
  buildEvalReport,
  buildFailureTraceLines,
  evaluateGateDecision,
  findRepoRoot,
  loadContractProvenance,
  makeEvalId,
  resolveGitSha,
  validateEvalReportJson,
  type EvalMetrics,
  type EvalProvenance,
  type EvalReport,
  type GateDecision,
} from './report-builder.ts';
import { loadGoldenEntries, validateAndEnrichGoldenEntries } from './golden-set.ts';

export interface ModelConfig {
  role: 'silly_brain' | 'brain_plus';
  quant: 'Q4_K_M' | 'Q4_K_S' | 'Q3_K_M';
  path: string;
  trainingRunId: string | null;
}

export interface CliArgs {
  models: ModelConfig[];
  llamaUrl: string | null;
  golden: string;
  out: string;
  promote: boolean;
  hackathonGo: string | null;
  json: boolean;
  help: boolean;
}

export function printHelp(): void {
  console.log(`B05 eval harness (tools/eval) — 13-metric Go/No-Go runner

Usage:
  npm run eval:run -w tools/eval -- [flags]

Flags:
  --models <models-config.json>      Model candidates (see domain-eval-and-cli §2.5)
  --model role=<silly_brain|brain_plus>,quant=<Q4_K_M|Q4_K_S|Q3_K_M>,path=<gguf>[,trainingRunId=<id|null>]
                                     Repeatable; equivalent to --models
  --llama-url <http://127.0.0.1:8080>  Reuse an already-running llama-server
                                     (omit to auto-spawn one per model on PATH)
  --golden <path>                    Golden JSONL (default contracts/golden-eval.jsonl)
  --out <dir>                        Output dir (default artifacts/eval/)
  --promote                          Also write tracked docs/reports/* artifacts (only on GO)
  --hackathon-go "<reason>"          Amended hackathon release (domain-eval-and-cli §3.3,
                                     HACKATHON_GO): authorize promotion of a checkpoint that
                                     beats Silly Brain while hard thresholds remain failed.
                                     Requires --promote; records human_waiver + reason +
                                     the exact failed_thresholds. UI/README disclaimers
                                     become mandatory.
  --json                             Machine-readable run summary on stdout
  -h, --help                         Show this help

Inference is stateless and enforced: temperature=0, cache_prompt=false,
enable_thinking=false, GBNF on Task A only, byte-identical prompts.
Metric #13 (browser wllama parity) is read from artifacts/eval/wllama-parity.json
(written by tools/eval/wllama-parity.spec.ts); when absent it stays "not executed",
which forces NO_GO. List Q4_K_M before Q4_K_S/Q3_K_M so the drop baselines resolve.`);
}

function parseModelSpec(spec: string): ModelConfig {
  const parts = spec.split(',').map((pair) => {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new Error(`Invalid --model fragment "${pair}" (expected key=value)`);
    return [pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()] as const;
  });
  const get = (key: string): string | undefined =>
    parts.find(([k]) => k === key)?.[1];
  const role = get('role');
  const quant = get('quant');
  const path = get('path');
  if (role !== 'silly_brain' && role !== 'brain_plus') {
    throw new Error(`--model requires role=silly_brain|brain_plus, got "${String(role)}"`);
  }
  if (quant !== 'Q4_K_M' && quant !== 'Q4_K_S' && quant !== 'Q3_K_M') {
    throw new Error(`--model requires quant=Q4_K_M|Q4_K_S|Q3_K_M, got "${String(quant)}"`);
  }
  if (!path) throw new Error('--model requires path=<gguf>');
  const trainingRunId = get('trainingRunId');
  return {
    role,
    quant,
    path,
    trainingRunId: trainingRunId && trainingRunId !== 'null' ? trainingRunId : null,
  };
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    models: [],
    llamaUrl: null,
    golden: 'contracts/golden-eval.jsonl',
    out: 'artifacts/eval/',
    promote: false,
    hackathonGo: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--promote') args.promote = true;
    else if (arg === '--hackathon-go') args.hackathonGo = argv[++i] ?? null;
    else if (arg === '--llama-url') args.llamaUrl = argv[++i] ?? null;
    else if (arg === '--golden') args.golden = argv[++i] ?? args.golden;
    else if (arg === '--out') args.out = argv[++i] ?? args.out;
    else if (arg === '--models') {
      const file = argv[++i];
      if (!file) throw new Error('--models requires a path');
      // npm workspaces run with cwd = tools/eval; INIT_CWD is the directory the user invoked npm from.
      const invocationDir = process.env.INIT_CWD ?? process.cwd();
      const parsed = JSON.parse(readFileSync(resolve(invocationDir, file), 'utf8')) as { models?: ModelConfig[] };
      if (!Array.isArray(parsed.models)) throw new Error(`${file}: missing "models" array`);
      args.models.push(...parsed.models);
    } else if (arg === '--model') {
      args.models.push(parseModelSpec(argv[++i] ?? ''));
    } else {
      throw new Error(`Unknown option: ${arg} (see --help)`);
    }
  }
  return args;
}

function fileSha256(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

interface ModelRunSummary {
  model_role: ModelConfig['role'];
  quant: ModelConfig['quant'];
  artifact_filename: string;
  artifact_sha256: string;
  training_run_id: string | null;
  metrics: EvalMetrics;
  gate: GateDecision;
  category_breakdown: ReturnType<typeof buildCategoryBreakdown>;
  failed_cases_path: string;
}

async function runOnce(args: CliArgs, repoRoot: string): Promise<{
  report: EvalReport;
  summaries: ModelRunSummary[];
  promotable: boolean;
  traces: Map<ModelRunSummary, CaseObservations[]>;
}> {
  const goldenPath = resolve(repoRoot, args.golden);
  if (!existsSync(goldenPath)) {
    throw new Error(`Golden file not found: ${goldenPath}`);
  }
  const prompts = JSON.parse(
    readFileSync(join(repoRoot, 'contracts', 'prompts.json'), 'utf8')
  ) as {
    contract_version?: string;
    chat_template?: PromptChatTemplate;
    tasks?: {
      dsl?: { system_prompt?: string; max_tokens?: number; repeat_penalty?: number; top_p?: number };
      prose?: { system_prompt?: string; max_tokens?: number; repeat_penalty?: number; top_p?: number };
    };
  };
  const chatTemplate = prompts.chat_template;
  const dslTask = prompts.tasks?.dsl;
  const proseTask = prompts.tasks?.prose;
  if (!chatTemplate || !dslTask?.system_prompt || !proseTask?.system_prompt) {
    throw new Error('contracts/prompts.json is missing chat_template/tasks prompts');
  }
  const dslGbnf = readFileSync(join(repoRoot, 'contracts', 'dsl.gbnf'), 'utf8');

  const solverRunner = createRelateGraphRunner(join(repoRoot, 'data', 'pokedex.rl'));
  const golden = await validateAndEnrichGoldenEntries(loadGoldenEntries(goldenPath), {
    solve: (ir) => solveBreederQuery(ir, solverRunner),
    minCases: 200,
  });
  if (!golden.ok) {
    throw new Error(`Golden set validation failed: ${golden.errors.slice(0, 5).join(' | ')}`);
  }

  const browserParity = loadParityArtifact(repoRoot);
  let judgeTransport: JudgeTransport | null = null;
  if (process.env.OLLAMA_API_KEY) {
    judgeTransport = new OllamaCloudJudgeTransport();
  }

  const summaries: ModelRunSummary[] = [];
  let sillyGre: number | null = null;
  let sillyHonesty: number | null = null;
  let sillyFaithfulness: number | null = null;
  let q4KmGre: number | null = null;
  const traces = new Map<ModelRunSummary, CaseObservations[]>();

  for (const model of args.models) {
    const artifactPath = resolve(repoRoot, model.path);
    if (!existsSync(artifactPath)) {
      throw new Error(
        `Model artifact not found: ${artifactPath} (B04b GGUFs are required for a live eval run)`
      );
    }
    const judge = judgeTransport ? new Gemma4Judge({ transport: judgeTransport }) : null;
    if (!judge) {
      console.error('[eval] WARN OLLAMA_API_KEY not set — Metric #11 judge disabled (fails closed).');
    }
    let llama = args.llamaUrl ? new LlamaServerClient({ baseUrl: args.llamaUrl }) : null;
    let server: ManagedLlamaServer | null = null;
    if (!llama) {
      const extraArgs = process.env.LLAMA_SERVER_EXTRA_ARGS?.split(/\s+/).filter(Boolean);
      server = await startLlamaServer({ modelPath: artifactPath, extraArgs });
      llama = new LlamaServerClient({ baseUrl: server.baseUrl });
    }
    try {
      const run = await evaluateGoldenSet(golden.enriched, {
        llama,
        solver: { solve: (ir) => solveBreederQuery(ir, solverRunner) },
        judge,
        prompts: {
          dslSystemPrompt: dslTask.system_prompt,
          proseSystemPrompt: proseTask.system_prompt,
          chatTemplate,
          dsl: { maxTokens: dslTask.max_tokens ?? 96, repeatPenalty: dslTask.repeat_penalty, topP: dslTask.top_p },
          prose: { maxTokens: proseTask.max_tokens ?? 160, repeatPenalty: proseTask.repeat_penalty, topP: proseTask.top_p },
        },
        dslGbnf,
        ramSampler: () => Math.round(process.memoryUsage().rss / (1024 * 1024)),
      });
      const base = aggregateMetrics(run.records);
      const metrics: EvalMetrics = {
        ...base,
        peak_ram_mb: run.peakRamMb,
        delta_vs_silly_brain_pp:
          model.role === 'silly_brain'
            ? 0
            : sillyGre === null
              ? 0
              : Number(((base.graph_result_equivalence - sillyGre) * 100).toFixed(4)),
        browser_wllama_parity:
          model.role === 'brain_plus' &&
          (model.quant === 'Q4_K_M' || model.quant === 'Q4_K_S')
            ? browserParity
            : unexecutedParity(),
      };
      if (model.role === 'silly_brain') {
        sillyGre = base.graph_result_equivalence;
        sillyHonesty = base.empty_result_honesty_rate;
        sillyFaithfulness = base.prose_semantic_faithfulness;
      }
      const q4KmBaseline = q4KmGre;
      if (model.quant === 'Q4_K_M') q4KmGre = base.graph_result_equivalence;
      const gate = evaluateGateDecision({
        role: model.role,
        quant: model.quant,
        metrics,
        sillyGraphResultEquivalence: sillyGre,
        sillyEmptyResultHonestyRate: sillyHonesty,
        sillyProseSemanticFaithfulness: sillyFaithfulness,
        q4KmGraphResultEquivalence: q4KmBaseline,
        // B12 QA-05 (physical iPhone) is the only source of this attestation.
        iosDeviceQaVerified: process.env.IOS_DEVICE_QA_VERIFIED === 'true',
        // Amended hackathon release (domain §3.3 HACKATHON_GO): --hackathon-go
        // both authorizes the human waiver and supplies the recorded reason.
        humanWaiver: args.hackathonGo !== null,
        waiverReason: args.hackathonGo,
        hackathonGo: args.hackathonGo !== null,
      });
      const failedCasesPath = `docs/reports/failures-${model.role}-${model.quant.toLowerCase().replace(/_/g, '')}.jsonl`;
      const summary: ModelRunSummary = {
        model_role: model.role,
        quant: model.quant,
        artifact_filename: basename(model.path),
        artifact_sha256: fileSha256(artifactPath),
        training_run_id: model.role === 'silly_brain' ? null : model.trainingRunId,
        metrics,
        gate,
        category_breakdown: buildCategoryBreakdown(run.records),
        failed_cases_path: failedCasesPath,
      };
      summaries.push(summary);
      traces.set(summary, run.records);
    } finally {
      await server?.stop();
    }
  }

  const brainPlus = summaries.find((s) => s.model_role === 'brain_plus' && s.quant === 'Q4_K_M');
  const promotable = brainPlus?.gate.promotable_to_r2 === true;

  const provenance: EvalProvenance = {
    evalId: makeEvalId(new Date(), args.models.map((m) => `${m.role}-${m.quant}`).join('-')),
    createdAt: new Date().toISOString(),
    gitSha: resolveGitSha(repoRoot),
    ...loadContractProvenance(repoRoot, { goldenPath: args.golden, kvCacheType: 'q8_0' as KvCacheType }),
    goldenTotalCases: golden.enriched.length,
  };

  const report = buildEvalReport({
    provenance,
    evaluations: summaries.map((s) => ({
      model_role: s.model_role,
      quant: s.quant,
      artifact_filename: s.artifact_filename,
      artifact_sha256: s.artifact_sha256,
      training_run_id: s.training_run_id,
      metrics: s.metrics,
      category_breakdown: s.category_breakdown,
      gate_decision: s.gate,
      failed_cases_path: s.failed_cases_path,
    })),
    comparisonSummaryPath: 'docs/reports/comparison-summary.md',
  });

  return { report, summaries, promotable, traces };
}

export async function main(argv: readonly string[]): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`[eval] ${err instanceof Error ? err.message : String(err)}`);
    console.error('[eval] Use --help for usage.');
    return 2;
  }
  if (args.help) {
    printHelp();
    return 0;
  }
  if (args.models.length === 0) {
    console.error('[eval] No models configured. Pass --models <config.json> or repeatable --model role=...,quant=...,path=....');
    console.error('[eval] B04b GGUF artifacts are required for a live run (C06b); see --help.');
    return 2;
  }

  const repoRoot = findRepoRoot(process.cwd());
  try {
    const { report, summaries, promotable, traces } = await runOnce(args, repoRoot);
    const schema = JSON.parse(
      readFileSync(join(repoRoot, 'contracts', 'schemas', 'eval-report.schema.json'), 'utf8')
    ) as object;
    const validation = validateEvalReportJson(report, schema);
    if (!validation.ok) {
      console.error('[eval] Report failed schema validation:');
      for (const error of validation.errors) console.error(`  - ${error}`);
      return 1;
    }

    const outDir = resolve(repoRoot, args.out);
    mkdirSync(outDir, { recursive: true });
    for (const summary of summaries) {
      const reportPath = join(
        outDir,
        `eval-report-${summary.model_role}-${summary.quant.toLowerCase()}.json`
      );
      const evaluation = report.evaluations.find(
        (entry) => entry.model_role === summary.model_role && entry.quant === summary.quant
      );
      const modelReport = evaluation ? { ...report, evaluations: [evaluation] } : report;
      writeFileSync(reportPath, `${JSON.stringify(modelReport, null, 2)}\n`, 'utf8');
      const traceLines = buildFailureTraceLines(traces.get(summary) ?? []);
      // Git policy: iterative traces stay under artifacts/; tracked docs/reports
      // traces are written only for a promoted, promotable final run.
      const tracePath =
        args.promote && promotable
          ? resolve(repoRoot, summary.failed_cases_path)
          : join(outDir, basename(summary.failed_cases_path));
      mkdirSync(dirname(tracePath), { recursive: true });
      writeFileSync(
        tracePath,
        traceLines.map((line) => JSON.stringify(line)).join('\n') + (traceLines.length ? '\n' : ''),
        'utf8'
      );
      console.log(`[eval] wrote ${reportPath} + ${tracePath}`);
    }

    if (args.promote && promotable) {
      const reportsDir = join(repoRoot, 'docs', 'reports');
      mkdirSync(reportsDir, { recursive: true });
      writeFileSync(
        join(reportsDir, 'eval-report-final.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8'
      );
      writeFileSync(
        join(reportsDir, 'comparison-summary.md'),
        buildComparisonSummaryMarkdown(report.evaluations),
        'utf8'
      );
      console.log('[eval] promoted docs/reports/eval-report-final.json + comparison-summary.md');
    } else if (args.promote) {
      console.error('[eval] --promote requested but brain_plus Q4_K_M is not promotable; nothing promoted.');
    }

    if (args.json) {
      console.log(
        JSON.stringify(
          {
            schema_version: EVAL_REPORT_SCHEMA_VERSION,
            eval_id: report.eval_id,
            evaluations: summaries.map((s) => ({
              model_role: s.model_role,
              quant: s.quant,
              graph_result_equivalence: s.metrics.graph_result_equivalence,
              gate_status: s.gate.status,
              promotable_to_r2: s.gate.promotable_to_r2,
              failed_thresholds: s.gate.failed_thresholds,
            })),
          },
          null,
          2
        )
      );
    }
    return 0;
  } catch (err) {
    console.error(`[eval] FATAL: ${err instanceof Error ? err.message : String(err)}`);
    console.error('[eval] Live runs require a reachable llama-server and B04b GGUF artifacts (C06b).');
    return 2;
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('[eval] FATAL:', err);
      process.exit(1);
    });
}
