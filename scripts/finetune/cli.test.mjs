import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { brainPlusFilename, planDownload, preparePartial, sha256File, verifyArtifactFile, SILLY_BRAIN_FILENAME } from './artifacts.mjs';
import { COMMANDS, parseCliArgs } from './args.mjs';
import { resolveCloudOrder, podForwardEnv } from './cloud.mjs';
import { CliError } from './errors.mjs';
import { printHelp } from './help.mjs';
import { createLogger, formatLog, redact } from './log.mjs';
import { main } from './cli.mjs';
import { execute } from './pipeline.mjs';
import { computeDelayMs, shouldRetryError, withRetry } from './retry.mjs';
import {
  applyEvent,
  createFileStore,
  createRunId,
  decideLaunch,
  decidePublish,
  decideResume,
  decideTeardown,
  emptyState,
  memoryStore,
} from './state.mjs';

const CONTRACT = 'dsl-v1-799c85c7dbf5';
const FIXED = new Date('2026-12-10T15:04:05.123Z');

function sha(text) {
  return createHash('sha256').update(text).digest('hex');
}

function errorCode(fn) {
  try {
    fn();
  } catch (err) {
    return err.code ?? null;
  }
  return null;
}

function operatorArgs(overrides = {}) {
  return {
    command: 'preflight',
    dataset: 'full',
    json: false,
    help: false,
    dryRun: false,
    yes: false,
    restartTrainOnSamePod: false,
    fromCheckpoint: false,
    disableStage2Qat: false,
    exportQ4KS: '1',
    exportQ3KM: '0',
    cloud: 'SECURE',
    gpu: 'NVIDIA GeForce RTX 4090',
    runId: '',
    podId: '',
    stateDir: 'artifacts/models/runs',
    tail: 80,
    intervalMs: 15_000,
    timeoutMs: 60_000,
    maxCostUsd: null,
    ...overrides,
  };
}

function env() {
  return {
    RUNPOD_API_KEY: 'test-runpod-key',
    R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
    R2_BUCKET: 'bucket',
    R2_ACCESS_KEY_ID: 'access-key',
    R2_SECRET_ACCESS_KEY: 'secret-key-value',
    R2_STAGING_PREFIX: 'staging',
  };
}

function localDeps(overrides = {}) {
  return {
    nodeMajor: () => 22,
    sshPubKeyExists: () => true,
    datasetReady: () => ({ ok: true, missing: [] }),
    readContractVersion: () => CONTRACT,
    listRemotePods: async () => [],
    listNetworkVolumes: async () => [],
    deploy: async () => {
      throw new Error('deploy should not be called');
    },
    terminate: async () => {
      throw new Error('terminate should not be called');
    },
    refreshSsh: async (podId) => ({ id: podId, ip: '127.0.0.1', port: 22 }),
    setup: async () => {
      throw new Error('setup should not be called');
    },
    startJob: async () => {
      throw new Error('startJob should not be called');
    },
    probe: async () => ({ pid: null, pid_alive: false, run_log_bytes: 0, report_present: false, merged_present: false }),
    readLog: async () => ({ text: '', nextOffset: 0 }),
    remoteSize: async () => null,
    downloadRange: async () => {
      throw new Error('downloadRange should not be called');
    },
    putObject: async () => {
      throw new Error('putObject should not be called');
    },
    putJson: async () => {
      throw new Error('putJson should not be called');
    },
    headObject: async () => ({ ok: false, size: null }),
    gitignored: () => true,
    sleep: async () => {},
    ...overrides,
  };
}

function ctx(overrides = {}) {
  const store = overrides.store ?? memoryStore();
  return {
    args: operatorArgs(overrides.args),
    env: env(),
    rootDir: overrides.rootDir ?? mkdtempSync(join(tmpdir(), 'pb-finetune-')),
    logger: createLogger({ json: true, secrets: ['secret-key-value'], write: () => {} }),
    store,
    deps: localDeps(overrides.deps),
    dryRun: overrides.dryRun ?? false,
    now: overrides.now ?? (() => FIXED),
    minGgufBytes: overrides.minGgufBytes ?? 0,
    maxTicks: overrides.maxTicks,
  };
}

describe('finetune CLI args', () => {
  it('accepts every operator command and defaults to the full dataset', () => {
    expect(parseCliArgs([]).command).toBeNull();
    expect(parseCliArgs([]).dataset).toBe('full');
    expect(parseCliArgs([]).cloud).toBe('SECURE');
    for (const command of COMMANDS) {
      const parsed = parseCliArgs([command, '--json', '--dataset', 'pilot']);
      expect(parsed.command).toBe(command);
      expect(parsed.json).toBe(true);
      expect(parsed.dataset).toBe('pilot');
    }
    expect(parseCliArgs(['launch', '--help']).help).toBe(true);
    expect(parseCliArgs(['launch', '--help']).command).toBe('launch');
    expect(parseCliArgs(['--dataset=full', '--export-q3-k-m', '1']).exportQ3KM).toBe('1');
  });

  it('rejects unknown commands, bad datasets, and Community Cloud before any network call', () => {
    expect(() => parseCliArgs(['start'])).toThrow(/Unknown command/);
    expect(() => parseCliArgs(['preflight', '--dataset', 'mini'])).toThrow(/Invalid --dataset/);
    expect(() => parseCliArgs(['launch', '--cloud', 'COMMUNITY'])).toThrow(CliError);
    expect(() => parseCliArgs(['launch', '--cloud', 'COMMUNITY'])).toThrow(/RUNPOD_COMMUNITY_FORBIDDEN/);
    expect(() => parseCliArgs(['launch', '--cloud=COMMUNITY'])).toThrow(/RUNPOD_COMMUNITY_FORBIDDEN/);
    expect(resolveCloudOrder('SECURE')).toEqual(['SECURE']);
    expect(resolveCloudOrder()).toEqual(['SECURE']);
  });

  it('prints help for every command, including a copy-paste example', () => {
    const chunks = [];
    printHelp(null, (text) => chunks.push(text));
    const global = chunks.join('\n');
    for (const command of COMMANDS) {
      expect(global).toContain(command);
      const lines = [];
      printHelp(command, (text) => lines.push(text));
      expect(lines.join('\n')).toContain(`node scripts/finetune/cli.mjs ${command}`);
      expect(lines.join('\n')).toContain('RUNPOD_API_KEY');
    }
  });
});

