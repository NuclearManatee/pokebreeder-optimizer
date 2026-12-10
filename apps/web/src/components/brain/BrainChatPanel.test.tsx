// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { EngineTurnResult, QueryExecutionTrace } from '@pokebreeder/core';

import { useSession } from '../../state/sessionStore';
import { BrainChatPanel } from './BrainChatPanel';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));

const useSessionMock = vi.mocked(useSession);

function trace(overrides: Partial<QueryExecutionTrace> = {}): QueryExecutionTrace {
  return {
    origin: 'brain',
    dslText: 'intent: abstain\nreason: off_topic',
    cypherQuery: null,
    activeOverrides: [],
    timingsMs: { llmTaskA: 120, compile: 0, db: 0, solve: 0 },
    ...overrides,
  };
}

function sessionWith(turn: EngineTurnResult | null): ReturnType<typeof useSession> {
  return { turn, status: 'idle' } as unknown as ReturnType<typeof useSession>;
}

describe('B09a · BrainChatPanel', () => {
  it('renders an instant static abstain card with no streaming state', () => {
    useSessionMock.mockReturnValue(
      sessionWith({
        kind: 'abstained',
        query: { schemaVersion: 'ir-v1', intent: 'abstain', entities: {}, constraints: { allowMirrorHerb: false, allowDitto: true, forbidTrade: false, forbidEvoItems: false, maxHops: 3, excludedFamilies: [] }, overrides: {} },
        reason: 'off_topic',
        staticMessage: 'Out of scope for Gen 9 breeding.',
        trace: trace(),
      })
    );

    const { getByTestId, queryByTestId } = render(<BrainChatPanel />);

    expect(getByTestId('brain-abstain-card').textContent).toContain('Out of scope for Gen 9 breeding.');
    expect(queryByTestId('brain-streaming')).toBeNull();
  });

  it('renders the Brain trace drawer with turn overrides on a solved turn', () => {
    useSessionMock.mockReturnValue(
      sessionWith({
        kind: 'solved',
        query: { schemaVersion: 'ir-v1', intent: 'breeding_plan', entities: {}, constraints: { allowMirrorHerb: true, allowDitto: true, forbidTrade: false, forbidEvoItems: false, maxHops: 3, excludedFamilies: [] }, overrides: { allowMirrorHerb: true } },
        solve: {
          intent: 'breeding_plan',
          status: 'ok',
          total_solutions: 1,
          solutions: [],
          brainPayload: { intent: 'breeding_plan', status: 'ok', total_solutions: 1, shown: 1, active_constraints: [], top_solution: null, notes: [], empty_reason: null },
        },
        graph: { nodes: [], edges: [], paths: [], activePathId: null },
        cards: [],
        trace: trace({ dslText: 'intent: breeding_plan\ntarget: Squirtle', cypherQuery: 'MATCH (n) RETURN n', activeOverrides: ['allowMirrorHerb'] }),
        prose: 'Top route.',
      })
    );

    const { getByTestId, getAllByTestId } = render(<BrainChatPanel />);

    expect(getByTestId('execution-trace-drawer')).toBeTruthy();
    expect(getByTestId('trace-cypher').textContent).toBe('MATCH (n) RETURN n');
    expect(getAllByTestId('turn-override')[0]?.textContent).toContain('allowMirrorHerb');
  });

  it('ignores non-Brain turns', () => {
    useSessionMock.mockReturnValue(
      sessionWith({
        kind: 'abstained',
        query: { schemaVersion: 'ir-v1', intent: 'abstain', entities: {}, constraints: { allowMirrorHerb: false, allowDitto: true, forbidTrade: false, forbidEvoItems: false, maxHops: 3, excludedFamilies: [] }, overrides: {} },
        reason: 'off_topic',
        staticMessage: 'Guided terminal refusal.',
        trace: trace({ origin: 'guided-terminal' }),
      })
    );

    const { queryByTestId } = render(<BrainChatPanel />);
    expect(queryByTestId('brain-abstain-card')).toBeNull();
    expect(queryByTestId('execution-trace-drawer')).toBeNull();
  });
});
