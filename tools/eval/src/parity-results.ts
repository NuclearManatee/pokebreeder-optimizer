/**
 * B05 D2/D3 · Browser `wllama` parity artifact loader (Metric #13).
 *
 * `tools/eval/wllama-parity.spec.ts` writes `artifacts/eval/wllama-parity.json`
 * after executing the 20-case Playwright gate. This module is the single
 * fail-closed reader used by the eval CLI: a missing artifact keeps
 * `executed: false` (=> NO_GO), and `passed` is recomputed from the raw counts
 * instead of trusting a self-declared boolean in the file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserWllamaParityResult } from './report-builder.ts';

export const PARITY_ARTIFACT_RELATIVE_PATH = 'artifacts/eval/wllama-parity.json';

/** Minimum critical-subset size required by domain-eval-and-cli §3.1/§3.2 #13. */
export const PARITY_CASES_REQUIRED = 20;

export interface ParityArtifactFile {
  cases_tested: number;
  ir_parity_rate: number;
  hangs: number;
  /** QG3 blocking criterion: zero ` thinking` leakage. */
  think_leaks: number;
  /** QG3 blocking criterion: zero solver-result mismatches. */
  solver_parity_failures: number;
  /** Optional diagnostics only; never trusted for the gate. */
  passed?: boolean;
  notes?: string;
}

export function unexecutedParity(): BrowserWllamaParityResult {
  return {
    executed: false,
    passed: false,
    cases_tested: 0,
    ir_parity_rate: 0,
    hangs: 0,
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Parses and cross-checks one parity artifact object (fail-closed). */
export function parseParityArtifact(raw: unknown): BrowserWllamaParityResult {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('wllama parity artifact must be a JSON object');
  }
  const file = raw as Partial<ParityArtifactFile>;
  if (
    !isFiniteNumber(file.cases_tested) ||
    !isFiniteNumber(file.ir_parity_rate) ||
    !isFiniteNumber(file.hangs) ||
    !isFiniteNumber(file.think_leaks) ||
    !isFiniteNumber(file.solver_parity_failures)
  ) {
    throw new Error(
      'wllama parity artifact requires numeric cases_tested, ir_parity_rate, hangs, think_leaks and solver_parity_failures'
    );
  }
  const cases = Math.trunc(file.cases_tested);
  const hangs = Math.trunc(file.hangs);
  const thinkLeaks = Math.trunc(file.think_leaks);
  const solverFailures = Math.trunc(file.solver_parity_failures);
  const irParityRate = Math.min(1, Math.max(0, file.ir_parity_rate));
  if (cases < 0 || hangs < 0 || thinkLeaks < 0 || solverFailures < 0) {
    throw new Error('wllama parity artifact counts must be non-negative');
  }
  return {
    executed: true,
    passed:
      hangs === 0 &&
      thinkLeaks === 0 &&
      solverFailures === 0 &&
      cases >= PARITY_CASES_REQUIRED &&
      irParityRate === 1,
    cases_tested: cases,
    ir_parity_rate: irParityRate,
    hangs,
  };
}

/**
 * Loads `artifacts/eval/wllama-parity.json` from the repository root.
 * Absent artifact => not executed (the gate then fails closed to NO_GO).
 */
export function loadParityArtifact(repoRoot: string): BrowserWllamaParityResult {
  const path = join(repoRoot, PARITY_ARTIFACT_RELATIVE_PATH);
  if (!existsSync(path)) return unexecutedParity();
  return parseParityArtifact(JSON.parse(readFileSync(path, 'utf8')) as unknown);
}
