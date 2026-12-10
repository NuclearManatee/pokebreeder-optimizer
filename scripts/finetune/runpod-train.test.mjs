import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { CliError } from './errors.mjs';
import {
  buildDetachedTrainCommand,
  buildPodEnvLines,
  buildProbeCommand,
  buildQualitativeCommand,
  isSha40,
  loadPinnedRequirements,
  parseFinetuneArgs,
  resolveDriverGitSha,
  runFinetuneCli,
  setKnownHostsDir,
  setOutputSink,
  sshBaseArgs,
  sshStdioOptions,
} from './runpod-train.mjs';

// `bash` on PATH can be the WSL shim on Windows; prefer Git Bash.
function resolveBash() {
  if (process.env.PB_BASH) return process.env.PB_BASH;
  if (process.platform === 'win32') {
    for (const candidate of [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    ]) {
      try {
        if (existsSync(candidate)) return candidate;
      } catch {
        // try the next candidate
      }
    }
  }
  return 'bash';
}

const BASH = resolveBash();

// Git Bash on Windows has no pgrep (the pod does). Inject a no-match shim so the
// executable start-command tests can run locally.
const PGREP_SHIM_ENV = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-shim-'));
  writeFileSync(join(dir, 'pgrep'), '#!/bin/bash\nexit 1\n');
  chmodSync(join(dir, 'pgrep'), 0o755);
  return { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` };
})();

const PGREP_ERROR_ENV = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-shim-err-'));
  writeFileSync(join(dir, 'pgrep'), '#!/bin/bash\nexit 2\n');
  chmodSync(join(dir, 'pgrep'), 0o755);
  return { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` };
})();

describe('scripts/finetune/runpod-train detached training', () => {
  it('returns immediately, writes the pid in the work dir, and refuses a concurrent start', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'pb-detach-')).replace(/\\/g, '/');
    const opts = { dataset: 'pilot', exportQ4KS: '1', exportQ3KM: '0', disableStage2Qat: false };
    const cmd = buildDetachedTrainCommand(opts, { inner: 'sleep 3', workDir });
    expect(cmd).toContain('</dev/null');
    expect(cmd).toContain('[m]l/02_train_lora_qat.py');
    expect(cmd).toContain('pgrep is required');

    const started = Date.now();
    const res = spawnSync(BASH, ['-c', cmd], { encoding: 'utf8', env: PGREP_SHIM_ENV });
    const elapsed = Date.now() - started;

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('STARTED');
    expect(elapsed).toBeLessThan(2500);
    const pidPath = join(workDir, 'artifacts', 'models', 'run.pid');
    expect(readFileSync(pidPath, 'utf8').trim()).toMatch(/^\d+$/);

    // The pid-file check refuses a second start while the first job is alive.
    const second = spawnSync(BASH, ['-c', cmd], { encoding: 'utf8', env: PGREP_SHIM_ENV });
    expect(second.stdout).toContain('ALREADY_RUNNING');
    expect(second.stdout).not.toContain('STARTED');

    // The mkdir lock is the atomic guard: it still refuses when the pid file is gone.
    rmSync(pidPath);
    const third = spawnSync(BASH, ['-c', cmd], { encoding: 'utf8', env: PGREP_SHIM_ENV });
    expect(third.stdout).toContain('ALREADY_RUNNING');
    expect(third.stdout).not.toContain('STARTED');
  });

  it('fails closed on a stale lock instead of racing to reclaim it', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'pb-stale-')).replace(/\\/g, '/');
    const models = join(workDir, 'artifacts', 'models');
    mkdirSync(join(models, 'run.lock'), { recursive: true });
    const deadPid = spawnSync(BASH, ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(models, 'run.lock', 'pid'), `${deadPid}\n`);

    const opts = { dataset: 'pilot', exportQ4KS: '1', exportQ3KM: '0', disableStage2Qat: false };
    const res = spawnSync(BASH, ['-c', buildDetachedTrainCommand(opts, { inner: 'sleep 3', workDir })], {
      encoding: 'utf8',
      env: PGREP_SHIM_ENV,
    });
    expect(res.status).toBe(4);
    expect(res.stderr).toContain('STALE_LOCK');
    expect(res.stdout).not.toContain('STARTED');
  });

  it('fails closed when pgrep itself errors', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'pb-pgerr-')).replace(/\\/g, '/');
    const opts = { dataset: 'pilot', exportQ4KS: '1', exportQ3KM: '0', disableStage2Qat: false };
    const res = spawnSync(BASH, ['-c', buildDetachedTrainCommand(opts, { inner: 'sleep 3', workDir })], {
      encoding: 'utf8',
      env: PGREP_ERROR_ENV,
    });
    expect(res.status).toBe(4);
    expect(res.stderr).toContain('pgrep failed');
    expect(res.stdout).not.toContain('STARTED');
  });

  it('probes a live trainer by pgrep even when the pid file is missing', () => {
    expect(buildProbeCommand()).toContain('ml/02_train_lora_qat.py');
  });

  it('never gives the local ssh client our stdin pipe', () => {
    expect(sshStdioOptions(true)[0]).toBe('ignore');
    expect(sshStdioOptions(false)[0]).toBe('ignore');
  });
});

