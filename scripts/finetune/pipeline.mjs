/**
 * B04b operator commands. Network and SSH stay behind ctx.deps so tests never call RunPod.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  PRODUCTION_MIN_GGUF_BYTES,
  SILLY_BRAIN_FILENAME,
  assertArtifactName,
  assertReportArtifacts,
  commitPart,
  expectedFetchNames,
  preparePartial,
  sha256File,
  verifyArtifactFile,
} from './artifacts.mjs';
import { PUBLISH_ENV, REQUIRED_ENV, missingEnv } from './args.mjs';
import { CliError, isAlreadyGone } from './errors.mjs';
import { withRetry } from './retry.mjs';
import {
  applyEvent,
  createRunId,
  decideLaunch,
  decidePublish,
  decideResume,
  decideTeardown,
  emptyState,
  findBlockingRun,
  hasLivePod,
} from './state.mjs';

const OPTIONAL_REPORTS = [
  'token-ledger.json',
  'train-metadata.json',
  'smoke-results.json',
  'qualitative-compare.json',
  'run.log',
];

function iso(ctx) {
  return ctx.now().toISOString();
}

function logFor(ctx, state) {
  return state?.run_id ? ctx.logger.child(state.run_id) : ctx.logger;
}

function finish(ctx, state, step, extra = {}) {
  logFor(ctx, state).info(step, 'done', { result: 'ok', phase: state?.phase ?? 'none', ...extra });
  return { code: 0, state, ...extra };
}

function asCli(err, step) {
  if (err instanceof CliError) {
    if (!err.step || err.step === 'cli') err.step = step;
    return err;
  }
  if (err?.code === 'POD_ACTIVE' || err?.code === 'RUNPOD_COMMUNITY_FORBIDDEN') {
    return new CliError(err.code, err.message, {
      step,
      exitCode: err.exitCode ?? (err.code === 'POD_ACTIVE' ? 10 : 1),
      category: 'policy',
    });
  }
  const wrapped = new CliError('EXTERNAL', err?.message ?? String(err), { step });
  if (err?.status) wrapped.status = err.status;
  return wrapped;
}

function requireEnv(env, keys, step) {
  const missing = missingEnv(env, keys);
  if (missing.length === 0) return;
  throw new CliError(
    'ENV',
    `Missing ${missing.join(', ')}. Copy .env.example to .env.local and fill docs/asset/HUMAN-SETUP.md §§3–4a. Values are not printed.`,
    { step },
  );
}

function isTerminatedStatus(pod) {
  return String(pod?.desiredStatus ?? '').toUpperCase() === 'TERMINATED';
}

function isPokebreederPod(pod) {
  return String(pod?.name ?? '').startsWith('pokebreeder-');
}

function trainOpts(ctx, state) {
  return {
    dataset: state.dataset,
    dataDir: `artifacts/datasets/${state.dataset}`,
    disableStage2Qat: ctx.args.disableStage2Qat,
    exportQ4KS: ctx.args.exportQ4KS,
    exportQ3KM: ctx.args.exportQ3KM,
    forwardR2: false,
  };
}

function modelsPath(ctx, filename) {
  return join(ctx.rootDir, 'artifacts', 'models', filename);
}

function loadOrCreate(ctx) {
  if (ctx.args.runId) {
    return ctx.store.load(ctx.args.runId) ?? emptyState(ctx.args.runId, ctx.args.dataset);
  }
  const active = ctx.store.loadActive();
  if (active && active.dataset === ctx.args.dataset && active.phase !== 'torn_down') return active;
  return emptyState(createRunId(ctx.args.dataset, ctx.now()), ctx.args.dataset);
}

function adoptPod(ctx, state) {
  if (!ctx.args.podId) return state;
  if (state.pod?.id && state.pod.id !== ctx.args.podId && state.pod.terminated !== true && state.phase !== 'torn_down') {
    throw new CliError(
      'POD_ACTIVE',
      `run_id=${state.run_id} is bound to pod ${state.pod.id}, not ${ctx.args.podId}.`,
      { step: 'resume' },
    );
  }
  if (state.pod?.id === ctx.args.podId && state.pod.terminated !== true) return state;
  return applyEvent(state, { type: 'POD_CREATED', pod: { id: ctx.args.podId } }, iso(ctx));
}

async function collectChecks(ctx) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  const major = ctx.deps.nodeMajor();
  add('node', major >= 22, `v${major}`);
  for (const key of REQUIRED_ENV) {
    const present = !missingEnv(ctx.env, [key]).length;
    add(`env.${key}`, present, present ? 'present' : 'missing');
  }
  add('ssh_pubkey', ctx.deps.sshPubKeyExists(), ctx.deps.sshPubKeyExists() ? 'present' : 'missing ~/.ssh/id_ed25519.pub');
  const data = ctx.deps.datasetReady(ctx.rootDir, ctx.args.dataset);
  add('dataset', data.ok, data.ok ? ctx.args.dataset : `missing ${data.missing.join(', ')}`);
  let contractVersion = null;
  try {
    contractVersion = ctx.deps.readContractVersion(ctx.rootDir);
    add('contract_version', true, contractVersion);
  } catch (err) {
    add('contract_version', false, err.message);
  }
  add('cloud_policy', true, 'SECURE only; COMMUNITY skipped');
  const blocking = findBlockingRun(ctx.store.list(), null);
  add('active_pod', true, blocking ? `pod ${blocking.pod.id} already active for ${blocking.run_id}; launch will reattach or refuse` : 'none');
  return { checks, contractVersion };
}

function throwIfChecksFailed(checks, step) {
  const failed = checks.filter((check) => !check.ok);
  if (failed.length === 0) return;
  const envish = failed.some((check) => check.name.startsWith('env.') || check.name === 'ssh_pubkey' || check.name === 'dataset' || check.name === 'node' || check.name === 'contract_version');
  throw new CliError(
    envish ? 'ENV' : 'USER',
    `Preflight failed: ${failed.map((check) => `${check.name} (${check.detail})`).join('; ')}`,
    { step },
  );
}

async function runPreflight(ctx) {
  const { checks, contractVersion } = await collectChecks(ctx);
  const log = ctx.logger;
  for (const check of checks) {
    log.info('preflight', `${check.name} ${check.ok ? 'ok' : 'FAIL'} ${check.detail}`.trim(), { check: check.name, ok: check.ok });
  }
  throwIfChecksFailed(checks, 'preflight');
  requireEnv(ctx.env, REQUIRED_ENV, 'preflight');
  return { checks, contractVersion };
}

function buildPlan(ctx, contractVersion) {
  const names = contractVersion
    ? expectedFetchNames(contractVersion, {
        exportQ4KS: ctx.args.exportQ4KS === '1',
        exportQ3KM: ctx.args.exportQ3KM === '1',
      })
    : [];
  return {
    cloud: 'SECURE',
    communityAttempted: false,
    gpu: ctx.args.gpu,
    dataset: ctx.args.dataset,
    exportQ4KS: ctx.args.exportQ4KS,
    exportQ3KM: ctx.args.exportQ3KM,
    publishAfterVerify: true,
    forwardR2ToPod: false,
    steps: ['preflight', 'launch', 'watch', 'fetch', 'publish', 'teardown'],
    artifacts: names,
  };
}

async function refreshSsh(ctx, state) {
  if (!state.pod?.id) return state;
  const endpoint = await ctx.deps.refreshSsh(state.pod.id);
  return applyEvent(state, { type: 'SSH_REFRESH', pod: endpoint }, iso(ctx));
}

async function safeTerminate(ctx, state) {
  if (!state?.pod?.id) return;
  try {
    await ctx.deps.terminate(state.pod.id);
  } catch (err) {
    if (isAlreadyGone(err)) return;
    logFor(ctx, state).error(
      'teardown',
      `Failed to terminate pod ${state.pod.id}: ${err.message}. Run: node scripts/finetune/cli.mjs teardown --pod-id ${state.pod.id} --yes`,
    );
  }
}

async function continueOnPod(ctx, state) {
  const log = logFor(ctx, state);
  let probe = { pid: null, pid_alive: false, run_log_bytes: 0, report_present: false, merged_present: false };
  try {
    probe = await ctx.deps.probe(state.pod);
    state = applyEvent(state, { type: 'CHECKPOINT', checkpoints: probe }, iso(ctx));
    ctx.store.save(state);
  } catch (err) {
    if (state.steps.setup === 'done') {
      throw new CliError(
        'EXTERNAL',
        `Could not probe pod ${state.pod.id} after setup (${err.message}). Refusing to start a second trainer.`,
        { step: 'launch' },
      );
    }
    log.warn('launch', `Could not probe the pod yet: ${err.message}`);
  }
  if (probe.pid_alive) {
    log.info('launch', `Already running pid=${probe.pid ?? '-'} log_offset=${probe.run_log_bytes}. Next: node scripts/finetune/cli.mjs watch`);
    return finish(ctx, state, 'launch', { action: 'watch', logOffset: probe.run_log_bytes });
  }
  if (probe.report_present) {
    state = applyEvent(state, { type: 'EXPORT_DONE' }, iso(ctx));
    ctx.store.save(state);
    log.info('launch', 'training-report.json is already on the pod. Next: node scripts/finetune/cli.mjs fetch');
    return finish(ctx, state, 'launch', { action: 'fetch' });
  }
  if (state.steps.setup !== 'done') {
    try {
      await ctx.deps.setup(state.pod, trainOpts(ctx, state));
      state = applyEvent(state, { type: 'SETUP_DONE' }, iso(ctx));
      ctx.store.save(state);
    } catch (err) {
      log.error('launch', `Setup failed on pod ${state.pod.id}. Terminating it so it does not keep billing.`);
      await safeTerminate(ctx, state);
      state = applyEvent(state, { type: 'TEARDOWN_DONE' }, iso(ctx));
      state.last_error = { step: 'launch', message: err.message };
      ctx.store.save(state);
      throw asCli(err, 'launch');
    }
  }
  try {
    const started = await ctx.deps.startJob(state.pod, trainOpts(ctx, state));
    state = applyEvent(state, { type: 'TRAIN_START', pid: started.pid }, iso(ctx));
    ctx.store.save(state);
    log.info(
      'launch',
      started.alreadyRunning
        ? 'Remote job was already running. Did not start a second one.'
        : `Started detached training pid=${started.pid ?? 'unknown'}.`,
    );
  } catch (err) {
    state = applyEvent(state, { type: 'FAIL', step: 'run', message: err.message }, iso(ctx));
    ctx.store.save(state);
    throw asCli(err, 'launch');
  }
  log.info('launch', 'Pod is billing. Next: node scripts/finetune/cli.mjs watch   (Ctrl+C does not terminate.)');
  return finish(ctx, state, 'launch', { action: 'start' });
}

async function preflight(ctx) {
  const { checks, contractVersion } = await runPreflight(ctx);
  let state = loadOrCreate(ctx);
  state = applyEvent(state, { type: 'PREFLIGHT_OK' }, iso(ctx));
  ctx.store.save(state);
  logFor(ctx, state).info('preflight', 'preflight passed', { result: 'ok', checks: checks.length, contract_version: contractVersion });
  return finish(ctx, state, 'preflight', { contractVersion });
}

async function launch(ctx) {
  const { contractVersion } = await runPreflight(ctx);
  let state = loadOrCreate(ctx);
  state = applyEvent(state, { type: 'PREFLIGHT_OK' }, iso(ctx));
  ctx.store.save(state);
  const log = logFor(ctx, state);
  if (ctx.dryRun) {
    const plan = buildPlan(ctx, contractVersion);
    log.info('launch', 'Dry run: Secure Cloud deploy only. Community Cloud is not attempted.', plan);
    return finish(ctx, state, 'launch', { plan, communityAttempted: false });
  }
  requireEnv(ctx.env, ['RUNPOD_API_KEY'], 'launch');
  const foreign = findBlockingRun(ctx.store.list(), state.run_id);
  if (foreign) {
    throw new CliError(
      'POD_ACTIVE',
      `Pod ${foreign.pod.id} is already active for run_id=${foreign.run_id}. Refusing to launch a second pod. Reattach: node scripts/finetune/cli.mjs resume --run-id ${foreign.run_id}`,
      { step: 'launch' },
    );
  }
  const remote = await ctx.deps.listRemotePods();
  const remoteLive = remote.filter((pod) => isPokebreederPod(pod) && !isTerminatedStatus(pod));
  const decision = decideLaunch(state);
  if (decision.action === 'reattach') {
    log.info('launch', `Reattaching to pod ${decision.podId}. Not launching a second pod.`);
    state = await refreshSsh(ctx, state);
    ctx.store.save(state);
    return continueOnPod(ctx, state);
  }
  const otherRemote = remoteLive.filter((pod) => pod.id !== state.pod?.id);
  if (otherRemote.length > 0) {
    const pod = otherRemote[0];
    throw new CliError(
      'POD_ACTIVE',
      `RunPod already lists pod ${pod.id} (${pod.desiredStatus ?? 'unknown'}, ${pod.name}). Refusing to launch a second pod. Reattach: node scripts/finetune/cli.mjs resume --pod-id ${pod.id}`,
      { step: 'launch' },
    );
  }
  state = applyEvent(state, { type: 'LAUNCH_START' }, iso(ctx));
  ctx.store.save(state);
  try {
    const conn = await ctx.deps.deploy({
      dataset: state.dataset,
      gpu: ctx.args.gpu,
      onPodCreated: async (pod) => {
        state = applyEvent(state, { type: 'POD_CREATED', pod }, iso(ctx));
        ctx.store.save(state);
      },
    });
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: conn }, iso(ctx));
    ctx.store.save(state);
  } catch (err) {
    if (state.pod?.id) {
      state = applyEvent(state, { type: 'FAIL', step: 'launch', message: err.message }, iso(ctx));
      ctx.store.save(state);
    }
    throw asCli(err, 'launch');
  }
  log.info('launch', `SSH ready on pod ${state.pod.id}. R2 credentials are not copied to the pod.`);
  return continueOnPod(ctx, state);
}

async function status(ctx) {
  const state = ctx.args.runId ? ctx.store.load(ctx.args.runId) : ctx.store.loadActive();
  const log = logFor(ctx, state);
  if (ctx.dryRun) {
    log.info('status', 'Dry run: local state only. RunPod was not queried.', {
      phase: state?.phase ?? 'none',
      pod_id: state?.pod?.id ?? null,
    });
    return finish(ctx, state, 'status');
  }
  requireEnv(ctx.env, ['RUNPOD_API_KEY'], 'status');
  const remote = await ctx.deps.listRemotePods();
  const volumes = (await ctx.deps.listNetworkVolumes?.()) ?? [];
  log.info('status', `phase=${state?.phase ?? 'none'} remote_pods=${remote.length} network_volumes=${volumes.length}`, {
    phase: state?.phase ?? 'none',
    pod_id: state?.pod?.id ?? null,
    remote_pods: remote.length,
    network_volumes: volumes.length,
  });
  return finish(ctx, state, 'status', { remotePods: remote.length, networkVolumes: volumes.length });
}

async function requirePod(ctx, step) {
  let state = ctx.args.runId ? ctx.store.load(ctx.args.runId) : ctx.store.loadActive();
  if (!state && ctx.args.podId) {
    state = adoptPod(ctx, emptyState(createRunId(ctx.args.dataset, ctx.now()), ctx.args.dataset));
  } else if (state) {
    state = adoptPod(ctx, state);
  }
  if (!state || !hasLivePod(state)) {
    throw new CliError('STATE', `No active pod in state. Run launch, or resume --pod-id <id>.`, { step });
  }
  if (!ctx.dryRun) {
    state = await refreshSsh(ctx, state);
    ctx.store.save(state);
  }
  return state;
}

async function logs(ctx) {
  const state = await requirePod(ctx, 'logs');
  const log = logFor(ctx, state);
  if (ctx.dryRun) {
    log.info('logs', 'Dry run: would read the remote run.log. No SSH call was made.');
    return finish(ctx, state, 'logs');
  }
  const offset = ctx.args.fromCheckpoint ? (state.checkpoints?.run_log_bytes ?? 0) : null;
  const chunk = await ctx.deps.readLog(state.pod, { offset, tail: offset == null ? ctx.args.tail : null });
  const text = chunk.text ?? '';
  log.info('logs', text.trim() || '(empty log)', { bytes: Buffer.byteLength(text) });
  if (offset != null) {
    const next = applyEvent(
      state,
      { type: 'CHECKPOINT', checkpoints: { run_log_bytes: offset + Buffer.byteLength(text) } },
      iso(ctx),
    );
    ctx.store.save(next);
    return finish(ctx, next, 'logs');
  }
  return finish(ctx, state, 'logs');
}

export function estimatePodCostUsd(state, nowMs) {
  const cost = Number(state?.pod?.costPerHr);
  const started = Date.parse(state?.pod?.started_at ?? '');
  if (!Number.isFinite(cost) || cost <= 0 || !Number.isFinite(started)) return null;
  return Math.max(0, (nowMs - started) / 3_600_000) * cost;
}

async function watch(ctx) {
  let state = await requirePod(ctx, 'watch');
  const log = logFor(ctx, state);
  if (ctx.dryRun) {
    log.info('watch', 'Dry run: would poll until training-report.json appears. No SSH call was made.');
    return finish(ctx, state, 'watch');
  }
  if (ctx.args.maxCostUsd != null && estimatePodCostUsd(state, ctx.now().getTime()) == null) {
    throw new CliError(
      'ENV',
      `Cannot enforce --max-cost-usd: pod ${state.pod.id} has no costPerHr/started_at in local state. Drop the cap or use the pod's state file.`,
      { step: 'watch' },
    );
  }
  const deadline = ctx.now().getTime() + ctx.args.timeoutMs;
  let misses = 0;
  let ticks = 0;
  const maxTicks = ctx.maxTicks ?? Number.POSITIVE_INFINITY;
  while (ticks < maxTicks && ctx.now().getTime() <= deadline) {
    ticks += 1;
    if (ctx.args.maxCostUsd != null) {
      const spent = estimatePodCostUsd(state, ctx.now().getTime());
      if (spent != null && spent >= ctx.args.maxCostUsd) {
        throw new CliError(
          'EXTERNAL',
          `Budget cap reached (~$${spent.toFixed(2)} >= $${ctx.args.maxCostUsd}). Pod ${state.pod.id} is still billing. Teardown: node scripts/finetune/cli.mjs teardown --yes`,
          { step: 'watch' },
        );
      }
    }
    const probe = await ctx.deps.probe(state.pod);
    state = applyEvent(state, { type: 'CHECKPOINT', checkpoints: probe }, iso(ctx));
    ctx.store.save(state);
    if (probe.report_present) {
      state = applyEvent(state, { type: 'EXPORT_DONE' }, iso(ctx));
      ctx.store.save(state);
      log.info('watch', 'training-report.json is on the pod. Next: node scripts/finetune/cli.mjs fetch');
      return finish(ctx, state, 'watch', { action: 'fetch' });
    }
    if (probe.pid_alive) {
      misses = 0;
      log.info('watch', `still running pid=${probe.pid ?? '-'} log_offset=${probe.run_log_bytes}`);
    } else {
      misses += 1;
      log.warn('watch', `job not running (miss ${misses}/3) log_offset=${probe.run_log_bytes}`);
      if (misses >= 3) {
        throw new CliError(
          'EXTERNAL',
          `Remote job stopped before training-report.json appeared (log offset ${probe.run_log_bytes}). Pod ${state.pod.id} is still billing. Inspect: node scripts/finetune/cli.mjs logs --from-checkpoint`,
          { step: 'watch' },
        );
      }
    }
    await ctx.deps.sleep(ctx.args.intervalMs);
  }
  throw new CliError(
    'EXTERNAL',
    `Watch timed out. Pod ${state.pod.id} is still billing. Resume: node scripts/finetune/cli.mjs resume`,
    { step: 'watch' },
  );
}

async function downloadOne(ctx, state, pod, filename, { required }) {
  const log = logFor(ctx, state);
  const remote = `/workspace/pb/artifacts/models/${filename}`;
  const finalPath = modelsPath(ctx, filename);
  const partPath = `${finalPath}.part`;
  mkdirSync(join(ctx.rootDir, 'artifacts', 'models'), { recursive: true });
  const remoteSize = await ctx.deps.remoteSize(pod, remote);
  if (remoteSize == null) {
    if (!required) {
      log.info('fetch', `optional file absent: ${filename}`);
      return state;
    }
    throw new CliError(
      'EXTERNAL',
      `Remote file missing: ${filename}. Export may still be running. Next: node scripts/finetune/cli.mjs watch`,
      { step: 'fetch' },
    );
  }
  const prepared = preparePartial(finalPath, partPath, remoteSize);
  if (prepared.action === 'corrupt') {
    throw new CliError(
      'STATE',
      `Local ${filename} is larger than the remote file (${prepared.offset ?? 'local'} > ${remoteSize}). Delete ${prepared.target ?? `artifacts/models/${filename}`} (and any .part) and run fetch again.`,
      { step: 'fetch' },
    );
  }
  if (prepared.action === 'complete') {
    if (existsSync(partPath) && !existsSync(finalPath)) commitPart(partPath, finalPath);
    log.info('fetch', `${filename} already complete (${remoteSize} bytes)`);
    return applyEvent(state, { type: 'FETCH_PROGRESS', file: filename, offset: remoteSize, total: remoteSize, part: partPath }, iso(ctx));
  }
  state = applyEvent(state, { type: 'FETCH_PROGRESS', file: filename, offset: prepared.offset, total: remoteSize, part: partPath }, iso(ctx));
  ctx.store.save(state);
  log.info('fetch', `resuming ${filename} from offset ${prepared.offset}/${remoteSize}`);
  await withRetry(
    () => {
      const at = existsSync(partPath) ? statSync(partPath).size : 0;
      return ctx.deps.downloadRange({ pod, remotePath: remote, localPart: partPath, offset: at });
    },
    {
      retries: 4,
      baseMs: 1000,
      maxMs: 16_000,
      sleep: ctx.deps.sleep,
      jitter: Math.random,
      onRetry: ({ attempt, delay, err }) =>
        log.warn('fetch', `retrying ${filename} in ${delay}ms (attempt ${attempt + 2}): ${err.message}`),
    },
  );
  const written = existsSync(partPath) ? statSync(partPath).size : 0;
  state = applyEvent(state, { type: 'FETCH_PROGRESS', file: filename, offset: written, total: remoteSize, part: partPath }, iso(ctx));
  ctx.store.save(state);
  if (written !== remoteSize) {
    throw new CliError(
      'EXTERNAL',
      `Download of ${filename} stopped at ${written}/${remoteSize}. Run fetch again to resume the .part file.`,
      { step: 'fetch' },
    );
  }
  commitPart(partPath, finalPath);
  return state;
}

async function fetchCmd(ctx, preset = null) {
  let state = preset ?? (await requirePod(ctx, 'fetch'));
  const log = logFor(ctx, state);
  if (ctx.dryRun) {
    log.info('fetch', 'Dry run: would download GGUFs into artifacts/models and SHA-256 verify. No SSH call was made.');
    return finish(ctx, state, 'fetch', { communityAttempted: false });
  }
  if (!hasLivePod(state)) {
    throw new CliError('STATE', 'fetch needs the pod that holds the GGUFs. Do not teardown before fetch.', { step: 'fetch' });
  }
  for (const name of ['training-report.json', SILLY_BRAIN_FILENAME]) {
    if (name.endsWith('.gguf')) assertArtifactName(name);
    if (!ctx.deps.gitignored(`artifacts/models/${name}`)) {
      throw new CliError('ENV', `artifacts/models/${name} is not gitignored. Refusing to download weights Git could commit.`, {
        step: 'fetch',
      });
    }
  }
  state = await downloadOne(ctx, state, state.pod, 'training-report.json', { required: true });
  const report = JSON.parse(readFileSync(modelsPath(ctx, 'training-report.json'), 'utf8'));
  let contractVersion = null;
  try {
    contractVersion = ctx.deps.readContractVersion(ctx.rootDir);
  } catch {
    contractVersion = null;
  }
  assertReportArtifacts(report, { contractVersion });
  const names = [...report.artifacts.map((art) => art.filename), SILLY_BRAIN_FILENAME];
  for (const name of names) {
    assertArtifactName(name);
    if (!ctx.deps.gitignored(`artifacts/models/${name}`)) {
      throw new CliError('ENV', `${name} is not gitignored. Refusing to download it.`, { step: 'fetch' });
    }
    state = await downloadOne(ctx, state, state.pod, name, { required: true });
  }
  for (const name of OPTIONAL_REPORTS) {
    state = await downloadOne(ctx, state, state.pod, name, { required: false });
  }
  const minBytes = ctx.minGgufBytes ?? PRODUCTION_MIN_GGUF_BYTES;
  const checks = [];
  for (const art of report.artifacts) {
    checks.push(await verifyArtifactFile(modelsPath(ctx, art.filename), art, { minBytes }));
  }
  const silly = await verifyArtifactFile(
    modelsPath(ctx, SILLY_BRAIN_FILENAME),
    { filename: SILLY_BRAIN_FILENAME, size_bytes: statSync(modelsPath(ctx, SILLY_BRAIN_FILENAME)).size },
    { minBytes },
  );
  checks.push(silly);
  checks.push(
    await verifyArtifactFile(modelsPath(ctx, 'training-report.json'), {
      filename: 'training-report.json',
      size_bytes: statSync(modelsPath(ctx, 'training-report.json')).size,
    }),
  );
  for (const name of OPTIONAL_REPORTS) {
    const optionalPath = modelsPath(ctx, name);
    if (!existsSync(optionalPath)) continue;
    checks.push(
      await verifyArtifactFile(optionalPath, { filename: name, size_bytes: statSync(optionalPath).size }),
    );
  }
  const requiredChecks = [...report.artifacts.map((art) => art.filename), SILLY_BRAIN_FILENAME, 'training-report.json'];
  for (const name of requiredChecks) {
    const check = checks.find((row) => row.filename === name);
    const remoteHash = await ctx.deps.remoteSha256(state.pod, `/workspace/pb/artifacts/models/${name}`);
    check.remoteSha256 = remoteHash;
    if (remoteHash !== check.actualSha256) {
      check.ok = false;
      check.reason = 'remote_sha256_mismatch';
    }
  }
  const bad = checks.filter((check) => !check.ok);
  if (bad.length > 0) {
    throw new CliError(
      'NOT_VERIFIED',
      `SHA-256 verification failed: ${bad.map((check) => `${check.filename} (${check.reason})`).join(', ')}. Publish was not started.`,
      { step: 'fetch' },
    );
  }
  state = applyEvent(
    state,
    { type: 'FETCH_VERIFIED', verifiedAt: iso(ctx), reportRunId: report.run_id, checks },
    iso(ctx),
  );
  ctx.store.save(state);
  log.info('fetch', `verified ${checks.length} files into artifacts/models. Publish is now allowed.`, {
    result: 'ok',
    files: checks.length,
    report_run_id: report.run_id,
  });
  return finish(ctx, state, 'fetch', { files: checks.length });
}

async function publish(ctx) {
  const state = ctx.args.runId ? ctx.store.load(ctx.args.runId) : ctx.store.loadActive();
  const log = logFor(ctx, state);
  if (!state) throw new CliError('STATE', 'No run state. fetch a verified run before publish.', { step: 'publish' });
  const decision = decidePublish(state);
  if (decision.action === 'refuse') {
    throw new CliError(
      'NOT_VERIFIED',
      `Refusing to publish run_id=${state.run_id} from phase=${state.phase}. Download and SHA-256 verify first: node scripts/finetune/cli.mjs fetch`,
      { step: 'publish' },
    );
  }
  if (ctx.dryRun) {
    log.info('publish', 'Dry run: would upload only after local SHA-256 verification. R2 was not called.', {
      publishAfterVerify: true,
      communityAttempted: false,
    });
    return finish(ctx, state, 'publish', { communityAttempted: false });
  }
  requireEnv(ctx.env, PUBLISH_ENV, 'publish');
  const reportPath = modelsPath(ctx, 'training-report.json');
  if (!existsSync(reportPath)) {
    throw new CliError('NOT_VERIFIED', 'artifacts/models/training-report.json is missing. Run fetch first.', { step: 'publish' });
  }
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const contractVersion = ctx.deps.readContractVersion(ctx.rootDir);
  assertReportArtifacts(report, { contractVersion });
  const minBytes = ctx.minGgufBytes ?? PRODUCTION_MIN_GGUF_BYTES;
  const files = [
    ...report.artifacts.map((art) => ({ ...art, contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' })),
    {
      filename: SILLY_BRAIN_FILENAME,
      sha256: state.downloads[SILLY_BRAIN_FILENAME]?.sha256,
      size_bytes: state.downloads[SILLY_BRAIN_FILENAME]?.total,
      contentType: 'application/octet-stream',
      cacheControl: 'public, max-age=31536000, immutable',
    },
  ];
  for (const art of files) {
    const check = await verifyArtifactFile(modelsPath(ctx, art.filename), art, { minBytes });
    if (!check.ok) {
      throw new CliError('NOT_VERIFIED', `Refusing to publish ${art.filename}: ${check.reason}.`, { step: 'publish' });
    }
    if (!ctx.deps.gitignored(`artifacts/models/${art.filename}`)) {
      throw new CliError('ENV', `${art.filename} is not gitignored. Refusing to publish a file Git could commit.`, { step: 'publish' });
    }
    art.sha256 = check.actualSha256;
    art.size_bytes = check.actualSize;
  }
  const reportCheck = await verifyArtifactFile(reportPath, {
    filename: 'training-report.json',
    size_bytes: statSync(reportPath).size,
  });
  const prefix = String(ctx.env.R2_STAGING_PREFIX || 'staging').replace(/^\/+|\/+$/g, '');
  const runKey = report.run_id;
  const reportKey = `${prefix}/${runKey}/training-report.json`;
  // Every uploaded object (GGUFs, silly_brain, and the report itself) participates in
  // both the idempotent skip decision and the mandatory post-upload verification.
  const stagedObjects = [
    ...files.map((art) => ({ ...art, key: `${prefix}/${runKey}/${art.filename}` })),
    {
      filename: 'training-report.json',
      sha256: reportCheck.actualSha256,
      size_bytes: reportCheck.actualSize,
      key: `${prefix}/${runKey}/training-report.json`,
      contentType: 'application/json',
      cacheControl: 'public, max-age=60',
    },
  ];
  let uploaded = 0;
  let skipped = 0;
  for (const obj of stagedObjects) {
    const head = await ctx.deps.headObject(obj.key);
    // R2-DELTA-11: equal size alone is not proof of equal bytes. Skip only when the
    // remote SHA-256 metadata confirms the local hash; otherwise upload again.
    if (head.ok && head.size === obj.size_bytes && head.sha256 && head.sha256 === obj.sha256) {
      skipped += 1;
      log.info('publish', `already on R2 ${obj.key} (${obj.size_bytes} bytes, sha256 metadata verified)`);
      continue;
    }
    if (head.ok && head.size === obj.size_bytes) {
      log.warn(
        'publish',
        `${obj.key} has the expected size but its remote SHA-256 metadata is missing or different. Uploading again to confirm integrity.`,
      );
    }
    await ctx.deps.putObject({
      key: obj.key,
      filePath: modelsPath(ctx, obj.filename),
      sha256: obj.sha256,
      size: obj.size_bytes,
      contentType: obj.contentType,
      cacheControl: obj.cacheControl,
    });
    uploaded += 1;
    log.info('publish', `uploaded ${obj.key}`);
  }
  // R2-DELTA-10: verify every uploaded object (size AND SHA-256 metadata) before the
  // staging manifest exists, so a failed check can never leave a manifest pointing at
  // an incomplete staging prefix.
  for (const obj of stagedObjects) {
    const head = await ctx.deps.headObject(obj.key);
    if (!head.ok || head.size !== obj.size_bytes || !head.sha256 || head.sha256 !== obj.sha256) {
      throw new CliError(
        'EXTERNAL',
        `R2 post-upload verification failed for ${obj.filename} (size/SHA-256 metadata mismatch). manifest-staging.json was NOT published. Re-run publish.`,
        { step: 'publish' },
      );
    }
  }
  const manifest = {
    run_id: report.run_id,
    contract_version: report.contract_version,
    artifacts: report.artifacts,
    silly_brain: SILLY_BRAIN_FILENAME,
    silly_brain_sha256: state.downloads[SILLY_BRAIN_FILENAME]?.sha256 ?? null,
    silly_brain_size_bytes: state.downloads[SILLY_BRAIN_FILENAME]?.total ?? null,
    training_report_key: reportKey,
    objects: stagedObjects.map((obj) => ({
      key: obj.key,
      filename: obj.filename,
      size_bytes: obj.size_bytes,
      sha256: obj.sha256,
    })),
  };
  await ctx.deps.putJson(`${prefix}/manifest-staging.json`, manifest);
  // B04-M3: record the complete staged set locally (gitignored) so the committed
  // docs/reports/training-report-final.json stays reproducible after pod teardown.
  const localManifestPath = modelsPath(ctx, '.manifest.json');
  writeFileSync(
    localManifestPath,
    `${JSON.stringify(
      {
        run_id: report.run_id,
        contract_version: report.contract_version,
        staging_prefix: prefix,
        manifest_key: `${prefix}/manifest-staging.json`,
        published_at: iso(ctx),
        objects: manifest.objects,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  const next = applyEvent(state, { type: 'PUBLISH_DONE', publishedAt: iso(ctx) }, iso(ctx));
  ctx.store.save(next);
  log.info('publish', `staging publish complete uploaded=${uploaded} skipped=${skipped}. Weights were not git-added.`, {
    result: 'ok',
    uploaded,
    skipped,
    report_run_id: report.run_id,
  });
  return finish(ctx, next, 'publish', { uploaded, skipped });
}

async function teardown(ctx) {
  let state = ctx.args.runId ? ctx.store.load(ctx.args.runId) : ctx.store.loadActive();
  if (!state && ctx.args.podId) {
    state = adoptPod(ctx, emptyState(createRunId(ctx.args.dataset, ctx.now()), ctx.args.dataset));
  } else if (state && ctx.args.podId) {
    state = adoptPod(ctx, state);
  }
  const log = logFor(ctx, state);
  const decision = decideTeardown(state);
  if (ctx.dryRun) {
    log.info('teardown', `Dry run: would ${decision.action}. No RunPod call was made.`, { action: decision.action });
    return finish(ctx, state, 'teardown', { action: decision.action });
  }
  if (decision.action === 'noop') {
    const remote = ctx.deps.listRemotePods ? await ctx.deps.listRemotePods() : [];
    const live = remote.filter((pod) => isPokebreederPod(pod) && !isTerminatedStatus(pod));
    if (live.length > 0 && !ctx.args.podId) {
      throw new CliError(
        'POD_ACTIVE',
        `Local state has no live pod, but RunPod still lists ${live[0].id}. Terminate it: node scripts/finetune/cli.mjs teardown --pod-id ${live[0].id} --yes`,
        { step: 'teardown' },
      );
    }
    log.info('teardown', 'already terminated. Second teardown is a no-op.');
    return finish(ctx, state, 'teardown', { action: 'noop' });
  }
  if (decision.unverified && !ctx.args.yes) {
    throw new CliError(
      'USER',
      `Pod ${decision.podId} may hold the only copy of the weights (phase=${state.phase}). Fetch and verify first, or re-run with --yes to destroy it.`,
      { step: 'teardown' },
    );
  }
  requireEnv(ctx.env, ['RUNPOD_API_KEY'], 'teardown');
  try {
    await ctx.deps.terminate(decision.podId);
  } catch (err) {
    if (!isAlreadyGone(err)) throw asCli(err, 'teardown');
    log.info('teardown', `pod ${decision.podId} was already gone.`);
  }
  const next = applyEvent(state, { type: 'TEARDOWN_DONE' }, iso(ctx));
  ctx.store.save(next);
  log.info('teardown', `terminated pod ${decision.podId}. Safe to run teardown again.`);
  return finish(ctx, next, 'teardown', { action: 'terminate' });
}

async function resume(ctx) {
  let state = ctx.args.runId ? ctx.store.load(ctx.args.runId) : ctx.store.loadActive();
  if (!state && ctx.args.podId) {
    state = adoptPod(ctx, emptyState(createRunId(ctx.args.dataset, ctx.now()), ctx.args.dataset));
  } else if (state) {
    state = adoptPod(ctx, state);
  }
  const log = logFor(ctx, state);
  if (!state) {
    throw new CliError('STATE', 'No run to resume. Pass --run-id or --pod-id. resume never launches a pod.', { step: 'resume' });
  }
  if (ctx.dryRun) {
    const decision = decideResume(state, state.checkpoints ?? {});
    log.info('resume', `Dry run: would ${decision.action}. Would not launch a pod.`, { action: decision.action, communityAttempted: false });
    return finish(ctx, state, 'resume', { action: decision.action, communityAttempted: false });
  }
  if (!hasLivePod(state)) {
    throw new CliError(
      'STATE',
      `No live pod for run_id=${state.run_id} (phase=${state.phase}). resume does not launch. If the pod still exists: node scripts/finetune/cli.mjs resume --pod-id <id>`,
      { step: 'resume' },
    );
  }
  requireEnv(ctx.env, ['RUNPOD_API_KEY'], 'resume');
  state = await refreshSsh(ctx, state);
  ctx.store.save(state);
  const probe = await ctx.deps.probe(state.pod);
  state = applyEvent(state, { type: 'CHECKPOINT', checkpoints: probe }, iso(ctx));
  ctx.store.save(state);
  const decision = decideResume(state, probe);
  log.info('resume', `reattached pod ${state.pod.id} action=${decision.action} log_offset=${decision.logOffset ?? probe.run_log_bytes ?? 0}`, {
    action: decision.action,
    log_offset: decision.logOffset ?? probe.run_log_bytes ?? 0,
  });
  if (ctx.args.restartTrainOnSamePod && probe.pid_alive) {
    throw new CliError(
      'USER',
      `Training is still running on pod ${state.pod.id} (pid=${probe.pid ?? '-'}). Wait for it, or teardown before restarting.`,
      { step: 'resume' },
    );
  }
  if (decision.action === 'watch') return finish(ctx, state, 'resume', { action: 'watch', logOffset: decision.logOffset });
  if (decision.action === 'fetch') return fetchCmd(ctx, state);
  if (decision.action === 'dead_job' && !ctx.args.restartTrainOnSamePod) {
    throw new CliError(
      'EXTERNAL',
      `Reattached to pod ${state.pod.id}, but the job is dead at log offset ${decision.logOffset} and training-report.json is missing. The trainer cannot resume a checkpoint. Inspect logs, teardown, or pass --restart-train-on-same-pod to start training over on this same pod.`,
      { step: 'resume' },
    );
  }
  if (decision.action === 'dead_job' && ctx.args.restartTrainOnSamePod) {
    state = applyEvent(state, { type: 'TRAIN_RESTART' }, iso(ctx));
    ctx.store.save(state);
    log.info(
      'resume',
      `Restarting training on the same pod ${state.pod.id} (restart #${state.run_restarts}). The work dirs are wiped by ml/02, so this is a full retrain, not a mid-epoch resume.`,
      { action: 'restart', run_restarts: state.run_restarts, restart_marker: state.restart_marker },
    );
    return continueOnPod(ctx, state);
  }
  if (decision.action === 'setup' || decision.action === 'start') {
    return continueOnPod(ctx, state);
  }
  return finish(ctx, state, 'resume', { action: decision.action });
}

async function dryRun(ctx) {
  let contractVersion = null;
  try {
    contractVersion = ctx.deps.readContractVersion(ctx.rootDir);
  } catch {
    contractVersion = null;
  }
  const plan = buildPlan(ctx, contractVersion);
  ctx.logger.info('dry-run', 'B04b plan. Community Cloud is skipped. Publish waits for local SHA-256.', plan);
  await runPreflight(ctx);
  const state = loadOrCreate(ctx);
  return finish(ctx, applyEvent(state, { type: 'PREFLIGHT_OK' }, iso(ctx)), 'dry-run', { plan, communityAttempted: false });
}

function recordedSillySha(legalText) {
  for (const line of String(legalText ?? '').split(/\r?\n/)) {
    if (!line.includes(SILLY_BRAIN_FILENAME)) continue;
    const match = /`([a-f0-9]{64})`/.exec(line);
    if (match) return match[1];
  }
  return null;
}

// B04-M2 (partial) + B04-M3: finish the B04b DoD deliverables mechanically. Promotes
// artifacts/models/training-report.json (full runs only) into the tracked
// docs/reports/training-report-final.json, verifies the legal/MODIFICATIONS.md
// provenance record, and reconciles the report's artifact list against the staged
// set recorded by publish (artifacts/models/.manifest.json) and the on-disk exports.
export async function promote(ctx) {
  const state = ctx.args.runId ? ctx.store.load(ctx.args.runId) : ctx.store.loadActive();
  const log = logFor(ctx, state);
  const sourcePath = modelsPath(ctx, 'training-report.json');
  if (!existsSync(sourcePath)) {
    throw new CliError('NOT_VERIFIED', 'artifacts/models/training-report.json is missing. Run fetch first.', {
      step: 'promote',
    });
  }
  const reportText = readFileSync(sourcePath, 'utf8');
  const report = JSON.parse(reportText);
  const contractVersion = ctx.deps.readContractVersion(ctx.rootDir);
  assertReportArtifacts(report, { contractVersion });
  if (report.run_mode !== 'full') {
    throw new CliError(
      'STATE',
      `Promotion requires run_mode "full"; artifacts/models/training-report.json is "${report.run_mode}". Pilot reports are not promoted into docs/reports/.`,
      { step: 'promote' },
    );
  }

  const finalRel = join('docs', 'reports', 'training-report-final.json');
  if (ctx.dryRun) {
    log.info(
      'promote',
      `Dry run: would write ${finalRel} (run_id=${report.run_id}), verify legal/MODIFICATIONS.md provenance, and reconcile artifacts/models/.manifest.json. No files were written.`,
      { run_id: report.run_id },
    );
    return finish(ctx, state, 'promote', { promoted: { dryRun: true, run_id: report.run_id } });
  }

  // B04-M3: reconcile the staged report artifact list with what was actually
  // exported/staged so the committed report can be reproduced offline.
  const manifestPath = modelsPath(ctx, '.manifest.json');
  const staged = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
  const stagedEntry = (filename) =>
    (staged?.objects ?? []).find((obj) => obj.filename === filename) ??
    (staged?.filename === filename ? staged : null);
  for (const art of report.artifacts) {
    const localPath = modelsPath(ctx, art.filename);
    const entry = stagedEntry(art.filename);
    if (!existsSync(localPath) && !entry) {
      throw new CliError(
        'NOT_VERIFIED',
        `Cannot reproduce ${art.filename}: the file is not in artifacts/models and artifacts/models/.manifest.json (written by publish) does not record it. Re-run fetch/publish.`,
        { step: 'promote' },
      );
    }
    if (existsSync(localPath)) {
      const actualSha256 = await sha256File(localPath);
      const actualSize = statSync(localPath).size;
      if (actualSha256 !== art.sha256 || actualSize !== art.size_bytes) {
        throw new CliError(
          'NOT_VERIFIED',
          `artifacts/models/${art.filename} does not match the report (sha256/size mismatch). Re-run fetch.`,
          { step: 'promote' },
        );
      }
    }
    if (entry && (entry.sha256 !== art.sha256 || entry.size_bytes !== art.size_bytes)) {
      throw new CliError(
        'NOT_VERIFIED',
        `artifacts/models/.manifest.json disagrees with the report for ${art.filename}. The staged set changed; re-run fetch and publish.`,
        { step: 'promote' },
      );
    }
  }

  // Provenance deliverable: legal/MODIFICATIONS.md must record this run and the
  // silly-brain SHA-256 (the report schema cannot hold the base artifact).
  const legalPath = join(ctx.rootDir, 'legal', 'MODIFICATIONS.md');
  if (!existsSync(legalPath)) {
    throw new CliError(
      'NOT_VERIFIED',
      'legal/MODIFICATIONS.md is missing. It is the tracked Apache-2.0 §4 provenance deliverable (B04b D3).',
      { step: 'promote' },
    );
  }
  const legal = readFileSync(legalPath, 'utf8');
  if (!legal.includes(report.run_id)) {
    throw new CliError(
      'NOT_VERIFIED',
      `legal/MODIFICATIONS.md does not record the promoted run_id ${report.run_id}. Add the B04b provenance row (run_id, llama.cpp commit, silly-brain SHA-256) before promoting.`,
      { step: 'promote' },
    );
  }
  const sillySources = new Map();
  const sillyPath = modelsPath(ctx, SILLY_BRAIN_FILENAME);
  if (existsSync(sillyPath)) sillySources.set(await sha256File(sillyPath), `artifacts/models/${SILLY_BRAIN_FILENAME}`);
  const stagedSilly = stagedEntry(SILLY_BRAIN_FILENAME)?.sha256;
  if (stagedSilly) sillySources.set(stagedSilly, 'artifacts/models/.manifest.json');
  const stateSilly = state?.downloads?.[SILLY_BRAIN_FILENAME]?.sha256;
  if (stateSilly && /^[a-f0-9]{64}$/.test(stateSilly)) sillySources.set(stateSilly, 'verified download state');
  if (sillySources.size === 0) {
    throw new CliError(
      'NOT_VERIFIED',
      `Cannot verify the silly-brain provenance: no local copy, no artifacts/models/.manifest.json, and no verified download state record its SHA-256.`,
      { step: 'promote' },
    );
  }
  if (sillySources.size > 1) {
    throw new CliError(
      'NOT_VERIFIED',
      `Silly-brain SHA-256 sources disagree: ${[...sillySources.entries()].map(([sha, source]) => `${source}=${sha}`).join('; ')}.`,
      { step: 'promote' },
    );
  }
  const [sillySha256, sillySource] = [...sillySources.entries()][0];
  const docSilly = recordedSillySha(legal);
  if (docSilly !== sillySha256) {
    throw new CliError(
      'NOT_VERIFIED',
      `legal/MODIFICATIONS.md does not record the silly-brain SHA-256 ${sillySha256} (from ${sillySource})${docSilly ? `; it records ${docSilly}` : ''}. Add the row before promoting.`,
      { step: 'promote' },
    );
  }

  const finalPath = join(ctx.rootDir, finalRel);
  mkdirSync(dirname(finalPath), { recursive: true });
  writeFileSync(finalPath, reportText, 'utf8');
  if ((await sha256File(finalPath)) !== (await sha256File(sourcePath))) {
    throw new CliError('INTERNAL', `Promoted ${finalRel} differs from the source bytes.`, { step: 'promote' });
  }
  const digests = report.artifacts.map(
    (art) => `| \`${art.filename}\` | \`${art.quant}\` | \`${art.sha256}\` | \`${art.size_bytes}\` |`,
  );
  log.info(
    'promote',
    `Promoted ${finalRel} (run_id=${report.run_id}); legal/MODIFICATIONS.md provenance verified (silly-brain ${sillySha256}).`,
    { run_id: report.run_id, silly_sha256: sillySha256 },
  );
  log.info('promote', `Brain Plus digests for legal/MODIFICATIONS.md:\n${digests.join('\n')}`, { run_id: report.run_id });
  return finish(ctx, state, 'promote', {
    promoted: { finalReport: finalRel, run_id: report.run_id, sillySha256, digests },
  });
}

export async function execute(command, ctx) {
  try {
    switch (command) {
      case 'preflight':
        return preflight(ctx);
      case 'launch':
        return launch(ctx);
      case 'status':
        return status(ctx);
      case 'logs':
        return logs(ctx);
      case 'watch':
        return watch(ctx);
      case 'fetch':
        return fetchCmd(ctx);
      case 'publish':
        return publish(ctx);
      case 'promote':
        return promote(ctx);
      case 'teardown':
        return teardown(ctx);
      case 'resume':
        return resume(ctx);
      case 'dry-run':
        return dryRun({ ...ctx, dryRun: true });
      default:
        throw new CliError('USER', `Unknown command "${command}". Run: node scripts/finetune/cli.mjs --help`, { step: 'cli' });
    }
  } catch (err) {
    throw asCli(err, command ?? 'cli');
  }
}
