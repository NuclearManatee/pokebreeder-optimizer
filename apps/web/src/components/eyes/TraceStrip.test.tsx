// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type {
  BreederQueryIR,
  EngineTurnResult,
  QueryExecutionTrace,
  SolveResponse,
} from '@pokebreeder/core';

import { useSession } from '../../state/sessionStore';
import { TraceStrip } from './TraceStrip';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));

const useSessionMock = vi.mocked(useSession);

type SessionValue = ReturnType<typeof useSession>;

function makeSession(turn: EngineTurnResult | null): SessionValue {
  return { turn } as unknown as SessionValue;
}

function makeQuery(): BreederQueryIR {
  return {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    entities: { targetPokemon: 'squirtle' },
    constraints: {
      allowMirrorHerb: false,
      allowDitto: true,
      forbidTrade: false,
      forbidEvoItems: false,
      maxHops: 3,
      excludedFamilies: [],
    },
    overrides: {},
  };
}

function makeTrace(overrides: Partial<QueryExecutionTrace> = {}): QueryExecutionTrace {
  return {
    origin: 'brain',
    dslText: 'target: squirtle move: dragon-dance',
    cypherQuery: 'MATCH (d:Pokemon) RETURN d LIMIT 25',
    activeOverrides: [],
    timingsMs: { llmTaskA: 310, compile: 3, db: 12, solve: 5, llmTaskB: 620 },
    ...overrides,
  };
}

function makeSolve(emptyReason?: string): SolveResponse {
  return {
    intent: 'breeding_plan',
    status: emptyReason ? 'empty' : 'ok',
    total_solutions: emptyReason ? 0 : 1,
    solutions: [],
    brainPayload: {
      intent: 'breeding_plan',
      status: emptyReason ? 'empty' : 'ok',
      total_solutions: emptyReason ? 0 : 1,
      shown: emptyReason ? 0 : 1,
      active_constraints: [],
      top_solution: null,
      notes: [],
      empty_reason: emptyReason ?? null,
    },
    ...(emptyReason ? { emptyReason } : {}),
  };
}

function solvedTurn(trace: QueryExecutionTrace): EngineTurnResult {
  return {
    kind: 'solved',
    query: makeQuery(),
    solve: makeSolve(),
    graph: { nodes: [], edges: [], paths: [], activePathId: null },
    cards: [],
    trace,
  };
}

describe('TraceStrip', () => {
  it('renders nothing without a turn', () => {
    useSessionMock.mockReturnValue(makeSession(null));
    const { container } = render(<TraceStrip />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing when an error turn has no trace', () => {
    useSessionMock.mockReturnValue(
      makeSession({ kind: 'error', errorCode: 'WASM_TRAP', message: 'trap' })
    );
    const { container } = render(<TraceStrip />);
    expect(container.firstChild).toBeNull();
  });

  it('renders DSL and Cypher literally, without injecting HTML', () => {
    const trace = makeTrace({
      dslText: 'target: squirtle <script>alert(1)</script>',
      cypherQuery: 'MATCH (n) RETURN n',
    });
    useSessionMock.mockReturnValue(makeSession(solvedTurn(trace)));
    const { container } = render(<TraceStrip />);

    const dsl = screen.getByTestId('trace-dsl');
    expect(dsl.textContent).toBe('target: squirtle <script>alert(1)</script>');
    expect(container.querySelector('script')).toBeNull();

    expect(screen.getByTestId('trace-cypher').textContent).toBe('MATCH (n) RETURN n');
  });

  it('renders activeOverrides as TURN OVERRIDE pills', () => {
    const trace = makeTrace({ activeOverrides: ['allowMirrorHerb', 'forbidTrade'] });
    useSessionMock.mockReturnValue(makeSession(solvedTurn(trace)));
    render(<TraceStrip />);

    expect(screen.getByText(/allowMirrorHerb/)).not.toBeNull();
    expect(screen.getByText(/forbidTrade/)).not.toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders the maxHops adjustment note when present', () => {
    const trace = makeTrace({
      maxHopsAdjustment: { requested: 3, effective: 2, direction: 'capped-by-settings' },
    });
    useSessionMock.mockReturnValue(makeSession(solvedTurn(trace)));
    render(<TraceStrip />);

    expect(screen.getByText(/MAXHOPS ADJUSTED/)).not.toBeNull();
    expect(screen.getByText(/capped-by-settings/)).not.toBeNull();
  });

  it('renders timing rows', () => {
    useSessionMock.mockReturnValue(makeSession(solvedTurn(makeTrace())));
    render(<TraceStrip />);

    expect(screen.getByText('Compile')).not.toBeNull();
    expect(screen.getByText('RelateDB')).not.toBeNull();
    expect(screen.getByText('12 ms')).not.toBeNull();
  });

  it('renders an abstained trace with null Cypher as (none)', () => {
    useSessionMock.mockReturnValue(
      makeSession({
        kind: 'abstained',
        query: makeQuery(),
        reason: 'off_topic',
        staticMessage: 'no',
        trace: makeTrace({ dslText: null, cypherQuery: null }),
      })
    );
    render(<TraceStrip />);

    expect(screen.getByTestId('trace-dsl').textContent).toBe('(none)');
    expect(screen.getByTestId('trace-cypher').textContent).toBe('(none)');
  });
});
