import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const exportScript = join(root, 'ml', '03_export_gguf.sh');
const readme = join(root, 'ml', 'README.md');

const R2_KEYS = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_STAGING_PREFIX'];

// On Windows, `bash` on PATH may be the WSL shim (C:\Windows\System32\bash.exe), which fails
// when no WSL distro is installed. Prefer an explicit PB_BASH or Git Bash.
function resolveBash() {
  if (process.env.PB_BASH) return process.env.PB_BASH;
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    ];
    const found = candidates.find((candidate) => existsSync(candidate));
    if (found) return found;
  }
  return 'bash';
}

const BASH = resolveBash();

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of R2_KEYS) delete env[key];
  return { ...env, ...extra };
}

const r2Env = {
  R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
  R2_BUCKET: 'bucket',
  R2_ACCESS_KEY_ID: 'access-key',
  R2_SECRET_ACCESS_KEY: 'secret-key-value',
};

function runExport(args, env, prepare) {
  const cwd = mkdtempSync(join(tmpdir(), 'pb-export-guard-'));
  prepare?.(cwd);
  return spawnSync(BASH, [exportScript, '--dataset', 'full', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
}

describe('ml/03_export_gguf.sh R2 upload guard', () => {
  it('refuses an in-pod R2 upload unless --allow-pod-upload is set', () => {
    const res = runExport([], cleanEnv(r2Env));
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('Refusing in-pod R2 upload');
  });

  it('does not let the ALLOW_POD_UPLOAD environment variable bypass the flag', () => {
    const res = runExport([], cleanEnv({ ...r2Env, ALLOW_POD_UPLOAD: '1' }));
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('Refusing in-pod R2 upload');
  });

  it('does not let .env.local grant the upload flag', () => {
    const res = runExport([], cleanEnv(r2Env), (cwd) => {
      writeFileSync(join(cwd, '.env.local'), 'POD_UPLOAD_ALLOWED=1\n');
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('Refusing in-pod R2 upload');
  });

  it('fails closed if .env.local tries to set the CLI-only flag itself', () => {
    const res = runExport([], cleanEnv(r2Env), (cwd) => {
      writeFileSync(join(cwd, '.env.local'), 'POD_UPLOAD_CLI=1\n');
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).not.toContain('WARNING: --allow-pod-upload');
  });

  it('lets the export continue past the guard with --allow-pod-upload', () => {
    const res = runExport(['--allow-pod-upload'], cleanEnv(r2Env));
    expect(res.status).toBe(1);
    expect(res.stderr).not.toContain('Refusing in-pod R2 upload');
    expect(res.stderr).toContain('train-metadata.json');
  });

  it('does not trigger the guard when no R2 credentials are present', () => {
    const res = runExport([], cleanEnv());
    expect(res.status).toBe(1);
    expect(res.stderr).not.toContain('Refusing in-pod R2 upload');
  });

  it('documents --allow-pod-upload as a debug-only override', () => {
    const text = readFileSync(readme, 'utf8');
    expect(text).toContain('--allow-pod-upload');
  });
});
