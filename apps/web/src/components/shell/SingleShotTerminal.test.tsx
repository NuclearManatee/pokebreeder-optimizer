// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  BreederQueryIR,
  EngineTurnResult,
  GraphScene,
  QueryExecutionTrace,
  ResultCard,
  SolveResponse,
} from '@pokebreeder/core';

import { useSession } from '../../state/sessionStore';
import { SingleShotTerminal } from './SingleShotTerminal';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));

const useSessionMock = vi.mocked(useSession);

type SessionValue = ReturnType<typeof useSession>;

function makeSession(
  turn: EngineTurnResult | null,
  status: 'idle' | 'solving' | 'error',
  abort: () => void = vi.fn()
): SessionValue {
  return { turn, status, abort } as unknown as SessionValue;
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
    origin: 'guided-terminal',
    dslText: 'target: squirtle',
    cypherQuery: 'MATCH (n) RETURN n LIMIT 1',
    activeOverrides: [],
    timingsMs: { compile: 3, db: 4, solve: 5 },
    ...overrides,
  };
}

function makeGraph(): GraphScene {
  return { nodes: [], edges: [], paths: [], activePathId: null };
}

function makeCard(): ResultCard {
  return {
    id: 'card-1',
    rank: 1,
    pathId: 'path-1',
    isTop1: true,
    title: 'Horsea -> Squirtle',
    subtitle: '1 hop · Water 1',
    badges: [],
    steps: ['Breed a male Horsea with a female Squirtle.', 'Hatch the egg to pass Dragon Dance.'],
    notes: [],
  };
}

function makeSolve(status: 'ok' | 'empty', emptyReason?: string): SolveResponse {
  return {
    intent: 'breeding_plan',
    status,
    total_solutions: status === 'ok' ? 1 : 0,
    solutions: [],
    brainPayload: {
      intent: 'breeding_plan',
      status,
      total_solutions: status === 'ok' ? 1 : 0,
      shown: status === 'ok' ? 1 : 0,
      active_constraints: [],
      top_solution: null,
      notes: [],
      empty_reason: emptyReason ?? null,
    },
    ...(emptyReason ? { emptyReason } : {}),
  };
}

function solvedTurn(): EngineTurnResult {
  return {
    kind: 'solved',
    query: makeQuery(),
    solve: makeSolve('ok'),
    graph: makeGraph(),
    cards: [makeCard()],
    trace: makeTrace(),
  };
}

function emptyTurn(): EngineTurnResult {
  return {
    kind: 'empty',
    query: makeQuery(),
    solve: makeSolve('empty', 'No Water 1 route avoids trading.'),
    graph: makeGraph(),
    trace: makeTrace({ cypherQuery: null }),
  };
}

function abstainedTurn(): EngineTurnResult {
  return {
    kind: 'abstained',
    query: makeQuery(),
    reason: 'off_topic',
    staticMessage: 'I can only help with Gen 9 breeding and evolution questions.',
    trace: makeTrace({ dslText: null, cypherQuery: null }),
  };
}

function errorTurn(): EngineTurnResult {
  return {
    kind: 'error',
    errorCode: 'R2_UNREACHABLE',
    message: 'Weight files could not be reached from this network.',
  };
}

