import type { RankedSolution } from '../contracts/solver-types.js';
import { compareSortKeys } from './ranking.js';

/**
 * Deterministically ranks all candidate solutions and deduplicates by `dedupKey`
 * (keeping strictly the highest-ranked route per evolutionary family / canonical path).
 * Order-invariant with respect to raw input row ordering.
 */
export function rankAndDeduplicate<T extends RankedSolution>(candidates: readonly T[]): T[] {
  const sorted = [...candidates].sort((a, b) => compareSortKeys(a.sortKey, b.sortKey));
  const seen = new Set<string>();
  const out: T[] = [];
  for (const candidate of sorted) {
    if (seen.has(candidate.dedupKey)) continue;
    seen.add(candidate.dedupKey);
    out.push(candidate);
  }
  return out;
}
