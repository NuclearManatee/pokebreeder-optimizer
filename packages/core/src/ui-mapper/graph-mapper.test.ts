import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type BreederQueryIR } from '../contracts/query-ir.js';
import type { QueryExecutionTrace } from '../contracts/engine-port.js';
import type { SolveResponse } from '../contracts/solver-types.js';
import { mapSolveToTurnResult } from './graph-mapper.js';

const trace: QueryExecutionTrace = {
  origin: 'guided-terminal',
  dslText: null,
  cypherQuery: null,
  activeOverrides: [],
  timingsMs: { compile: 0, db: 0, solve: 0 },
};

function emptySolve(): SolveResponse {
  return {
    intent: 'breeding_plan',
    status: 'empty',
    total_solutions: 0,
    solutions: [],
    emptyReason: 'No matching Scarlet & Violet nature satisfies the requested stat modifiers.',
    brainPayload: {
      intent: 'breeding_plan',
      status: 'empty',
      total_solutions: 0,
      shown: 0,
      active_constraints: ['none'],
      top_solution: null,
      notes: [],
      empty_reason: 'No matching nature.',
    },
  };
}

describe('packages/core/src/ui-mapper · empty GraphScene fidelity (B02-L02)', () => {
  it('renders a target node for nature-stat lookups without a named nature', () => {
    const ir: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { natureUp: 'speed', natureDown: 'attack' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };

    const turn = mapSolveToTurnResult(ir, emptySolve(), trace);
    expect(turn.kind).toBe('empty');

    const natureNodes = turn.graph.nodes.filter((n) => n.kind === 'nature');
    expect(natureNodes.length).toBeGreaterThanOrEqual(1);
    expect(natureNodes.every((n) => n.role === 'target')).toBe(true);
    expect(natureNodes.some((n) => n.label.toLowerCase().includes('speed'))).toBe(true);
  });

  it('renders a target node for a nature_down-only lookup', () => {
    const ir: BreederQueryIR = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { natureDown: 'sp_atk' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };

    const turn = mapSolveToTurnResult(ir, emptySolve(), trace);
    expect(turn.graph.nodes.some((n) => n.kind === 'nature')).toBe(true);
  });
});
