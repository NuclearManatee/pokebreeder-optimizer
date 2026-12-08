import {
  DEFAULT_SETTINGS,
  parseDsl,
  solveBreederQuery,
  type BrainTop1Payload,
  type GraphRunner,
} from '@pokebreeder/core';
import type { ScenarioSeed } from '../types.ts';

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
  if (boundPayload.status !== solve.status) {
    errors.push(`Task B payload status "${boundPayload.status}" !== solver status "${solve.status}".`);
  }
  if (boundPayload.total_solutions !== solve.total_solutions) {
    errors.push(
      `Task B payload total_solutions (${boundPayload.total_solutions}) !== solver (${solve.total_solutions}).`
    );
  }
  const expectedShown = solve.status === 'ok' ? 1 : 0;
  if (boundPayload.shown !== expectedShown) {
    errors.push(`Task B payload shown (${boundPayload.shown}) !== expected (${expectedShown}).`);
  }
  if (
    boundPayload.top_solution?.headline !== solve.brainPayload.top_solution?.headline ||
    boundPayload.empty_reason !== solve.brainPayload.empty_reason
  ) {
    errors.push('Task B payload top_solution/empty_reason diverged from live solver output.');
  }

  return { ok: errors.length === 0, errors };
}
