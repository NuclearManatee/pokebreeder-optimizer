import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateHexNonce, serializeBrainPayload } from '@pokebreeder/core';
import { createRelateGraphRunner } from '@pokebreeder/relate-node';
import { validateTaskAStage1, validateTaskBStage1 } from '../apigen/stage1-format.ts';
import { validateTaskAStage2, validateTaskBStage2 } from '../apigen/stage2-exec.ts';
import {
  JudgeTelemetryTracker,
  judgeTaskAWithGemma4,
  judgeTaskBWithGemma4,
} from '../apigen/stage3-judge.ts';
import { loadContracts, loadEnvLocal, resolveRepoRoot } from '../contracts-loader.ts';
import { OFFPEAK_EXIT_CODE, OffPeakBlockedError } from '../llm/offpeak-guard.ts';
import {
  DEFAULT_OLLAMA_CONCURRENCY,
  MAX_OLLAMA_CONCURRENCY,
  OllamaAuthOrQuotaError,
  OllamaCloudClient,
} from '../llm/ollama-client.ts';
import {
  assignTeacherModel,
  CheckpointStore,
  computeSeedFingerprint,
  synthesizeTaskAUserQuery,
  synthesizeTaskBProse,
  type CheckpointEntry,
} from '../llm/teacher-router.ts';
import { extractGoldenPairKeys, QueryDeduplicator } from '../sampler/dedup.ts';
import { getQuotaTarget, sampleScenarioSeeds } from '../sampler/program-first.ts';
import type { DatasetRow, QuotaTarget, ScenarioSeed, SynthCategory, SynthMode } from '../types.ts';
import { compareCodeUnit } from '../code-unit-compare.ts';
import { exportDatasetArtifacts, verifyExistingDatasetDir } from './exporter.ts';

export interface AuditSampleEntry {
  scenario_id: string;
  task: 'dsl' | 'prose';
  category: SynthCategory;
  style_register: string;
  verdict: 'PASS' | 'FAIL';
  judge_stage: 'stage1' | 'stage2' | 'stage3_gemma4';
  reason_code: string;
  user_query: string;
  gold_dsl?: string;
  solver_status?: string;
  assistant_prose?: string;
}

const ALL_CATEGORIES_ORDER: readonly SynthCategory[] = [
  'direct',
  'multi_constraint',
  'colloquial_slang',
  'impossible_empty',
  'out_of_scope_abstain',
  'multi_hop_hard',
  'in_domain_utility',
];

/** Failed seeds are retried on resume up to this many total attempts. */
const MAX_SEED_ATTEMPTS = 4;

/** Fatal run abort (never swallowed by per-seed error isolation). */
class SynthAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SynthAbortError';
  }
}

/**
 * FIFO admission queue: makes near-duplicate admission deterministic by
 * reserving a ticket synchronously at seed start and resolving it in seed order
 * regardless of API latency.
 */
export class AdmissionQueue {
  private tail: Promise<void> = Promise.resolve();

  reserve(): { ready: Promise<void>; release: () => void } {
    let releaseTurn!: () => void;
    const turn = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    const ready = this.tail;
    this.tail = this.tail.then(() => turn);
    let released = false;
    return {
      ready,
      release: () => {
        if (released) return;
        released = true;
        releaseTurn();
      },
    };
  }
}

/**
 * Pure Task B inclusion decision shared by the run loop and its tests (B03-M1).
 * A seed mints a Task B row only when the sampler stratified it for Task B
 * (`seed.includeTaskB`), the intent/payload rules hold, and the category still
 * has Task B quota capacity. Normal runs additionally require Task A demand;
 * export-only/resume replays are independent of Task A quota.
 */
export function deriveNeedB(
  input: {
    seed: Pick<ScenarioSeed, 'includeTaskB' | 'intent' | 'solveResponse'>;
    needA: boolean;
    taskBCapacity: boolean;
    exportOnly: boolean;
  }
): boolean {
  const { seed, needA, taskBCapacity, exportOnly } = input;
  return (
    (exportOnly || needA) &&
    seed.includeTaskB &&
    seed.intent !== 'abstain' &&
    seed.solveResponse !== null &&
    taskBCapacity
  );
}

export interface ResumeDedupRebuildResult {
  /** Checkpoint rows re-admitted into the dedup state (full rejection rules applied). */
  rebuilt: number;
  /** Fully-passed checkpoint rows that no longer pass dedup admission (regenerate/drop). */
  rejectedPriorIds: string[];
}

/**
 * R2-DELTA-4 · Rebuilds the resumed dedup state deterministically from the
 * checkpoint rows that would actually be admitted (current contract +
 * fingerprint, all APIGen stages passed), re-applying the FULL rejection rules
 * via `checkAndAdd` instead of the rejection-bypassing `seed()`:
 * exact duplicates, near-duplicates, golden-eval overlap, and the min-length
 * rule all stay enforced on resume, in deterministic sampled-seed order —
 * matching the `AdmissionQueue`'s deterministic admission semantics.
 *
 * Rows whose Task A passed but that lost the later quota race are still
 * re-seeded (their admission cannot be inferred from the checkpoint alone);
 * this keeps over-rejection bounded and documented rather than silently
 * diverging from the exported set.
 */