describe('SingleShotTerminal', () => {
  it('disables ASK and exposes the B09a reason', () => {
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    render(<SingleShotTerminal />);

    const ask = screen.getByRole('button', { name: '[ ASK ]' });
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    expect(ask.getAttribute('aria-describedby')).toBe('ask-unavailable-reason');
    expect(screen.getByText('Boot CPU-B from the Hardware Bay to enable Brain')).not.toBeNull();
  });

  it('wires an auto-resizing textarea to the global / hotkey target', () => {
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    render(<SingleShotTerminal />);

    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/);
    expect(input.tagName).toBe('TEXTAREA');
    expect(input.id).toBe('terminal-prompt');
    expect(input.getAttribute('data-hotkey-target')).toBe('terminal');
    expect(input.className).toContain('max-h-36');
    expect(screen.getByLabelText('CLI output')).not.toBeNull();
  });

  it('enables STOP only while solving and calls abort', async () => {
    const user = userEvent.setup();
    const abort = vi.fn();

    useSessionMock.mockReturnValue(makeSession(null, 'idle', abort));
    const { rerender } = render(<SingleShotTerminal />);

    const idleStop = screen.getByRole('button', { name: '[ STOP ]' });
    expect((idleStop as HTMLButtonElement).disabled).toBe(true);

    useSessionMock.mockReturnValue(makeSession(null, 'solving', abort));
    rerender(<SingleShotTerminal />);

    const solvingStop = screen.getByRole('button', { name: '[ STOP ]' });
    expect((solvingStop as HTMLButtonElement).disabled).toBe(false);

    await user.click(solvingStop);
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('CLEAR resets the prompt and the terminal output', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession(solvedTurn(), 'idle'));
    render(<SingleShotTerminal />);

    expect(screen.getByText('Horsea -> Squirtle')).not.toBeNull();

    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/);
    await user.type(input, 'teach squirtle dragon dance');
    expect((input as HTMLTextAreaElement).value).toBe('teach squirtle dragon dance');

    await user.click(screen.getByRole('button', { name: '[ CLEAR ]' }));

    expect((input as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('Horsea -> Squirtle')).toBeNull();
    expect(screen.getByText(/SYSTEM STANDBY/)).not.toBeNull();
  });

  it('keeps the prompt value on Ctrl+Enter while ASK is disabled', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    render(<SingleShotTerminal />);

    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/);
    await user.type(input, 'hello');
    await user.keyboard('{Control>}{Enter}{/Control}');

    expect((input as HTMLTextAreaElement).value).toBe('hello');
  });

  it('opens CLI help in a labelled modal and closes it with Escape', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    render(<SingleShotTerminal />);

    const helpButton = screen.getByRole('button', { name: 'CLI help' });
    expect(screen.queryByText(/focuses the prompt/)).toBeNull();

    await user.click(helpButton);
    expect(screen.getByRole('dialog', { name: 'CLI Help' })).not.toBeNull();
    expect(screen.getByText(/focuses the prompt/)).not.toBeNull();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/focuses the prompt/)).toBeNull();
  });

  it('renders the solved top card title and steps', () => {
    useSessionMock.mockReturnValue(makeSession(solvedTurn(), 'idle'));
    render(<SingleShotTerminal />);

    expect(screen.getByText('Horsea -> Squirtle')).not.toBeNull();
    expect(screen.getByText('Breed a male Horsea with a female Squirtle.')).not.toBeNull();
  });

  it('renders solved prose when present', () => {
    const turn = solvedTurn();
    if (turn.kind !== 'solved') throw new Error('unexpected kind');
    turn.prose = 'Top-1 route: breed Horsea with Squirtle in Water 1.';
    useSessionMock.mockReturnValue(makeSession(turn, 'idle'));
    render(<SingleShotTerminal />);

    expect(screen.getByText('Top-1 route: breed Horsea with Squirtle in Water 1.')).not.toBeNull();
  });

  it('renders emptyReason for an empty turn', () => {
    useSessionMock.mockReturnValue(makeSession(emptyTurn(), 'idle'));
    render(<SingleShotTerminal />);

    expect(screen.getByText('No Water 1 route avoids trading.')).not.toBeNull();
  });

  it('renders the static abstain message', () => {
    useSessionMock.mockReturnValue(makeSession(abstainedTurn(), 'idle'));
    render(<SingleShotTerminal />);

    expect(
      screen.getByText('I can only help with Gen 9 breeding and evolution questions.')
    ).not.toBeNull();
  });

  it('renders error code/message in an assertive region and offers Guided Breeder', async () => {
    const user = userEvent.setup();
    const listener = vi.fn();
    window.addEventListener('eyes:open-tab', listener);
    useSessionMock.mockReturnValue(makeSession(errorTurn(), 'error'));
    render(<SingleShotTerminal />);

    expect(screen.getByRole('alert')).not.toBeNull();
    expect(screen.getByText('R2_UNREACHABLE')).not.toBeNull();
    expect(screen.getByText('Weight files could not be reached from this network.')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '[ Switch to Guided Breeder ]' }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0]?.[0] as CustomEvent).detail).toBe('guided');

    window.removeEventListener('eyes:open-tab', listener);
  });

  it('renders a boot hint while idle', () => {
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    render(<SingleShotTerminal />);

    expect(screen.getByText(/SYSTEM STANDBY/)).not.toBeNull();
  });
});