describe('scripts/finetune/runpod-train SSH host-key policy', () => {
  it('scopes accept-new host keys per pod instead of trusting every host', () => {
    setKnownHostsDir('C:/tmp/pb-runs');
    const args = sshBaseArgs('pod-abc').join(' ');
    expect(args).toContain('StrictHostKeyChecking=accept-new');
    expect(args).toContain('pod-abc.known_hosts');
    expect(args).not.toContain('/dev/null');
  });
});

describe('scripts/finetune/runpod-train legacy driver', () => {
  it('retires --step all and points at cli.mjs', async () => {
    const messages = [];
    setOutputSink({ info: () => {}, error: (msg) => messages.push(String(msg)) });
    expect(await runFinetuneCli(['--step', 'all'])).toBe(1);
    expect(messages.join('\n')).toMatch(/retired/);
    expect(messages.join('\n')).toMatch(/cli\.mjs/);
  });
});

describe('scripts/finetune/runpod-train driver provenance (B04-M5 / R2-DELTA-9)', () => {
  it('isSha40 accepts only 40-hex values that are not all zeros', () => {
    expect(isSha40('a'.repeat(40))).toBe(true);
    expect(isSha40('0'.repeat(40))).toBe(false);
    expect(isSha40('a'.repeat(39))).toBe(false);
    expect(isSha40('A'.repeat(40))).toBe(false);
    expect(isSha40('')).toBe(false);
    expect(isSha40(null)).toBe(false);
  });

  it('uses git HEAD when available, even when GIT_SHA is also set', () => {
    expect(resolveDriverGitSha({ runGit: () => `  ${'a'.repeat(40)}\n`, envSha: 'b'.repeat(40) })).toBe('a'.repeat(40));
  });

  it('falls back to a real GIT_SHA when git is unavailable', () => {
    expect(
      resolveDriverGitSha({
        runGit: () => {
          throw new Error('git not found');
        },
        envSha: 'c'.repeat(40),
      }),
    ).toBe('c'.repeat(40));
  });

  it('treats a zeroed git answer as missing and falls back to GIT_SHA', () => {
    expect(resolveDriverGitSha({ runGit: () => '0'.repeat(40), envSha: 'd'.repeat(40) })).toBe('d'.repeat(40));
  });

  it('fails closed when neither git nor a real GIT_SHA can supply a SHA', () => {
    expect(() => resolveDriverGitSha({})).toThrow(/git HEAD SHA/);
    expect(() =>
      resolveDriverGitSha({
        runGit: () => {
          throw new Error('git not found');
        },
      }),
    ).toThrow(/git HEAD SHA/);
    expect(() => resolveDriverGitSha({ runGit: () => '0'.repeat(40) })).toThrow(/git HEAD SHA/);
  });

  it('rejects all-zero and malformed GIT_SHA overrides', () => {
    expect(() => resolveDriverGitSha({ envSha: '0'.repeat(40) })).toThrow(/GIT_SHA/);
    expect(() => resolveDriverGitSha({ envSha: 'xyz' })).toThrow(/GIT_SHA/);
    expect(() => resolveDriverGitSha({ envSha: 'g'.repeat(40) })).toThrow(/GIT_SHA/);
  });

  it('cmdSetup no longer stages a zeroed SHA fallback', () => {
    const src = readFileSync(new URL('./runpod-train.mjs', import.meta.url), 'utf8');
    expect(src).not.toMatch(/'0'\.repeat\(40\)/);
    expect(src).toContain('resolveDriverGitSha');
  });
});