export function rebuildResumeDedupState(
  deduplicator: QueryDeduplicator,
  priorMap: ReadonlyMap<string, CheckpointEntry>,
  seeds: readonly ScenarioSeed[],
  contractVersion: string
): ResumeDedupRebuildResult {
  const rejectedPriorIds: string[] = [];
  let rebuilt = 0;
  for (const seed of seeds) {
    const prior = priorMap.get(seed.scenarioId);
    if (!prior) continue;
    const priorIsCurrent =
      prior.contractVersion === contractVersion &&
      prior.goldDslHash === computeSeedFingerprint(seed.goldDsl);
    if (!priorIsCurrent) continue;
    if (isRetryableCheckpointFailure(prior)) continue;
    const admission = deduplicator.checkAndAdd(seed.category, prior.userQuery);
    if (!admission.ok) {
      rejectedPriorIds.push(seed.scenarioId);
      continue;
    }
    rebuilt++;
  }
  return { rebuilt, rejectedPriorIds: rejectedPriorIds.sort(compareCodeUnit) };
}

function isRetryableCheckpointFailure(entry: CheckpointEntry): boolean {
  if ((entry.attempt ?? 0) >= MAX_SEED_ATTEMPTS) return false;
  if (!entry.stage1Ok || !entry.stage2Ok || entry.stage3TaskAVerdict !== 'PASS') return true;
  return entry.stage3TaskBVerdict === 'FAIL';
}

/**
 * Pure quota decision shared by the run loop and its tests. The documented
 * hackathon cut-line is only honoured when explicitly accepted.
 */
