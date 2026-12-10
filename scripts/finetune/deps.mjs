/**
 * Live RunPod / SSH / R2 adapters. Unit tests inject fakes and do not import this file.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { podForwardEnv } from './cloud.mjs';
import { CliError } from './errors.mjs';
import { headObject, putFile, putJson } from './r2.mjs';
import { withRetry } from './retry.mjs';
import {
  buildDetachedTrainCommand,
  buildLogCommand,
  buildProbeCommand,
  cmdLaunch,
  cmdSetup,
  cmdTerminate,
  queryAccount,
  refreshPodEndpoint,
  runSsh,
  setKnownHostsDir,
  sshBaseArgs,
} from './runpod-train.mjs';

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function netRetry(fn) {
  return (...args) => withRetry(() => fn(...args), { retries: 3, baseMs: 1000, maxMs: 8000 });
}

export function downloadRemoteAppend({ pod, remotePath, localPart, offset }) {
  return new Promise((resolve, reject) => {
    const remote = `tail -c +${offset + 1} ${shellQuote(remotePath)}`;
    const child = spawn('ssh', [...sshBaseArgs(pod?.id), '-p', String(pod.port), `root@${pod.ip}`, remote], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = createWriteStream(localPart, { flags: offset === 0 ? 'w' : 'a' });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.stdout.pipe(out);
    const fail = (err) => reject(err);
    child.on('error', fail);
    out.on('error', fail);
    child.on('close', (code) => {
      out.end(() => {
        if (code !== 0) {
          reject(new Error(`SSH download failed (exit ${code}): ${stderr.slice(0, 180)}`));
          return;
        }
        resolve({ bytesWritten: out.bytesWritten });
      });
    });
  });
}

export function buildDefaultDeps({ env, rootDir, apiKey }) {
  setKnownHostsDir(join(rootDir, 'artifacts', 'models', 'runs'));
  const legacyState = join('artifacts', 'models', '.pod-state.json');
  return {
    nodeMajor: () => Number(process.versions.node.split('.')[0]),
    sshPubKeyExists: () => existsSync(join(homedir(), '.ssh', 'id_ed25519.pub')),
    datasetReady(root, dataset) {
      const missing = ['train.jsonl', 'val.jsonl', 'test.jsonl', 'imatrix-calib.txt'].filter(
        (name) => !existsSync(join(root, 'artifacts', 'datasets', dataset, name)),
      );
      return { ok: missing.length === 0, missing };
    },
    readContractVersion(root) {
      const prompts = JSON.parse(readFileSync(join(root, 'contracts', 'prompts.json'), 'utf8'));
      if (!prompts.contract_version) {
        throw new Error('contracts/prompts.json has no contract_version');
      }
      return prompts.contract_version;
    },
    listRemotePods: async () => (await queryAccount(apiKey)).pods ?? [],
    listNetworkVolumes: async () => (await queryAccount(apiKey)).networkVolumes ?? [],
    deploy: ({ dataset, gpu, onPodCreated }) =>
      cmdLaunch(
        apiKey,
        {
          dataset,
          dataDir: `artifacts/datasets/${dataset}`,
          step: 'launch',
          cloud: 'SECURE',
          gpu,
          fallbackGpu: false,
          disableStage2Qat: false,
          exportQ4KS: '1',
          exportQ3KM: '0',
          podId: '',
          stateFile: legacyState,
          keepPod: true,
          help: false,
          forwardR2: false,
        },
        rootDir,
        { onPodCreated },
      ),
    terminate: (podId) => cmdTerminate(apiKey, { stateFile: legacyState, podId }, rootDir, podId),
    refreshSsh: netRetry((podId) => refreshPodEndpoint(apiKey, podId)),
    setup: (pod, opts) => cmdSetup(pod, { ...opts, forwardR2: false }, podForwardEnv(env), rootDir),
    startJob: netRetry(async (pod, opts) => {
      // The start command must never hold the launch for the whole training run: 60 s cap.
      const res = runSsh(pod, buildDetachedTrainCommand(opts), { capture: true, check: false, timeoutMs: 60_000 });
      if (res.error?.code === 'ETIMEDOUT') {
        const err = new CliError(
          'EXTERNAL',
          'The SSH start call did not return within 60s. The job may still be running: check `logs --tail`, then `resume`.',
          { step: 'launch' },
        );
        err.retryable = false;
        throw err;
      }
      if (res.status !== 0) {
        throw new Error(`SSH start failed (exit ${res.status}): ${String(res.stderr ?? '').trim().slice(0, 200)}`);
      }
      const text = res.stdout ?? '';
      return {
        alreadyRunning: text.includes('ALREADY_RUNNING'),
        pid: text.includes('ALREADY_RUNNING') ? null : text.match(/\d+/)?.[0] ?? null,
      };
    }),
    probe: netRetry(async (pod) => {
      const res = runSsh(pod, buildProbeCommand(), { capture: true, check: true });
      const line = String(res.stdout ?? '')
        .trim()
        .split(/\r?\n/)
        .filter((row) => row.startsWith('{'))
        .pop();
      return JSON.parse(line);
    }),
    readLog: netRetry(async (pod, { offset = null, tail = null } = {}) => {
      const res = runSsh(pod, buildLogCommand(offset, { tail }), { capture: true, check: false });
      const text = res.stdout ?? '';
      return { text, nextOffset: (offset ?? 0) + Buffer.byteLength(text) };
    }),
    remoteSize: netRetry(async (pod, remotePath) => {
      const quoted = shellQuote(remotePath);
      const res = runSsh(pod, `if [ -f ${quoted} ]; then wc -c < ${quoted}; else echo MISSING; fi`, {
        capture: true,
        check: false,
      });
      const text = String(res.stdout ?? '').trim();
      if (!text || text === 'MISSING' || res.status !== 0) return null;
      const size = Number(text.split(/\s+/).pop());
      return Number.isFinite(size) ? size : null;
    }),
    remoteSha256: netRetry(async (pod, remotePath) => {
      const res = runSsh(pod, `sha256sum ${shellQuote(remotePath)} | cut -d' ' -f1`, { capture: true, check: true });
      const hex = String(res.stdout ?? '').trim();
      if (!/^[a-f0-9]{64}$/.test(hex)) {
        throw new Error(`Unexpected sha256sum output for ${remotePath}`);
      }
      return hex;
    }),
    downloadRange: (spec) => downloadRemoteAppend(spec),
    putObject: (spec) =>
      putFile(env, spec.key, spec.filePath, {
        sha256: spec.sha256,
        size: spec.size,
        contentType: spec.contentType,
        cacheControl: spec.cacheControl,
      }),
    putJson: (key, value) => putJson(env, key, value),
    headObject: (key) => headObject(env, key),
    gitignored(rel) {
      const res = spawnSync('git', ['check-ignore', '-q', '--', rel], { cwd: rootDir });
      return res.status === 0;
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