describe('pod state machine', () => {
  it('refuses a second launch while a pod is active, and teardown is a no-op the second time', () => {
    const runId = createRunId('full', FIXED);
    expect(runId).toBe('train-20261210T150405Z-full');
    let state = emptyState(runId, 'full');
    expect(decideLaunch(state).action).toBe('deploy');
    state = applyEvent(state, { type: 'LAUNCH_START' }, FIXED.toISOString());
    state = applyEvent(state, { type: 'POD_CREATED', pod: { id: 'pod-1' } }, FIXED.toISOString());
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-1', ip: '10.0.0.8', port: 22022 } }, FIXED.toISOString());
    expect(decideLaunch(state)).toEqual({ action: 'reattach', podId: 'pod-1' });
    expect(errorCode(() => applyEvent(state, { type: 'LAUNCH_START' }))).toBe('POD_ACTIVE');

    expect(decideTeardown(state).action).toBe('terminate');
    state = applyEvent(state, { type: 'TEARDOWN_DONE' }, FIXED.toISOString());
    expect(state.phase).toBe('torn_down');
    expect(state.pod.terminated).toBe(true);
    state = applyEvent(state, { type: 'TEARDOWN_DONE' }, FIXED.toISOString());
    expect(decideTeardown(state).action).toBe('noop');
    expect(decideLaunch(state).action).toBe('deploy');
  });

  it('blocks publish until fetch verification, and resume reattaches instead of launching', () => {
    let state = emptyState(createRunId('full', FIXED), 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-9', ip: '1.1.1.1', port: 22 } }, FIXED.toISOString());
    expect(decidePublish(state).action).toBe('refuse');
    expect(errorCode(() => applyEvent(state, { type: 'PUBLISH_DONE' }))).toBe('NOT_VERIFIED');
    expect(decideResume(state, { pid_alive: true, run_log_bytes: 40, report_present: false }).action).toBe('watch');
    expect(decideResume(state, { pid_alive: false, run_log_bytes: 40, report_present: false }).action).toBe('setup');
    state = applyEvent(state, { type: 'SETUP_DONE' }, FIXED.toISOString());
    expect(decideResume(state, { pid_alive: false, run_log_bytes: 80, report_present: false }).action).toBe('dead_job');
    expect(decideResume(state, { pid_alive: false, run_log_bytes: 80, report_present: true }).action).toBe('fetch');
    state = applyEvent(state, { type: 'FETCH_PROGRESS', file: 'model.gguf', offset: 10, total: 25 }, FIXED.toISOString());
    state = applyEvent(state, { type: 'FETCH_PROGRESS', file: 'model.gguf', offset: 4, total: 25 }, FIXED.toISOString());
    expect(state.downloads['model.gguf'].offset).toBe(10);
  });

  it('allows a restart only for a dead job on a live pod, and counts it', () => {
    let state = emptyState(createRunId('full', FIXED), 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-r', ip: '2.2.2.2', port: 22 } }, FIXED.toISOString());
    state = applyEvent(state, { type: 'SETUP_DONE' }, FIXED.toISOString());
    state = applyEvent(
      state,
      { type: 'CHECKPOINT', checkpoints: { pid: '7', pid_alive: false, run_log_bytes: 80, report_present: false } },
      FIXED.toISOString(),
    );
    state = applyEvent(state, { type: 'TRAIN_RESTART' }, FIXED.toISOString());
    expect(state.run_restarts).toBe(1);
    expect(state.restart_marker).toBe(80);
    expect(state.phase).toBe('training');
    state = applyEvent(state, { type: 'TRAIN_START', pid: '8' }, FIXED.toISOString());
    expect(errorCode(() => applyEvent(state, { type: 'TRAIN_RESTART' }))).toBe('USER');
    state = applyEvent(
      state,
      { type: 'CHECKPOINT', checkpoints: { pid_alive: false, report_present: true } },
      FIXED.toISOString(),
    );
    expect(errorCode(() => applyEvent(state, { type: 'TRAIN_RESTART' }))).toBe('STATE');
  });

  it('does not launch or terminate twice through the operator commands', async () => {
    const calls = [];
    const store = memoryStore();
    const first = await execute(
      'launch',
      ctx({
        store,
        deps: {
          listRemotePods: async () => [],
          deploy: async ({ onPodCreated }) => {
            calls.push('deploy');
            const pod = { id: 'pod-new', ip: '10.0.0.2', port: 22, costPerHr: 0.5 };
            await onPodCreated(pod);
            return pod;
          },
          setup: async () => {
            calls.push('setup');
          },
          startJob: async () => {
            calls.push('start');
            return { alreadyRunning: false, pid: '42' };
          },
          probe: async () => ({ pid: null, pid_alive: false, run_log_bytes: 0, report_present: false, merged_present: false }),
        },
      }),
    );
    expect(first.state.phase).toBe('training');
    expect(first.state.community_attempted).toBe(false);
    expect(calls).toEqual(['deploy', 'setup', 'start']);

    const second = await execute(
      'launch',
      ctx({
        store,
        args: { runId: first.state.run_id },
        deps: {
          deploy: async () => {
            calls.push('deploy-again');
            throw new Error('second deploy');
          },
          probe: async () => ({ pid: '42', pid_alive: true, run_log_bytes: 12, report_present: false, merged_present: false }),
        },
      }),
    );
    expect(second.action).toBe('watch');
    expect(calls).not.toContain('deploy-again');

    const tearing = ctx({
      store,
      args: { runId: first.state.run_id, yes: true },
      deps: {
        terminate: async (podId) => {
          calls.push(`terminate:${podId}`);
        },
        listRemotePods: async () => [],
      },
    });
    await execute('teardown', tearing);
    await execute('teardown', tearing);
    expect(calls.filter((call) => call.startsWith('terminate:'))).toEqual(['terminate:pod-new']);
    expect(store.load(first.state.run_id).phase).toBe('torn_down');
  });

  it('resume reattaches to the checkpoint offset and does not deploy', async () => {
    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-live', ip: '10.1.1.1', port: 22 } }, FIXED.toISOString());
    state = applyEvent(state, { type: 'SETUP_DONE' }, FIXED.toISOString());
    state = applyEvent(state, { type: 'TRAIN_START', pid: '7' }, FIXED.toISOString());
    const store = memoryStore([state]);
    const calls = [];
    const result = await execute(
      'resume',
      ctx({
        store,
        args: { runId },
        deps: {
          deploy: async () => {
            calls.push('deploy');
          },
          probe: async () => ({ pid: '7', pid_alive: true, run_log_bytes: 4096, report_present: false, merged_present: true }),
        },
      }),
    );
    expect(calls).toEqual([]);
    expect(result.action).toBe('watch');
    expect(result.logOffset).toBe(4096);
    expect(store.load(runId).checkpoints.run_log_bytes).toBe(4096);
  });

  it('restarts a dead job on the same pod only with --restart-train-on-same-pod', async () => {
    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-live', ip: '10.1.1.1', port: 22 } }, FIXED.toISOString());
    state = applyEvent(state, { type: 'SETUP_DONE' }, FIXED.toISOString());
    state = applyEvent(state, { type: 'TRAIN_START', pid: '7' }, FIXED.toISOString());
    state = applyEvent(
      state,
      { type: 'CHECKPOINT', checkpoints: { pid: '7', pid_alive: false, run_log_bytes: 900, report_present: false } },
      FIXED.toISOString(),
    );
    const store = memoryStore([state]);
    const starts = [];
    const deps = {
      probe: async () => ({ pid: '7', pid_alive: false, run_log_bytes: 900, report_present: false, merged_present: false }),
      startJob: async () => {
        starts.push('start');
        return { alreadyRunning: false, pid: '8' };
      },
    };

    await expect(execute('resume', ctx({ store, args: { runId }, deps }))).rejects.toMatchObject({
      code: 'EXTERNAL',
    });
    expect(starts).toEqual([]);

    const restarted = await execute('resume', ctx({ store, args: { runId, restartTrainOnSamePod: true }, deps }));
    expect(starts).toEqual(['start']);
    expect(restarted.state.run_restarts).toBe(1);
    expect(restarted.state.phase).toBe('training');
    expect(restarted.state.pod.id).toBe('pod-live');

    await expect(
      execute(
        'resume',
        ctx({
          store,
          args: { runId, restartTrainOnSamePod: true },
          deps: {
            ...deps,
            probe: async () => ({ pid: '8', pid_alive: true, run_log_bytes: 1000, report_present: false, merged_present: false }),
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'USER' });
  });

  it('refuses to start when the post-setup probe fails', async () => {
    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-probe', ip: '1.1.1.1', port: 22 } }, FIXED.toISOString());
    state = applyEvent(state, { type: 'SETUP_DONE' }, FIXED.toISOString());
    const store = memoryStore([state]);
    await expect(
      execute(
        'launch',
        ctx({
          store,
          args: { runId },
          deps: {
            probe: async () => {
              throw new Error('ssh down');
            },
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'EXTERNAL' });
  });

  it('aborts watch at the budget cap without terminating the pod', async () => {    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(
      state,
      { type: 'LAUNCH_READY', pod: { id: 'pod-cost', ip: '1.2.3.4', port: 22, costPerHr: 1 } },
      FIXED.toISOString(),
    );
    state = applyEvent(state, { type: 'SETUP_DONE' }, FIXED.toISOString());
    state = applyEvent(state, { type: 'TRAIN_START', pid: '7' }, FIXED.toISOString());
    const store = memoryStore([state]);
    const later = new Date(FIXED.getTime() + 90 * 60 * 1000); // 1.5 h at $1/h
    await expect(
      execute(
        'watch',
        ctx({
          store,
          args: { runId, maxCostUsd: 1, timeoutMs: 9_999_999 },
          now: () => later,
          maxTicks: 3,
          deps: {
            probe: async () => ({ pid: '7', pid_alive: true, run_log_bytes: 10, report_present: false }),
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'EXTERNAL' });
    expect(store.load(runId).pod.terminated).toBe(false);
  });

  it('refuses --max-cost-usd when the pod cost is unknown', async () => {
    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(
      state,
      { type: 'LAUNCH_READY', pod: { id: 'pod-nocost', ip: '1.2.3.4', port: 22 } },
      FIXED.toISOString(),
    );
    const store = memoryStore([state]);
    await expect(
      execute(
        'watch',
        ctx({ store, args: { runId, maxCostUsd: 1, timeoutMs: 9_999_999 }, maxTicks: 2 }),
      ),
    ).rejects.toMatchObject({ code: 'ENV' });
  });
});

describe('retry and backoff', () => {
  it('applies equal jitter and never retries a Community Cloud refusal', async () => {
    expect(computeDelayMs(0, { baseMs: 100, factor: 2, jitter: 0 })).toBe(50);
    expect(computeDelayMs(1, { baseMs: 100, factor: 2, jitter: 0 })).toBe(100);
    expect(computeDelayMs(0, { baseMs: 100, factor: 2, jitter: 1 })).toBe(100);
    expect(computeDelayMs(2, { baseMs: 100, maxMs: 150, factor: 2, jitter: 1 })).toBe(150);
    expect(shouldRetryError(Object.assign(new Error('start timed out'), { retryable: false }))).toBe(false);

    const sleeps = [];
    let calls = 0;
    await expect(
      withRetry(
        () => {
          calls += 1;
          throw new CliError('RUNPOD_COMMUNITY_FORBIDDEN', 'Refusing RunPod Community Cloud', { exitCode: 1 });
        },
        { retries: 5, sleep: async (ms) => sleeps.push(ms), jitter: () => 0 },
      ),
    ).rejects.toThrow(/Community Cloud/);
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
    expect(shouldRetryError(Object.assign(new Error('no'), { status: 401 }))).toBe(false);
    expect(shouldRetryError(Object.assign(new Error('later'), { status: 503 }))).toBe(true);
    expect(shouldRetryError(Object.assign(new Error('rate'), { status: 429 }))).toBe(true);
  });

  it('retries retryable RunPod/R2 failures with exponential delays', async () => {
    const sleeps = [];
    let calls = 0;
    const result = await withRetry(
      () => {
        calls += 1;
        if (calls < 3) {
          const err = new Error('RunPod HTTP 503');
          err.status = 503;
          throw err;
        }
        return 'ok';
      },
      { retries: 4, baseMs: 100, maxMs: 10_000, factor: 2, jitter: () => 0, sleep: async (ms) => sleeps.push(ms) },
    );
    expect(result).toBe('ok');
    expect(sleeps).toEqual([50, 100]);
  });
});

describe('artifact naming and hash verification', () => {
  it('names K-quant GGUFs and the silly_brain base, and rejects IQ* names', () => {
    expect(brainPlusFilename(CONTRACT, 'Q4_K_M')).toBe(`pokebreeder-qwen3.5-0.8b-${CONTRACT}.q4_k_m.gguf`);
    expect(brainPlusFilename(CONTRACT, 'Q4_K_S')).toBe(`pokebreeder-qwen3.5-0.8b-${CONTRACT}.q4_k_s.gguf`);
    expect(brainPlusFilename(CONTRACT, 'Q3_K_M')).toBe(`pokebreeder-qwen3.5-0.8b-${CONTRACT}.q3_k_m.gguf`);
    expect(SILLY_BRAIN_FILENAME).toBe('qwen3.5-0.8b-base.q4_k_m.gguf');
    expect(() => brainPlusFilename('not-a-version', 'Q4_K_M')).toThrow(/contract_version/);
    expect(() => brainPlusFilename(CONTRACT, 'IQ4_XS')).toThrow(/IQ/);
  });

  it('verifies SHA-256 and resumes a .part file from its byte offset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pb-gguf-'));
    const filename = brainPlusFilename(CONTRACT, 'Q4_K_M');
    const body = 'gguf-bytes';
    const filePath = join(dir, filename);
    writeFileSync(filePath, body);
    const digest = sha(body);
    expect(await sha256File(filePath)).toBe(digest);
    expect(await verifyArtifactFile(filePath, { filename, sha256: digest, size_bytes: body.length })).toMatchObject({
      ok: true,
      reason: 'match',
    });
    expect((await verifyArtifactFile(filePath, { filename, sha256: 'a'.repeat(64), size_bytes: body.length })).reason).toBe(
      'sha256_mismatch',
    );
    expect(planDownload(4, 10)).toEqual({ action: 'resume', offset: 4, remaining: 6, remoteSize: 10 });
    expect(planDownload(10, 10).action).toBe('complete');
    expect(planDownload(11, 10).action).toBe('corrupt');

    const partPath = `${filePath}.part`;
    writeFileSync(partPath, body.slice(0, 4));
    expect(preparePartial(`${filePath}.missing`, partPath, body.length)).toMatchObject({ action: 'resume', offset: 4 });
  });

  it('downloads from the .part offset and refuses publish until the hash matches', async () => {
    const filename = brainPlusFilename(CONTRACT, 'Q4_K_M');
    const gguf = 'Q4KM-bytes';
    const silly = 'BASE-bytes';
    const report = {
      run_id: 'train-20261210T150405Z-full',
      contract_version: CONTRACT,
      artifacts: [{ quant: 'Q4_K_M', filename, size_bytes: gguf.length, sha256: sha(gguf) }],
    };
    const reportText = `${JSON.stringify(report)}\n`;
    const files = {
      'training-report.json': reportText,
      [filename]: gguf,
      [SILLY_BRAIN_FILENAME]: silly,
    };
    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-fetch', ip: '127.0.0.1', port: 22 } }, FIXED.toISOString());
    const store = memoryStore([state]);
    const rootDir = mkdtempSync(join(tmpdir(), 'pb-fetch-'));
    const ranges = [];
    const base = ctx({
      store,
      rootDir,
      args: { runId },
      deps: {
        remoteSize: async (_pod, remotePath) => {
          const name = remotePath.split('/').pop();
          return files[name] == null ? null : Buffer.byteLength(files[name]);
        },
        remoteSha256: async (_pod, remotePath) => sha(files[remotePath.split('/').pop()]),
        downloadRange: async ({ remotePath, localPart, offset }) => {
          const name = remotePath.split('/').pop();
          ranges.push({ name, offset });
          const slice = Buffer.from(files[name]).subarray(offset);
          writeFileSync(localPart, slice, { flag: offset === 0 ? 'w' : 'a' });
          return { bytesWritten: slice.length };
        },
      },
    });
    mkdirSync(join(rootDir, 'artifacts', 'models'), { recursive: true });
    writeFileSync(join(rootDir, 'artifacts', 'models', `${filename}.part`), gguf.slice(0, 4));
    const fetched = await execute('fetch', base);
    expect(fetched.state.phase).toBe('fetched');
    expect(ranges.find((row) => row.name === filename)).toEqual({ name: filename, offset: 4 });
    expect(await sha256File(join(rootDir, 'artifacts', 'models', filename))).toBe(sha(gguf));

    const refused = ctx({ store: memoryStore([emptyState(runId, 'full')]), args: { runId } });
    await expect(execute('publish', refused)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });

    const remote = new Map();
    let stagingManifest = null;
    const ops = [];
    const published = await execute('publish', {
      ...base,
      store,
      deps: {
        ...base.deps,
        putObject: async (spec) => {
          ops.push(`put:${spec.key}`);
          remote.set(spec.key, { size: spec.size, sha256: spec.sha256 });
        },
        putJson: async (key, value) => {
          ops.push(`manifest:${key}`);
          remote.set(key, { size: 1 });
          stagingManifest = value;
        },
        headObject: async (key) =>
          remote.has(key)
            ? { ok: true, size: remote.get(key).size, sha256: remote.get(key).sha256 ?? null }
            : { ok: false, size: null, sha256: null },
      },
    });
    expect(published.state.phase).toBe('published');
    expect(published.uploaded).toBe(3);
    expect(published.skipped).toBe(0);
    expect([...remote.keys()].some((key) => key.includes(filename))).toBe(true);
    expect(remote.has('staging/manifest-staging.json')).toBe(true);
    // R2-DELTA-10: the staging manifest is written only after every object upload.
    expect(ops[ops.length - 1]).toBe('manifest:staging/manifest-staging.json');
    expect(ops.filter((op) => op.startsWith('put:')).length).toBe(3);
    expect(stagingManifest.silly_brain).toBe(SILLY_BRAIN_FILENAME);
    expect(stagingManifest.silly_brain_sha256).toBe(sha(silly));
    expect(stagingManifest.silly_brain_size_bytes).toBe(silly.length);
    // B04-M3: the staged set is recorded locally so the committed report stays reproducible.
    const localManifest = JSON.parse(readFileSync(join(rootDir, 'artifacts', 'models', '.manifest.json'), 'utf8'));
    expect(localManifest.run_id).toBe(runId);
    expect(localManifest.objects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ filename, sha256: sha(gguf), size_bytes: gguf.length }),
        expect.objectContaining({ filename: SILLY_BRAIN_FILENAME, sha256: sha(silly) }),
        expect.objectContaining({ filename: 'training-report.json', sha256: sha(reportText) }),
      ]),
    );
  });
});

describe('publish ordering and remote SHA verification (R2-DELTA-10/11)', () => {
  function publishFixture() {
    const filename = brainPlusFilename(CONTRACT, 'Q4_K_M');
    const gguf = 'Q4KM-bytes';
    const silly = 'BASE-bytes';
    const report = {
      run_id: 'train-20261210T150405Z-full',
      run_mode: 'full',
      contract_version: CONTRACT,
      artifacts: [{ quant: 'Q4_K_M', filename, size_bytes: gguf.length, sha256: sha(gguf) }],
    };
    const reportText = `${JSON.stringify(report)}\n`;
    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-pub', ip: '127.0.0.1', port: 22 } }, FIXED.toISOString());
    state = applyEvent(
      state,
      {
        type: 'FETCH_VERIFIED',
        verifiedAt: FIXED.toISOString(),
        reportRunId: runId,
        checks: [
          { filename, actualSha256: sha(gguf), actualSize: gguf.length },
          { filename: SILLY_BRAIN_FILENAME, actualSha256: sha(silly), actualSize: silly.length },
          {
            filename: 'training-report.json',
            actualSha256: sha(reportText),
            actualSize: Buffer.byteLength(reportText),
          },
        ],
      },
      FIXED.toISOString(),
    );
    const store = memoryStore([state]);
    const rootDir = mkdtempSync(join(tmpdir(), 'pb-publish-'));
    mkdirSync(join(rootDir, 'artifacts', 'models'), { recursive: true });
    writeFileSync(join(rootDir, 'artifacts', 'models', filename), gguf);
    writeFileSync(join(rootDir, 'artifacts', 'models', SILLY_BRAIN_FILENAME), silly);
    writeFileSync(join(rootDir, 'artifacts', 'models', 'training-report.json'), reportText);
    const bytes = (name) => (name === 'training-report.json' ? reportText : name === SILLY_BRAIN_FILENAME ? silly : gguf);
    const byKey = (key) => {
      const name = key.split('/').pop();
      return ['training-report.json', SILLY_BRAIN_FILENAME, filename].includes(name) ? { filename: name, bytes: bytes(name) } : null;
    };
    return { base: ctx({ store, rootDir, args: { runId } }), store, rootDir, runId, filename, bytes, byKey };
  }

  function publishDeps(fx, { remote = new Map(), ops = null, head } = {}) {
    return {
      ...fx.base.deps,
      putObject: async (spec) => {
        ops?.push(`put:${spec.key}`);
        remote.set(spec.key, { size: spec.size, sha256: spec.sha256 });
      },
      putJson: async (key, value) => {
        ops?.push(`manifest:${key}`);
        remote.set(key, { size: 1, manifest: value });
      },
      headObject: head ?? (async (key) =>
        remote.has(key)
          ? { ok: true, size: remote.get(key).size, sha256: remote.get(key).sha256 ?? null }
          : { ok: false, size: null, sha256: null }),
    };
  }

  function seedRemote(fx, shaOverride = null) {
    const remote = new Map();
    for (const name of [fx.filename, SILLY_BRAIN_FILENAME, 'training-report.json']) {
      remote.set(`staging/${fx.runId}/${name}`, {
        size: Buffer.byteLength(fx.bytes(name)),
        sha256: shaOverride ?? sha(fx.bytes(name)),
      });
    }
    return remote;
  }

  it('writes manifest-staging.json only after every object passes post-upload verification (R2-DELTA-10)', async () => {
    const fx = publishFixture();
    const ops = [];
    const ok = await execute('publish', { ...fx.base, deps: publishDeps(fx, { ops }) });
    expect(ok.state.phase).toBe('published');
    expect(ops[ops.length - 1]).toBe('manifest:staging/manifest-staging.json');
    expect(ops.filter((op) => op.startsWith('put:')).length).toBe(3);

    // A failed post-upload verification never leaves a staging manifest behind.
    const fx2 = publishFixture();
    const ops2 = [];
    await expect(
      execute('publish', {
        ...fx2.base,
        deps: publishDeps(fx2, {
          ops: ops2,
          head: async (key) => {
            const entry = fx2.byKey(key);
            return entry
              ? { ok: true, size: Buffer.byteLength(entry.bytes), sha256: 'f'.repeat(64) }
              : { ok: false, size: null, sha256: null };
          },
        }),
      }),
    ).rejects.toMatchObject({ code: 'EXTERNAL', step: 'publish' });
    expect(ops2.some((op) => op.startsWith('manifest:'))).toBe(false);
    expect(fx2.store.load(fx2.runId).phase).toBe('fetched');
  });

  it('re-uploads an equal-size object whose remote SHA metadata does not match (R2-DELTA-11)', async () => {
    const fx = publishFixture();
    const remote = seedRemote(fx, 'e'.repeat(64)); // right size, wrong SHA: cannot be trusted
    const puts = [];
    const res = await execute('publish', { ...fx.base, deps: publishDeps(fx, { remote, ops: puts }) });
    expect(res.state.phase).toBe('published');
    expect(puts.filter((op) => op.startsWith('put:')).length).toBe(3);
    expect(res.uploaded).toBe(3);
  });

  it('skips objects whose remote size AND SHA metadata both match', async () => {
    const fx = publishFixture();
    const remote = seedRemote(fx);
    const ops = [];
    const res = await execute('publish', { ...fx.base, deps: publishDeps(fx, { remote, ops }) });
    expect(res.state.phase).toBe('published');
    expect(ops.filter((op) => op.startsWith('put:'))).toEqual([]);
    expect(res.uploaded).toBe(0);
    expect(res.skipped).toBe(3);
  });

  it('refuses to publish when the remote object carries no SHA metadata after upload', async () => {
    const fx = publishFixture();
    let manifestTried = false;
    await expect(
      execute('publish', {
        ...fx.base,
        deps: {
          ...fx.base.deps,
          putObject: async () => {},
          putJson: async () => {
            manifestTried = true;
          },
          headObject: async (key) => {
            const entry = fx.byKey(key);
            return entry
              ? { ok: true, size: Buffer.byteLength(entry.bytes), sha256: null }
              : { ok: false, size: null, sha256: null };
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'EXTERNAL' });
    expect(manifestTried).toBe(false);
  });
});

describe('promote (B04-M2/M3)', () => {
  function promoteFixture({ runMode = 'full', legalText, withSillyFile = true, withArtifacts = true, manifest = null, sillyBytes = 'silly-bytes' } = {}) {
    const filename = brainPlusFilename(CONTRACT, 'Q4_K_M');
    const gguf = 'Q4KM-bytes';
    const runId = 'train-20261210T144619Z-full';
    const report = {
      schema_version: '1.0.0',
      run_id: runId,
      run_mode: runMode,
      contract_version: CONTRACT,
      artifacts: [{ quant: 'Q4_K_M', filename, size_bytes: gguf.length, sha256: sha(gguf) }],
    };
    const reportText = `${JSON.stringify(report, null, 2)}\n`;
    const sillySha = sha(sillyBytes);
    const legal =
      legalText ??
      [
        '# Model Modifications Notice (Apache-2.0 §4)',
        '| Artifact | Quant | SHA-256 | Bytes |',
        `| \`qwen3.5-0.8b-base.q4_k_m.gguf\` | \`Q4_K_M\` | \`${sillySha}\` | \`${Buffer.byteLength(sillyBytes)}\` |`,
        `- Full \`run_id\`: \`${runId}\``,
      ].join('\n');
    const rootDir = mkdtempSync(join(tmpdir(), 'pb-promote-'));
    mkdirSync(join(rootDir, 'artifacts', 'models'), { recursive: true });
    mkdirSync(join(rootDir, 'legal'), { recursive: true });
    writeFileSync(join(rootDir, 'artifacts', 'models', 'training-report.json'), reportText);
    if (withArtifacts) writeFileSync(join(rootDir, 'artifacts', 'models', filename), gguf);
    if (withSillyFile) writeFileSync(join(rootDir, 'artifacts', 'models', SILLY_BRAIN_FILENAME), sillyBytes);
    writeFileSync(join(rootDir, 'legal', 'MODIFICATIONS.md'), legal);
    if (manifest) {
      writeFileSync(join(rootDir, 'artifacts', 'models', '.manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    }
    return { base: ctx({ rootDir, args: { dataset: 'full' } }), rootDir, filename, gguf, reportText, sillySha, runId };
  }

  const objectFor = (fx, name, bytes) => ({ key: `staging/${fx.runId}/${name}`, filename: name, size_bytes: Buffer.byteLength(bytes), sha256: sha(bytes) });

  it('promotes the full report into docs/reports/training-report-final.json and verifies the legal provenance', async () => {
    const fx = promoteFixture();
    const res = await execute('promote', fx.base);
    expect(res.code).toBe(0);
    expect(res.promoted.run_id).toBe(fx.runId);
    expect(res.promoted.sillySha256).toBe(fx.sillySha);
    expect(res.promoted.digests.join('\n')).toContain(sha(fx.gguf));
    const finalPath = join(fx.rootDir, 'docs', 'reports', 'training-report-final.json');
    expect(readFileSync(finalPath, 'utf8')).toBe(fx.reportText);
  });

  it('promotes from .manifest.json alone when the GGUFs are no longer on disk (B04-M3)', async () => {
    const fx = promoteFixture({ withArtifacts: false, withSillyFile: false });
    writeFileSync(
      join(fx.rootDir, 'artifacts', 'models', '.manifest.json'),
      `${JSON.stringify(
        {
          run_id: fx.runId,
          contract_version: CONTRACT,
          silly_brain: SILLY_BRAIN_FILENAME,
          objects: [objectFor(fx, fx.filename, fx.gguf), objectFor(fx, SILLY_BRAIN_FILENAME, 'silly-bytes')],
        },
        null,
        2,
      )}\n`,
    );
    const res = await execute('promote', fx.base);
    expect(res.promoted.sillySha256).toBe(fx.sillySha);
  });

  it('dry-run promotes nothing', async () => {
    const fx = promoteFixture();
    const res = await execute('promote', { ...fx.base, dryRun: true });
    expect(res.promoted.dryRun).toBe(true);
    expect(() => readFileSync(join(fx.rootDir, 'docs', 'reports', 'training-report-final.json'))).toThrow();
  });

  it('refuses to promote a pilot report', async () => {
    const fx = promoteFixture({ runMode: 'pilot' });
    await expect(execute('promote', fx.base)).rejects.toMatchObject({ code: 'STATE' });
  });

  it('fails when legal/MODIFICATIONS.md is missing or does not record the promoted run_id', async () => {
    const missing = promoteFixture();
    rmSync(join(missing.rootDir, 'legal', 'MODIFICATIONS.md'));
    await expect(execute('promote', missing.base)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });

    const stale = promoteFixture({ legalText: '# Notice\n- Full `run_id`: `train-19990101T000000Z-old`\n' });
    await expect(execute('promote', stale.base)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });
  });

  it('fails when the silly-brain SHA sources disagree or none is verifiable', async () => {
    const conflicting = promoteFixture({ sillyBytes: 'silly-bytes' });
    // The tracked doc records a different hash than the local file.
    const doc = readFileSync(join(conflicting.rootDir, 'legal', 'MODIFICATIONS.md'), 'utf8').replace(
      conflicting.sillySha,
      'a'.repeat(64),
    );
    writeFileSync(join(conflicting.rootDir, 'legal', 'MODIFICATIONS.md'), doc);
    await expect(execute('promote', conflicting.base)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });

    const unverifiable = promoteFixture({ withSillyFile: false });
    await expect(execute('promote', unverifiable.base)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });

    const conflictingManifest = promoteFixture({
      manifest: {
        run_id: 'train-20261210T144619Z-full',
        objects: [
          { key: `staging/train-20261210T144619Z-full/${SILLY_BRAIN_FILENAME}`, filename: SILLY_BRAIN_FILENAME, size_bytes: 'different-bytes'.length, sha256: sha('different-bytes') },
        ],
      },
    });
    await expect(execute('promote', conflictingManifest.base)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });
  });

  it('fails when the staged/on-disk Brain Plus artifact disagrees with the report (B04-M3)', async () => {
    const fx = promoteFixture();
    const manifest = {
      run_id: fx.runId,
      objects: [{ key: `staging/${fx.runId}/${fx.filename}`, filename: fx.filename, size_bytes: fx.gguf.length, sha256: 'b'.repeat(64) }],
    };
    writeFileSync(join(fx.rootDir, 'artifacts', 'models', '.manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await expect(execute('promote', fx.base)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });
  });
});

describe('operator dry-run', () => {
  it('plans Secure Cloud only and does not call RunPod or R2', async () => {
    const calls = [];
    const result = await execute(
      'dry-run',
      ctx({
        deps: {
          deploy: async () => {
            calls.push('deploy');
          },
          listRemotePods: async () => {
            calls.push('list');
            return [];
          },
          putObject: async () => {
            calls.push('put');
          },
        },
      }),
    );
    expect(result.code).toBe(0);
    expect(result.plan.cloud).toBe('SECURE');
    expect(result.plan.communityAttempted).toBe(false);
    expect(result.plan.publishAfterVerify).toBe(true);
    expect(result.plan.forwardR2ToPod).toBe(false);
    expect(result.plan.artifacts).toContain(brainPlusFilename(CONTRACT, 'Q4_K_M'));
    expect(result.plan.artifacts).toContain(SILLY_BRAIN_FILENAME);
    expect(calls).toEqual([]);
    expect(podForwardEnv({ RUNPOD_API_KEY: 'k', R2_SECRET_ACCESS_KEY: 's', HF_TOKEN: 'hf' })).toEqual({ HF_TOKEN: 'hf' });
  });

  it('redacts secrets in text and json logs', () => {
    const secret = 'secret-key-value';
    expect(redact(`Authorization: Bearer ${secret} R2_SECRET_ACCESS_KEY=${secret}`, [secret])).not.toContain(secret);
    const line = formatLog(
      {
        ts: '2026-12-10T15:04:05.000Z',
        level: 'info',
        step: 'publish',
        runId: 'train-20261210T150405Z-full',
        msg: 'uploaded',
        fields: {},
      },
      false,
    );
    expect(line).toContain('2026-12-10T15:04:05.000Z');
    expect(line).toContain('INFO');
    expect(line).toContain('publish');
    expect(line).toContain('run_id=train-20261210T150405Z-full');
    const json = JSON.parse(
      formatLog(
        {
          ts: '2026-12-10T15:04:05.000Z',
          level: 'info',
          step: 'publish',
          runId: 'train-20261210T150405Z-full',
          msg: 'uploaded',
          fields: {},
        },
        true,
      ),
    );
    expect(json).toMatchObject({ ts: '2026-12-10T15:04:05.000Z', level: 'info', step: 'publish', run_id: 'train-20261210T150405Z-full' });
  });

  it('never lists Community Cloud as a deploy target in the pod driver', () => {
    const src = readFileSync(new URL('./runpod-train.mjs', import.meta.url), 'utf8');
    expect(src).not.toMatch(/\['COMMUNITY'/);
    expect(src).not.toMatch(/'COMMUNITY', 'SECURE'/);
    expect(src).not.toMatch(/\['SECURE', 'COMMUNITY'\]/);
    expect(src).toContain('resolveCloudOrder');
  });

  it('round-trips the run_id state file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pb-state-'));
    const store = createFileStore(dir);
    const state = applyEvent(emptyState(createRunId('full', FIXED), 'full'), { type: 'PREFLIGHT_OK' }, FIXED.toISOString());
    store.save(state);
    expect(store.load(state.run_id).phase).toBe('preflight');
    expect(store.loadActive().run_id).toBe(state.run_id);
  });
});

describe('fetch resilience and remote integrity', () => {
  function fetchFixture({ remoteSha = null, flakyOnce = false } = {}) {
    const filename = brainPlusFilename(CONTRACT, 'Q4_K_M');
    const gguf = 'Q4KM-bytes';
    const silly = 'BASE-bytes';
    const report = {
      run_id: 'train-20261210T150405Z-full',
      contract_version: CONTRACT,
      artifacts: [{ quant: 'Q4_K_M', filename, size_bytes: gguf.length, sha256: sha(gguf) }],
    };
    const files = { 'training-report.json': `${JSON.stringify(report)}\n`, [filename]: gguf, [SILLY_BRAIN_FILENAME]: silly };
    const runId = createRunId('full', FIXED);
    let state = emptyState(runId, 'full');
    state = applyEvent(state, { type: 'LAUNCH_READY', pod: { id: 'pod-fetch', ip: '127.0.0.1', port: 22 } }, FIXED.toISOString());
    const store = memoryStore([state]);
    const rootDir = mkdtempSync(join(tmpdir(), 'pb-fetch-res-'));
    const ranges = [];
    let failed = false;
    const base = ctx({
      store,
      rootDir,
      args: { runId },
      deps: {
        remoteSize: async (_pod, remotePath) => Buffer.byteLength(files[remotePath.split('/').pop()] ?? '') || null,
        remoteSha256: async (_pod, remotePath) => remoteSha ?? sha(files[remotePath.split('/').pop()]),
        sleep: async () => {},
        downloadRange: async ({ remotePath, localPart, offset }) => {
          const name = remotePath.split('/').pop();
          ranges.push({ name, offset });
          const slice = Buffer.from(files[name]).subarray(offset);
          if (flakyOnce && !failed && name === filename) {
            failed = true;
            writeFileSync(localPart, slice.subarray(0, 3), { flag: offset === 0 ? 'w' : 'a' });
            throw new Error('ssh connection reset');
          }
          writeFileSync(localPart, slice, { flag: offset === 0 ? 'w' : 'a' });
          return { bytesWritten: slice.length };
        },
      },
    });
    return { base, store, runId, ranges, rootDir, filename };
  }

  it('resumes a dropped download from the byte offset on the file, not from zero', async () => {
    const { base, ranges, filename, rootDir } = fetchFixture({ flakyOnce: true });
    mkdirSync(join(rootDir, 'artifacts', 'models'), { recursive: true });
    const result = await execute('fetch', base);
    expect(result.state.phase).toBe('fetched');
    expect(ranges.filter((row) => row.name === filename).map((row) => row.offset)).toEqual([0, 3]);
    expect(await sha256File(join(rootDir, 'artifacts', 'models', filename))).toBe(sha('Q4KM-bytes'));
  });

  it('refuses to fetch-verify when the pod SHA-256 disagrees with the local copy', async () => {
    const { base, store, runId } = fetchFixture({ remoteSha: 'b'.repeat(64) });
    await expect(execute('fetch', base)).rejects.toThrow(/remote_sha256_mismatch/);
    expect(store.load(runId).phase).toBe('active');
    expect(store.load(runId).verified_at).toBeNull();
  });
});

describe('CLI entry point exit codes and output', () => {
  function captureMain(argv, overrides = {}) {
    const lines = [];
    const help = [];
    const logger = createLogger({ json: true, write: (_stream, line) => lines.push(line) });
    return main(argv, { logger, writeHelp: (text) => help.push(text), ...overrides }).then((code) => ({
      code,
      lines,
      help: help.join('\n'),
    }));
  }

  it('exits 1 for Community Cloud before any deps call, with a JSON error line', async () => {
    let touched = false;
    const out = await captureMain(['launch', '--cloud', 'COMMUNITY', '--json'], {
      deps: { deploy: async () => (touched = true) },
    });
    expect(out.code).toBe(1);
    expect(touched).toBe(false);
    const parsed = JSON.parse(out.lines[0]);
    expect(parsed).toMatchObject({ level: 'error', code: 'RUNPOD_COMMUNITY_FORBIDDEN', run_id: null });
  });

  it('exits 0 for --help on any command and prints the copy-paste example', async () => {
    const out = await captureMain(['watch', '--help']);
    expect(out.code).toBe(0);
    expect(out.help).toContain('node scripts/finetune/cli.mjs watch');
  });

  it('exits 2 (ENV) when a required key is missing and never prints the secret it did find', async () => {
    const out = await captureMain(['preflight', '--json'], {
      env: { RUNPOD_API_KEY: 'secret-key-value' },
      rootDir: mkdtempSync(join(tmpdir(), 'pb-main-')),
      store: memoryStore(),
      deps: localDeps(),
    });
    expect(out.code).toBe(2);
    const joined = out.lines.join('\n');
    expect(joined).toContain('R2_ENDPOINT');
    expect(joined).not.toContain('secret-key-value');
  });
});

describe('retry exclusions', () => {
  it('never retries 404 or a pod that is gone', async () => {
    const sleeps = [];
    await expect(
      withRetry(
        () => {
          throw Object.assign(new Error('not found'), { status: 404 });
        },
        { sleep: async (ms) => sleeps.push(ms), jitter: () => 0 },
      ),
    ).rejects.toThrow(/not found/);
    expect(sleeps).toEqual([]);
    expect(shouldRetryError(Object.assign(new Error('gone'), { code: 'POD_NOT_FOUND' }))).toBe(false);
  });
});