export function resolveQuotaOutcome(
  totalA: number,
  totalB: number,
  quota: QuotaTarget,
  mode: SynthMode,
  acceptCutLine: boolean,
  acceptPartialQuota = false
): { ok: boolean; cutLineFreeze: boolean; partialQuotaWaiver: boolean; message: string } {
  if (totalA === quota.taskATotal && totalB === quota.taskBTotal) {
    return { ok: true, cutLineFreeze: false, partialQuotaWaiver: false, message: '' };
  }
  const withinCutLine =
    acceptCutLine &&
    mode === 'full' &&
    totalA >= 4000 &&
    totalA <= 5000 &&
    totalB >= 1600 &&
    totalB <= 2000;
  if (withinCutLine) {
    return {
      ok: true,
      cutLineFreeze: true,
      partialQuotaWaiver: false,
      message: `Volume cut-line freeze engaged: ${totalA} Task A + ${totalB} Task B (documented in synth-summary.json).`,
    };
  }
  // Explicit human waiver for a partial-but-substantial volume; never silent.
  const withinPartialWaiver = acceptPartialQuota && mode === 'full' && totalA >= 4000 && totalB >= 1600;
  if (withinPartialWaiver) {
    return {
      ok: true,
      cutLineFreeze: false,
      partialQuotaWaiver: true,
      message: `Partial-quota waiver accepted: ${totalA} Task A + ${totalB} Task B (documented in synth-summary.json).`,
    };
  }
  return {
    ok: false,
    cutLineFreeze: false,
    partialQuotaWaiver: false,
    message: `Clean quota shortfall in mode "${mode}": got ${totalA}/${quota.taskATotal} Task A, ${totalB}/${quota.taskBTotal} Task B. Re-run with --resume.`,
  };
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffleCopy<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

/**
 * Deterministic seeded stratified audit sampling (P1 #11):
 * includes all `gemma4` rejections (up to 15), plus proportional random samples
 * spanning all 7 categories and both `dsl` & `prose` tasks.
 */
export function buildStratifiedAuditSamples(
  failedPool: readonly AuditSampleEntry[],
  passedPool: readonly AuditSampleEntry[],
  totalLimit: number = 50,
  seedNum: number = 20261208
): AuditSampleEntry[] {
  const rng = createSeededRng(seedNum);
  const selected: AuditSampleEntry[] = [];
  const usedIds = new Set<string>();

  const gemma4Fails = seededShuffleCopy(
    failedPool.filter((f) => f.judge_stage === 'stage3_gemma4'),
    rng
  );
  const otherFails = seededShuffleCopy(
    failedPool.filter((f) => f.judge_stage !== 'stage3_gemma4'),
    rng
  );
  for (const f of [...gemma4Fails, ...otherFails]) {
    if (selected.length >= Math.min(15, totalLimit)) break;
    const key = `${f.scenario_id}:${f.task}:FAIL`;
    if (usedIds.has(key)) continue;
    usedIds.add(key);
    selected.push(f);
  }

  // Build shuffled per-(category, task) strata for passing rows
  const strataQueues = new Map<string, AuditSampleEntry[]>();
  for (const cat of ALL_CATEGORIES_ORDER) {
    for (const task of ['dsl', 'prose'] as const) {
      const subset = passedPool.filter((p) => p.category === cat && p.task === task);
      strataQueues.set(`${cat}::${task}`, seededShuffleCopy(subset, rng));
    }
  }

  // Round-robin across all 7 categories and both tasks so every stratum is covered
  let progress = true;
  while (selected.length < totalLimit && progress) {
    progress = false;
    for (const cat of ALL_CATEGORIES_ORDER) {
      for (const task of ['dsl', 'prose'] as const) {
        if (selected.length >= totalLimit) break;
        const q = strataQueues.get(`${cat}::${task}`);
        if (q && q.length > 0) {
          const item = q.shift()!;
          const key = `${item.scenario_id}:${item.task}:PASS`;
          if (!usedIds.has(key)) {
            usedIds.add(key);
            selected.push(item);
          }
          progress = true;
        }
      }
    }
  }

  return selected.slice(0, totalLimit);
}

export interface CliArgs {
  mode: SynthMode;
  cover?: 5 | 100;
  waitOffPeak: boolean;
  allowPeak: boolean;
  verifyOnly: boolean;
  smokeApi: boolean;
  concurrency: number;
  acceptCutLine: boolean;
  acceptPartialQuota: boolean;
  exportOnly: boolean;
}

export function parseCliArgs(argv: string[]): CliArgs {
  let explicitMode: SynthMode | undefined;
  let cover: 5 | 100 | undefined;
  let waitOffPeak = false;
  let allowPeak = false;
  let verifyOnly = false;
  let smokeApi = false;
  let acceptCutLine = false;
  let acceptPartialQuota = false;
  let exportOnly = false;
  let concurrency = DEFAULT_OLLAMA_CONCURRENCY;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--mode') {
      const m = argv[++i];
      if (m === 'mini' || m === 'pilot' || m === 'full') explicitMode = m;
      else throw new Error(`Invalid --mode "${m ?? ''}". Expected mini | pilot | full.`);
    } else if (arg.startsWith('--mode=')) {
      const m = arg.slice('--mode='.length);
      if (m === 'mini' || m === 'pilot' || m === 'full') explicitMode = m;
      else throw new Error(`Invalid --mode "${m}". Expected mini | pilot | full.`);
    } else if (arg === '--cover') {
      const c = argv[++i];
      if (c === '5') cover = 5;
      else if (c === '100') cover = 100;
      else throw new Error(`Invalid --cover "${c ?? ''}". Expected 5 (pilot) or 100 (full).`);
    } else if (arg.startsWith('--cover=')) {
      const c = arg.slice('--cover='.length);
      if (c === '5') cover = 5;
      else if (c === '100') cover = 100;
      else throw new Error(`Invalid --cover "${c}". Expected 5 (pilot) or 100 (full).`);
    } else if (arg === '--concurrency') {
      const raw = argv[++i];
      if (raw === undefined) {
        throw new Error('--concurrency requires a value (1..3).');
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 1 || !/^\d+$/.test(raw)) {
        throw new Error(`Invalid --concurrency value. Expected positive integer <= ${MAX_OLLAMA_CONCURRENCY}.`);
      }
      concurrency = Math.min(Math.floor(parsed), MAX_OLLAMA_CONCURRENCY);
    } else if (arg === '--wait-offpeak') {
      waitOffPeak = true;
    } else if (arg === '--allow-peak') {
      allowPeak = true;
    } else if (arg === '--verify-only') {
      verifyOnly = true;
    } else if (arg === '--smoke-api') {
      smokeApi = true;
    } else if (arg === '--accept-cut-line') {
      acceptCutLine = true;
    } else if (arg === '--accept-partial-quota') {
      acceptPartialQuota = true;
    } else if (arg === '--export-only') {
      exportOnly = true;
    } else if (arg === '--resume') {
      // CheckpointStore automatically resumes from existing checkpoint.jsonl entries.
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown CLI flag "${arg}". See npm run synth:* usage in docs/steps/step-b03a-synth-pilot.md.`);
    } else {
      throw new Error(`Unexpected positional argument "${arg}".`);
    }
  }

  let mode: SynthMode;
  if (cover !== undefined && explicitMode !== undefined) {
    const coverMode: SynthMode = cover === 5 ? 'pilot' : 'full';
    if (explicitMode !== coverMode) {
      throw new Error(`Conflicting flags --mode ${explicitMode} and --cover ${cover}.`);
    }
    mode = explicitMode;
  } else if (cover !== undefined) {
    mode = cover === 5 ? 'pilot' : 'full';
  } else if (explicitMode !== undefined) {
    mode = explicitMode;
    if (explicitMode === 'pilot') cover = 5;
    else if (explicitMode === 'full') cover = 100;
  } else {
    // Default coverage is 100% (full)
    mode = 'full';
    cover = 100;
  }

  return {
    mode,
    ...(cover !== undefined ? { cover } : {}),
    waitOffPeak,
    allowPeak,
    verifyOnly,
    smokeApi,
    concurrency,
    acceptCutLine,
    acceptPartialQuota,
    exportOnly,
  };
}

function getOutputDirName(mode: SynthMode): string {
  if (mode === 'mini') return 'pilot-mini';
  return mode;
}

async function runSmokeApi(client: OllamaCloudClient): Promise<void> {
  for (const model of ['deepseek-v4.1-flash', 'gpt-oss:120b', 'gemma4'] as const) {
    if (model === 'deepseek-v4.1-flash') {
      await client.assertOrWaitPreFlight(model);
    }
    const reply = await client.chat({
      model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      temperature: 0,
      maxTokens: 64,
    });
    console.log(`[synth:smoke] ${model} -> "${reply.slice(0, 40)}"`);
  }
}

export async function runSynthCli(argv: string[]): Promise<number> {
  const args = parseCliArgs(argv);
  const rootDir = resolveRepoRoot();
  loadEnvLocal(rootDir);
  const contracts = loadContracts(rootDir);
  const outDir = join(rootDir, 'artifacts', 'datasets', getOutputDirName(args.mode));

  if (args.verifyOnly) {
    const audit = verifyExistingDatasetDir(outDir, contracts, {
      requireGoldenEval: args.mode === 'full',
      checkFullQuotas: args.mode === 'full',
    });
    if (!audit.ok) {
      console.error('[synth:verify] FAILED:');
      for (const e of audit.errors) console.error(`  - ${e}`);
      return 1;
    }
    for (const w of audit.warnings) console.warn('[synth:verify] WARN:', w);
    console.log('[synth:verify] OK:', JSON.stringify(audit.stats));
    return 0;
  }

  const client = new OllamaCloudClient({
    concurrency: args.concurrency,
    allowPeak: args.allowPeak,
    waitOffPeak: args.waitOffPeak,
    onLog: (msg) => console.log(msg),
  });
  console.log(`[synth:${args.mode}] Ollama request concurrency = ${args.concurrency}`);

  if (args.smokeApi) {
    await runSmokeApi(client);
    return 0;
  }

  if (args.mode === 'full' && (!contracts.goldenEval || contracts.goldenEval.length === 0)) {
    throw new Error(
      'Cannot run synth:full before contracts/golden-eval.jsonl (B05 Phase A) exists (I8 / QG3).'
    );
  }

  // Pre-flight UTC off-peak guard for DeepSeek (skipped for local checkpoint replay)
  if (!args.exportOnly) {
    await client.assertOrWaitPreFlight('deepseek-v4.1-flash');
  }

  const runner = createRelateGraphRunner(join(rootDir, 'data', 'pokedex.rl'));
  const quota = getQuotaTarget(args.mode);
  const { seeds, heldOutGoldenPairs } = await sampleScenarioSeeds({
    mode: args.mode,
    runner,
    goldenEval: contracts.goldenEval,
  });

  console.log(
    `[synth:${args.mode}] Sampled ${seeds.length} scenario seeds (heldOutGoldenPairs=${heldOutGoldenPairs}).`
  );

  mkdirSync(outDir, { recursive: true });
  const checkpointPath = join(outDir, 'checkpoint.jsonl');
  const checkpoint = new CheckpointStore(checkpointPath);
  const priorMap = checkpoint.loadCompleted();

  const deduplicator = new QueryDeduplicator({ goldenEval: contracts.goldenEval });
  const judgeTelemetry = new JudgeTelemetryTracker();
  const admissionQueue = new AdmissionQueue();
  // R2-DELTA-4: rebuild resumed dedup state deterministically from the
  // actually-admitted checkpoint rows before any processing (full rejection
  // rules re-applied in sampled-seed order, mirroring AdmissionQueue ordering).
  // The former in-run `deduplicator.seed()` bypass is removed.
  const dedupRebuild = rebuildResumeDedupState(
    deduplicator,
    priorMap,
    seeds,
    contracts.prompts.contract_version
  );
  for (const id of dedupRebuild.rejectedPriorIds) {
    console.warn(
      `[synth:${args.mode}] checkpoint row ${id} no longer passes dedup admission on resume; it will be re-synthesized (dropped under --export-only).`
    );
  }
  const unusablePriors = new Set(dedupRebuild.rejectedPriorIds);
  const runStartedAt = Date.now();
  const acceptedPairKeys = new Set<string>();
  const goldenPairKeys = extractGoldenPairKeys(contracts.goldenEval, { excludeIconic: true });
  let transientSeedErrors = 0;
  let staleCheckpointEntries = 0;

  const cleanTaskACounts: Record<SynthCategory, number> = {
    direct: 0,
    multi_constraint: 0,
    colloquial_slang: 0,
    impossible_empty: 0,
    out_of_scope_abstain: 0,
    multi_hop_hard: 0,
    in_domain_utility: 0,
  };
  const cleanTaskBCounts: Record<SynthCategory, number> = {
    direct: 0,
    multi_constraint: 0,
    colloquial_slang: 0,
    impossible_empty: 0,
    out_of_scope_abstain: 0,
    multi_hop_hard: 0,
    in_domain_utility: 0,
  };

  let stage1Fails = 0;
  let stage2Fails = 0;
  let dedupRejects = 0;
  let taskAAttempts = 0;
  let taskBAttempts = 0;
  let taskBPasses = 0;

  const collectedRows: DatasetRow[] = [];
  const failedAuditPool: AuditSampleEntry[] = [];
  const passedAuditPool: AuditSampleEntry[] = [];

  const seedsByCategory = new Map<SynthCategory, ScenarioSeed[]>();
  for (const s of seeds) {
    const arr = seedsByCategory.get(s.category) ?? [];
    arr.push(s);
    seedsByCategory.set(s.category, arr);
  }

  let lastProgressTotal = 0;
  const progressTick = (): void => {
    const totalA = Object.values(cleanTaskACounts).reduce((a, b) => a + b, 0);
    const totalB = Object.values(cleanTaskBCounts).reduce((a, b) => a + b, 0);
    const total = totalA + totalB;
    if (total - lastProgressTotal < 100) return;
    lastProgressTotal = total;
    const unseen =
      goldenPairKeys.size === 0
        ? null
        : [...goldenPairKeys].filter((k) => !acceptedPairKeys.has(k)).length / goldenPairKeys.size;
    const elapsedSec = Math.round((Date.now() - runStartedAt) / 1000);
    console.log(
      `[synth:${args.mode}] progress A=${totalA}/${quota.taskATotal} B=${totalB}/${quota.taskBTotal} rows=${total} elapsed=${elapsedSec}s goldenUnseen=${
        unseen === null ? 'n/a' : `${(unseen * 100).toFixed(1)}%`
      }`
    );
    if (
      args.mode === 'full' &&
      unseen !== null &&
      totalA >= Math.floor(quota.taskATotal / 2) &&
      unseen < 0.35
    ) {
      throw new SynthAbortError(
        `Golden Eval unseen-pair holdout trending to ${(unseen * 100).toFixed(1)}% (< 35% export gate) after ${totalA} Task A rows; aborting before further spend.`
      );
    }
  };

  const processOneSeed = async (
    category: SynthCategory,
    seed: ScenarioSeed,
    idx: number,
    targetA: number,
    targetB: number
  ): Promise<void> => {
    const ticket = admissionQueue.reserve();
    let released = false;
    const releaseTicket = (): void => {
      if (released) return;
      released = true;
      ticket.release();
    };

    const rawPrior = unusablePriors.has(seed.scenarioId)
      ? undefined
      : priorMap.get(seed.scenarioId);
    const seedFingerprint = computeSeedFingerprint(seed.goldDsl);
    const priorIsCurrent =
      rawPrior !== undefined &&
      rawPrior.contractVersion === contracts.prompts.contract_version &&
      rawPrior.goldDslHash === seedFingerprint;
    if (rawPrior && !priorIsCurrent) {
      staleCheckpointEntries++;
      if (staleCheckpointEntries <= 3) {
        console.warn(
          `[synth:${args.mode}] ignoring stale checkpoint entry ${seed.scenarioId} (contract/fingerprint mismatch); it will be regenerated.`
        );
      }
    }
    const prior =
      priorIsCurrent && (args.exportOnly || !isRetryableCheckpointFailure(rawPrior))
        ? rawPrior
        : undefined;
    const nextAttempt = (priorIsCurrent ? (rawPrior?.attempt ?? 0) : 0) + 1;
    const teacher = prior?.teacherModel ?? assignTeacherModel(category, idx, args.mode);

    const appendCheckpoint = (
      entry: Omit<CheckpointEntry, 'contractVersion' | 'goldDslHash' | 'attempt'>
    ): void => {
      checkpoint.append({
        ...entry,
        contractVersion: contracts.prompts.contract_version,
        goldDslHash: seedFingerprint,
        attempt: nextAttempt,
      });
    };

    const runSeedBody = async (): Promise<void> => {
    // Replay-only: never spend API on seeds that have no checkpoint entry.
    if (args.exportOnly && !prior) return;
    let userQuery: string;
    let stage1AOk = false;
    let stage2AOk = false;
    let stage3AVerdict: 'PASS' | 'FAIL' = 'FAIL';
    let stage3AReason = 'FORMAT_OR_LENGTH';

    if (prior) {
      taskAAttempts++;
      userQuery = prior.userQuery;
      stage1AOk = prior.stage1Ok;
      stage2AOk = prior.stage2Ok;
      stage3AVerdict = prior.stage3TaskAVerdict;
      stage3AReason = prior.stage3TaskAReason;
      if (!stage1AOk) stage1Fails++;
      else if (!stage2AOk) stage2Fails++;
      else {
        judgeTelemetry.record(prior.teacherModel, {
          verdict: stage3AVerdict,
          reason_code: stage3AReason as 'OK',
          notes: '',
        });
      }
      if (prior.stage3TaskBVerdict) {
        taskBAttempts++;
        if (prior.stage3TaskBVerdict === 'PASS') taskBPasses++;
        judgeTelemetry.record(prior.teacherModel, {
          verdict: prior.stage3TaskBVerdict,
          reason_code: (prior.stage3TaskBReason ?? 'OK') as 'OK',
          notes: '',
        });
      }
    } else {
      taskAAttempts++;
      userQuery = await synthesizeTaskAUserQuery(client, seed, teacher);

      await ticket.ready;
      const dedupRes = deduplicator.checkAndAdd(category, userQuery);
      releaseTicket();
      if (!dedupRes.ok) {
        dedupRejects++;
        appendCheckpoint({
          scenarioId: seed.scenarioId,
          teacherModel: teacher,
          userQuery,
          stage1Ok: false,
          stage2Ok: false,
          stage3TaskAVerdict: 'FAIL',
          stage3TaskAReason: 'FORMAT_OR_LENGTH',
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const s1 = validateTaskAStage1(seed.goldDsl, userQuery, {
        sessionSettings: seed.sessionSettings,
        styleRegister: seed.styleRegister,
        intent: seed.intent,
        category,
      });
      stage1AOk = s1.ok;
      if (!s1.ok) stage1Fails++;

      const s2 = stage1AOk ? await validateTaskAStage2(seed, runner) : { ok: false, errors: [] };
      stage2AOk = s2.ok;
      if (stage1AOk && !s2.ok) stage2Fails++;
      // Distinguish deterministic stage failures from real gemma4 verdicts in the checkpoint.
      if (!stage1AOk) stage3AReason = 'STAGE1_FORMAT';
      else if (!stage2AOk) stage3AReason = 'STAGE2_EXEC';

      if (stage1AOk && stage2AOk) {
        const jv = await judgeTaskAWithGemma4(client, seed, userQuery);
        stage3AVerdict = jv.verdict;
        stage3AReason = jv.reason_code;
        judgeTelemetry.record(teacher, jv);
      }
    }

    if (!prior && stage3AVerdict !== 'PASS') {
      appendCheckpoint({
        scenarioId: seed.scenarioId,
        teacherModel: teacher,
        userQuery,
        stage1Ok: stage1AOk,
        stage2Ok: stage2AOk,
        stage3TaskAVerdict: stage3AVerdict,
        stage3TaskAReason: stage3AReason,
        timestamp: new Date().toISOString(),
      });
      failedAuditPool.push({
        scenario_id: seed.scenarioId,
        task: 'dsl',
        category,
        style_register: seed.styleRegister,
        verdict: 'FAIL',
        judge_stage: !stage1AOk ? 'stage1' : !stage2AOk ? 'stage2' : 'stage3_gemma4',
        reason_code: stage3AReason,
        user_query: userQuery,
        gold_dsl: seed.goldDsl,
      });
      return;
    }

    if (prior && (prior.stage3TaskAVerdict !== 'PASS' || !prior.stage1Ok || !prior.stage2Ok)) {
      failedAuditPool.push({
        scenario_id: seed.scenarioId,
        task: 'dsl',
        category,
        style_register: seed.styleRegister,
        verdict: 'FAIL',
        judge_stage: !prior.stage1Ok ? 'stage1' : !prior.stage2Ok ? 'stage2' : 'stage3_gemma4',
        reason_code: stage3AReason,
        user_query: userQuery,
        gold_dsl: seed.goldDsl,
      });
      return;
    }

    // Prior rows were already re-admitted into dedup state deterministically by
    // rebuildResumeDedupState; no per-seed bypass happens here (R2-DELTA-4).

    const needA = cleanTaskACounts[category] < targetA;
    const needB = deriveNeedB({
      seed,
      needA,
      taskBCapacity: cleanTaskBCounts[category] < targetB,
      exportOnly: args.exportOnly,
    });

    let proseText = prior?.proseText;
    let nonce = prior?.nonce;
    let taskBPassed = prior?.stage3TaskBVerdict === 'PASS';
    let stage3BReason = prior?.stage3TaskBReason ?? 'OK';
    let ranTaskBNow = false;

    let proseStageFail: 'stage1' | 'stage2' | 'stage3_gemma4' = 'stage3_gemma4';
    if (needB && seed.solveResponse && !prior?.proseText && !args.exportOnly) {
      ranTaskBNow = true;
      taskBAttempts++;
      nonce = generateHexNonce();
      const serialized = serializeBrainPayload(seed.solveResponse.brainPayload, nonce);
      proseText = await synthesizeTaskBProse(
        client,
        contracts.prompts,
        seed,
        userQuery,
        serialized,
        teacher
      );

      const sb1 = validateTaskBStage1(
        proseText,
        seed.solveResponse.brainPayload,
        serialized,
        userQuery
      );
      const sb2 = sb1.ok
        ? await validateTaskBStage2(seed, seed.solveResponse.brainPayload, runner)
        : { ok: false, errors: [] };

      if (sb1.ok && sb2.ok) {
        const jvb = await judgeTaskBWithGemma4(
          client,
          seed,
          userQuery,
          serialized,
          proseText
        );
        taskBPassed = jvb.verdict === 'PASS';
        stage3BReason = jvb.reason_code;
        judgeTelemetry.record(teacher, jvb);
        if (taskBPassed) taskBPasses++;
      } else {
        taskBPassed = false;
        proseStageFail = !sb1.ok ? 'stage1' : 'stage2';
        stage3BReason = 'EMPTY_HALLUCINATION';
      }
    }

    if (!prior || ranTaskBNow) {
      appendCheckpoint({
        scenarioId: seed.scenarioId,
        teacherModel: teacher,
        userQuery,
        ...(proseText ? { proseText } : {}),
        stage1Ok: stage1AOk,
        stage2Ok: stage2AOk,
        stage3TaskAVerdict: stage3AVerdict,
        stage3TaskAReason: stage3AReason,
        ...(needB
          ? {
              stage3TaskBVerdict: taskBPassed ? 'PASS' : 'FAIL',
              stage3TaskBReason: stage3BReason,
              nonce,
            }
          : {}),
        timestamp: new Date().toISOString(),
      });
    }

    if (needB && !taskBPassed) {
      failedAuditPool.push({
        scenario_id: seed.scenarioId,
        task: 'prose',
        category,
        style_register: seed.styleRegister,
        verdict: 'FAIL',
        judge_stage: proseStageFail,
        reason_code: stage3BReason,
        user_query: userQuery,
        solver_status: seed.solveResponse?.status,
        assistant_prose: proseText,
      });
    }

    // Synchronously re-check quota invariants after async waits
    const commitNeedA = cleanTaskACounts[category] < targetA;
    const commitNeedB =
      (args.exportOnly || commitNeedA) &&
      needB &&
      taskBPassed &&
      proseText &&
      nonce &&
      seed.solveResponse &&
      cleanTaskBCounts[category] < targetB;
    // Never admit Task A if paired Task B failed Stage 1/2/3 verification (e.g. corrupted user_query).
    // In replay-only mode Task A is accepted even when Task B was never generated.
    const acceptTaskA = commitNeedA && (args.exportOnly || !needB || Boolean(commitNeedB));

    if (acceptTaskA) {
      cleanTaskACounts[category]++;
      if (seed.entityPairKey) acceptedPairKeys.add(seed.entityPairKey);
      collectedRows.push({
        id: `${seed.scenarioId}_dsl`,
        scenario_id: seed.scenarioId,
        task: 'dsl',
        intent: seed.intent,
        category,
        teacher_model: teacher,
        contract_version: contracts.prompts.contract_version,
        messages: [
          { role: 'system', content: contracts.prompts.tasks.dsl.system_prompt },
          { role: 'user', content: userQuery },
          { role: 'assistant', content: seed.goldDsl },
        ],
        trace: {
          split_group_key: seed.splitGroupKey,
          style_register: seed.styleRegister,
          apigen_judge_model: 'gemma4',
          apigen_verdict: 'PASS',
        },
      });

      passedAuditPool.push({
        scenario_id: seed.scenarioId,
        task: 'dsl',
        category,
        style_register: seed.styleRegister,
        verdict: 'PASS',
        judge_stage: 'stage3_gemma4',
        reason_code: 'OK',
        user_query: userQuery,
        gold_dsl: seed.goldDsl,
      });
    }

    if (commitNeedB && proseText && nonce && seed.solveResponse) {
      cleanTaskBCounts[category]++;
      const serialized = serializeBrainPayload(seed.solveResponse.brainPayload, nonce);
      collectedRows.push({
        id: `${seed.scenarioId}_prose`,
        scenario_id: seed.scenarioId,
        task: 'prose',
        intent: seed.intent,
        category,
        teacher_model: teacher,
        contract_version: contracts.prompts.contract_version,
        messages: [
          { role: 'system', content: contracts.prompts.tasks.prose.system_prompt },
          { role: 'user', content: `${userQuery}\n\n${serialized}` },
          { role: 'assistant', content: proseText },
        ],
        trace: {
          split_group_key: seed.splitGroupKey,
          style_register: seed.styleRegister,
          apigen_judge_model: 'gemma4',
          apigen_verdict: 'PASS',
          nonce,
          solver_status: seed.solveResponse.status,
          total_solutions: seed.solveResponse.total_solutions,
          shown: seed.solveResponse.brainPayload.shown,
        },
      });

      passedAuditPool.push({
        scenario_id: seed.scenarioId,
        task: 'prose',
        category,
        style_register: seed.styleRegister,
        verdict: 'PASS',
        judge_stage: 'stage3_gemma4',
        reason_code: 'OK',
        user_query: userQuery,
        solver_status: seed.solveResponse.status,
        assistant_prose: proseText,
      });
    }
    progressTick();
    };
    try {
      await runSeedBody();
    } finally {
      releaseTicket();
    }
  };

  const processCategory = async (category: SynthCategory): Promise<void> => {
    // Prioritize includeTaskB scenarios first while preserving interleaved intent ratios within each tier
    const rawPool = seedsByCategory.get(category) ?? [];
    const pool = [
      ...rawPool.filter((s) => s.includeTaskB),
      ...rawPool.filter((s) => !s.includeTaskB),
    ];
    const targetA = quota.categoryTaskACounts[category];
    const targetB = quota.categoryTaskBCounts[category];

    let cursor = 0;
    while (
      (cleanTaskACounts[category] < targetA || cleanTaskBCounts[category] < targetB) &&
      cursor < pool.length
    ) {
      const remA = Math.max(0, targetA - cleanTaskACounts[category]);
      const remB = Math.max(0, targetB - cleanTaskBCounts[category]);
      // Wave width bounded by remaining Task B (during B phase) or remaining Task A (after B met)
      // so parallel waves never overshoot quotas or issue unnecessary Task B API calls.
      const phaseTarget = remB > 0 ? remB : remA;
      const waveSize = Math.min(args.concurrency, Math.max(1, phaseTarget), pool.length - cursor);
      const batch = pool.slice(cursor, cursor + waveSize);
      const startIdx = cursor;
      cursor += waveSize;

      await Promise.all(
        batch.map((seed, offset) =>
          processOneSeed(category, seed, startIdx + offset, targetA, targetB).catch((err) => {
            if (
              err instanceof OffPeakBlockedError ||
              err instanceof OllamaAuthOrQuotaError ||
              err instanceof SynthAbortError
            ) {
              throw err;
            }
            transientSeedErrors++;
            console.warn(
              `[synth:${args.mode}] seed ${seed.scenarioId} failed transiently (retryable on resume): ${
                err instanceof Error ? (err.stack ?? err.message) : String(err)
              }`
            );
          })
        )
      );
    }
  };

  try {
    await Promise.all(
      (
        [
          'multi_hop_hard',
          'impossible_empty',
          'in_domain_utility',
          'direct',
          'multi_constraint',
          'colloquial_slang',
          'out_of_scope_abstain',
        ] as const
      ).map((cat) => processCategory(cat))
    );
  } catch (err) {
    if (err instanceof OffPeakBlockedError) {
      console.error(`[synth] Stopped cleanly at UTC off-peak boundary: ${err.message}`);
      return OFFPEAK_EXIT_CODE;
    }
    throw err;
  }

  // Deterministic ordering across parallel categories/waves before split & export
  // Deterministic ordering across parallel categories/waves before split & export
  // (code-unit comparator: host-locale independent, B03-M3)
  collectedRows.sort((a, b) => compareCodeUnit(a.scenario_id, b.scenario_id) || compareCodeUnit(a.task, b.task));
  failedAuditPool.sort((a, b) => compareCodeUnit(a.scenario_id, b.scenario_id) || compareCodeUnit(a.task, b.task));
  passedAuditPool.sort((a, b) => compareCodeUnit(a.scenario_id, b.scenario_id) || compareCodeUnit(a.task, b.task));

  // Verify quotas met (or an explicitly accepted cut-line / documented human waiver)
  const totalA = collectedRows.filter((r) => r.task === 'dsl').length;
  const totalB = collectedRows.filter((r) => r.task === 'prose').length;
  const quotaOutcome = resolveQuotaOutcome(
    totalA,
    totalB,
    quota,
    args.mode,
    args.acceptCutLine,
    args.acceptPartialQuota
  );
  const cutLineFreeze = quotaOutcome.cutLineFreeze;
  const partialQuotaWaiver = quotaOutcome.partialQuotaWaiver;
  if (!quotaOutcome.ok) throw new Error(quotaOutcome.message);
  if (quotaOutcome.message) console.warn(`[synth:${args.mode}] ${quotaOutcome.message}`);
  if (transientSeedErrors > 0) {
    console.warn(`[synth:${args.mode}] ${transientSeedErrors} seed(s) failed transiently; retry on next --resume.`);
  }
  if (staleCheckpointEntries > 0) {
    console.warn(`[synth:${args.mode}] ${staleCheckpointEntries} stale checkpoint entr(ies) were ignored and regenerated.`);
  }

  const teacherSummary = judgeTelemetry.summary();
  const totalAudited = Object.values(teacherSummary).reduce((acc, t) => acc + t.attempted, 0);
  const totalPassed = Object.values(teacherSummary).reduce((acc, t) => acc + t.passed, 0);
  const overallJudgePassRate =
    totalAudited === 0 ? 1 : Number((totalPassed / totalAudited).toFixed(4));

  const auditSamples = buildStratifiedAuditSamples(failedAuditPool, passedAuditPool, 50, 20261208);

  const exported = exportDatasetArtifacts({
    outDir,
    mode: args.mode,
    imatrixLineCount: quota.imatrixLines,
    allowDocumentedCutLine: cutLineFreeze,
    allowPartialQuotaWaiver: partialQuotaWaiver,
    contracts,
    rows: collectedRows,
    telemetryReport: {
      ollama_concurrency: args.concurrency,
      cut_line_freeze: cutLineFreeze,
      partial_quota_waiver: partialQuotaWaiver,
      apigen_telemetry: {
        task_a_attempts: taskAAttempts,
        task_b_attempts: taskBAttempts,
        task_b_passes: taskBPasses,
        dedup_rejects: dedupRejects,
        stage1_fails: stage1Fails,
        stage2_fails: stage2Fails,
        overall_stage3_pass_rate: overallJudgePassRate,
        by_teacher: teacherSummary,
      },
      held_out_golden_pairs: heldOutGoldenPairs,
      manual_audit_samples_count: auditSamples.length,
    },
  });

  // Save manual audit sample sheet for human inspection (gitignored under artifacts/datasets/)
  writeFileSync(
    join(outDir, 'manual-audit-samples.json'),
    `${JSON.stringify(auditSamples, null, 2)}\n`,
    'utf8'
  );

  console.log(
    `[synth:${args.mode}] Complete -> ${exported.trainPath} (${exported.audit.stats.trainRows} train / ${exported.audit.stats.valRows} val / ${exported.audit.stats.testRows} test, ${exported.audit.stats.imatrixLines} imatrix, stage3_pass=${(overallJudgePassRate * 100).toFixed(1)}%)`
  );
  return 0;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runSynthCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('[synth] Fatal error:', err);
      process.exit(1);
    });
}
