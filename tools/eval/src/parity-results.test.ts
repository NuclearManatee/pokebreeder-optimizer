/**
 * B05 D2/D3 · Parity artifact loader (Metric #13) fail-closed behavior.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadParityArtifact,
  PARITY_ARTIFACT_RELATIVE_PATH,
  parseParityArtifact,
  unexecutedParity,
} from './parity-results.ts';

describe('B05 D2 · parity-results', () => {
  it('returns not-executed when the artifact is absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'parity-absent-'));
    expect(loadParityArtifact(root)).toEqual(unexecutedParity());
    expect(loadParityArtifact(root).executed).toBe(false);
  });

  it('accepts a clean 20-case run', () => {
    const result = parseParityArtifact({
      cases_tested: 20,
      ir_parity_rate: 1,
      hangs: 0,
      think_leaks: 0,
      solver_parity_failures: 0,
    });
    expect(result).toEqual({
      executed: true,
      passed: true,
      cases_tested: 20,
      ir_parity_rate: 1,
      hangs: 0,
    });
  });

  it('recomputes passed and never trusts a self-declared boolean', () => {
    const clean = { cases_tested: 20, ir_parity_rate: 1, hangs: 0, think_leaks: 0, solver_parity_failures: 0, passed: true };
    expect(parseParityArtifact({ ...clean, cases_tested: 19 }).passed).toBe(false);
    expect(parseParityArtifact({ ...clean, ir_parity_rate: 0.95 }).passed).toBe(false);
    expect(parseParityArtifact({ ...clean, hangs: 1 }).passed).toBe(false);
    expect(parseParityArtifact({ ...clean, think_leaks: 1 }).passed).toBe(false);
    expect(parseParityArtifact({ ...clean, solver_parity_failures: 1 }).passed).toBe(false);
  });

  it('rejects malformed artifacts', () => {
    expect(() => parseParityArtifact(null)).toThrow(/JSON object/);
    expect(() => parseParityArtifact({ cases_tested: '20' })).toThrow(/requires numeric/);
    expect(() =>
      parseParityArtifact({ cases_tested: 20, ir_parity_rate: 1, hangs: 0 })
    ).toThrow(/requires numeric/);
    expect(() =>
      parseParityArtifact({ cases_tested: 20, ir_parity_rate: 1, hangs: -1, think_leaks: 0, solver_parity_failures: 0 })
    ).toThrow(/non-negative/);
  });

  it('loads a written artifact from the repository-relative path', () => {
    const root = mkdtempSync(join(tmpdir(), 'parity-present-'));
    const artifactDir = join(root, 'artifacts', 'eval');
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(
      join(root, PARITY_ARTIFACT_RELATIVE_PATH),
      JSON.stringify({
        cases_tested: 20,
        ir_parity_rate: 1,
        hangs: 0,
        think_leaks: 0,
        solver_parity_failures: 0,
      }),
      'utf8'
    );
    expect(loadParityArtifact(root).passed).toBe(true);
  });
});
