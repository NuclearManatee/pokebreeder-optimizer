import {
  DEFAULT_SETTINGS,
  parseDsl,
  solveBreederQuery,
  type BrainTop1Payload,
  type GraphRunner,
} from '@pokebreeder/core';
import type { ScenarioSeed } from '../types.ts';
import { compareCodeUnit } from '../code-unit-compare.ts';

export interface Stage2Result {
  ok: boolean;
  errors: string[];
}

/**
 * Stage 2 (Deterministic TS + `data/pokedex.rl`, $0) verification for Task A.
 */
export async function validateTaskAStage2(
  seed: ScenarioSeed,
  runner: GraphRunner
): Promise<Stage2Result> {
  const errors: string[] = [];
  let ir;
  try {
    ir = parseDsl(seed.goldDsl, seed.sessionSettings ?? DEFAULT_SETTINGS);
  } catch (err) {
    errors.push(`parseDsl failed in Stage 2: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, errors };
  }

  if (ir.intent === 'abstain') {
    if (seed.category !== 'out_of_scope_abstain') {
      errors.push(`Unexpected abstain intent in category "${seed.category}".`);
    }
    if (!ir.abstainReason) {
      errors.push('Abstain IR missing abstainReason.');
    }
    return { ok: errors.length === 0, errors };
  }

  const solve = await solveBreederQuery(ir, runner);
  if (solve.total_solutions !== solve.solutions.length) {
    errors.push(
      `SolveResponse invariant violated: total_solutions (${solve.total_solutions}) !== solutions.length (${solve.solutions.length}).`
    );
  }

  if (seed.category === 'impossible_empty') {
    if (solve.status !== 'empty') {
      errors.push(`Category 4 scenario expected status="empty", got "${solve.status}".`);
    }
    if (solve.brainPayload.shown !== 0) {
      errors.push(`Expected brainPayload.shown=0 on empty, got ${solve.brainPayload.shown}.`);
    }
  } else {
    if (solve.status !== 'ok') {
      errors.push(`Positive category "${seed.category}" expected status="ok", got "${solve.status}" (${solve.emptyReason ?? ''}).`);
    }
    if (solve.brainPayload.shown !== 1) {
      errors.push(`Expected brainPayload.shown=1 on ok, got ${solve.brainPayload.shown}.`);
    }
  }

  if (seed.category === 'multi_hop_hard' && solve.status === 'ok') {
    const top = solve.solutions[0];
    const hasMultiHop = top?.kind === 'breeding_plan' && top.hopCount >= 2;
    const isLightBall =
      top?.kind === 'breeding_plan' &&
      (top.donorLearnMethod === 'light-ball' || top.donorSpecialItem === 'light-ball');
    if (top?.kind === 'breeding_plan' && top.hopCount === 0 && !isLightBall) {
      errors.push('Category 6 scenario resolved to 0-hop non-Light-Ball route (prohibited).');
    }
    if (!hasMultiHop && !seed.hardTopologyTag) {
      errors.push('Category 6 scenario lacks multi-hop (>=2) or Baby/regional/Light-Ball/dimorphic tag.');
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Stable (key-order independent) structural stringify used to compare
 * `BrainTop1Payload` objects field by field (B03-M5).
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      compareCodeUnit(a, b)
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Names of every field where the bound payload diverges from the live solver output. */
function diffPayloadFields(
  bound: BrainTop1Payload,
  live: BrainTop1Payload
): string[] {
  const keys = new Set<string>([...Object.keys(bound), ...Object.keys(live)]);
  const mismatched: string[] = [];
  for (const key of keys) {
    const b = (bound as unknown as Record<string, unknown>)[key];
    const l = (live as unknown as Record<string, unknown>)[key];
    if (stableStringify(b) !== stableStringify(l)) mismatched.push(key);
  }
  return mismatched.sort(compareCodeUnit);
}

/**
 * Stage 2 (Deterministic TS + `data/pokedex.rl`, $0) verification for Task B.
 */
export async function validateTaskBStage2(
  seed: ScenarioSeed,
  boundPayload: BrainTop1Payload,
  runner: GraphRunner
): Promise<Stage2Result> {
  const errors: string[] = [];
  if (seed.intent === 'abstain') {
    errors.push('Abstain scenarios must never appear in Task B.');
    return { ok: false, errors };
  }

  const solve = await solveBreederQuery(seed.goldIr, runner);
  const live = solve.brainPayload;
  if (boundPayload.status !== live.status) {
    errors.push(`Task B payload status "${boundPayload.status}" !== solver status "${live.status}".`);
  }
  if (boundPayload.total_solutions !== live.total_solutions) {
    errors.push(
      `Task B payload total_solutions (${boundPayload.total_solutions}) !== solver (${live.total_solutions}).`
    );
  }
  const expectedShown = live.status === 'ok' ? 1 : 0;
  if (boundPayload.shown !== expectedShown) {
    errors.push(`Task B payload shown (${boundPayload.shown}) !== expected (${expectedShown}).`);
  }

  // B03-M5: compare every contract-relevant field (intent, active_constraints,
  // notes, top_solution headline/summaryTag/steps, empty_reason, ...), not just
  // five cherry-picked ones, so any payload drift fails the gate.
  const mismatched = diffPayloadFields(boundPayload, live);
  if (mismatched.length > 0) {
    errors.push(
      `Task B payload diverged from live solver output in field(s): ${mismatched.join(', ')}.`
    );
  }

  return { ok: errors.length === 0, errors };
}