describe('scripts/finetune/runpod-train qualitative probe (B04-M1 / R2-DELTA-8)', () => {
  it('derives llama-completion from the pod LLAMA_CPP_DIR instead of a hardcoded /tmp/llama.cpp path', () => {
    const cmd = buildQualitativeCommand();
    expect(cmd).toContain('os.environ.get("LLAMA_CPP_DIR", "/tmp/llama.cpp")');
    expect(cmd).not.toContain('/tmp/llama.cpp/build/bin/llama-completion');
    expect(cmd).toContain('build/bin/llama-completion');
    // The probe runs in a fresh SSH session; it must source the pod env file so
    // LLAMA_CPP_DIR is honored exactly like ml/03_export_gguf.sh.
    expect(cmd).toContain('. ./.env.local');
  });

  it('forwards a local LLAMA_CPP_DIR to the pod env file next to GIT_SHA', () => {
    const lines = buildPodEnvLines({ HF_TOKEN: 'hf', LLAMA_CPP_DIR: '/opt/llama build' }, { gitSha: 'a'.repeat(40) });
    expect(lines).toContain('LLAMA_CPP_DIR="/opt/llama build"');
    expect(lines).toContain(`GIT_SHA=${'a'.repeat(40)}`);
    expect(lines).toContain('HF_TOKEN=hf');
    expect(lines).toContain('HF_HUB_ENABLE_HF_TRANSFER=1');
    expect(lines.some((line) => line.startsWith('R2_'))).toBe(false);

    const absent = buildPodEnvLines({ HF_TOKEN: 'hf' }, { gitSha: 'a'.repeat(40) });
    expect(absent.some((line) => line.startsWith('LLAMA_CPP_DIR='))).toBe(false);

    expect(
      buildPodEnvLines({ R2_ENDPOINT: 'https://r2', R2_BUCKET: 'b' }, { gitSha: 'a'.repeat(40), forwardR2: true }).some(
        (line) => line.startsWith('R2_ENDPOINT='),
      ),
    ).toBe(true);
  });
});

describe('scripts/finetune/runpod-train CLI args', () => {
  it('defaults to pilot dataset and selects artifacts/datasets/{pilot,full} via --dataset', () => {
    const def = parseFinetuneArgs([]);
    expect(def.dataset).toBe('pilot');
    expect(def.dataDir).toBe('artifacts/datasets/pilot');
    expect(def.step).toBe('all');
    expect(def.cloud).toBe('SECURE');
    expect(def.forwardR2).toBe(false);

    const full = parseFinetuneArgs(['--dataset', 'full', '--export-q3-k-m', '1']);
    expect(full.dataset).toBe('full');
    expect(full.dataDir).toBe('artifacts/datasets/full');
    expect(full.exportQ3KM).toBe('1');

    const eq = parseFinetuneArgs(['--dataset=full', '--step=run', '--disable-stage2-qat']);
    expect(eq.dataset).toBe('full');
    expect(eq.step).toBe('run');
    expect(eq.disableStage2Qat).toBe(true);
  });

  it('rejects invalid datasets, conflicting flags, and unknown options', () => {
    expect(() => parseFinetuneArgs(['--dataset', 'mini'])).toThrow(/Invalid --dataset/);
    expect(() => parseFinetuneArgs(['--dataset', 'pilot', '--mode', 'full'])).toThrow(/Conflicting/);
    expect(() => parseFinetuneArgs(['--step', 'bogus'])).toThrow(/Invalid --step/);
    expect(() => parseFinetuneArgs(['--bogus'])).toThrow(/Unknown option/);
    expect(() => parseFinetuneArgs(['--cloud', 'COMMUNITY'])).toThrow(/RUNPOD_COMMUNITY_FORBIDDEN/);
    expect(() => parseFinetuneArgs(['--cloud', 'SECURE'])).not.toThrow();
  });

  it('preserves the typed CliError fields for the Community Cloud refusal (R2-DELTA-13)', () => {
    let err = null;
    try {
      parseFinetuneArgs(['--cloud', 'COMMUNITY']);
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(CliError);
    expect(err.code).toBe('RUNPOD_COMMUNITY_FORBIDDEN');
    expect(err.exitCode).toBe(1);
    expect(err.category).toBe('user');
    expect(err.step).toBe('launch');
  });

  it('refuses --forward-r2 so R2 keys never reach the pod before local SHA-256 verification', () => {
    expect(() => parseFinetuneArgs(['--forward-r2'])).toThrow(/Refusing --forward-r2/);
  });

  it('loads pinned training requirements directly from ml/requirements-training.txt without unsloth', () => {
    const reqs = loadPinnedRequirements(process.cwd());
    expect(reqs.length).toBeGreaterThanOrEqual(10);
    expect(reqs.some((r) => r.startsWith('transformers=='))).toBe(true);
    expect(reqs.some((r) => /unsloth/i.test(r))).toBe(false);
  });
});
