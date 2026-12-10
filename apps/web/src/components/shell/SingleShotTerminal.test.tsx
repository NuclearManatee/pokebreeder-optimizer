// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

import { probeMockBootCapabilities } from '../../infra/boot-capabilities';
import { useBrainStore, type BrainState } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import {
  ACTIVATE_BRAIN_NOTICE,
  LOAD_MEMORY_NOTICE,
  SAFE_GUARD_NOTICE,
  SingleShotTerminal,
} from './SingleShotTerminal';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));
vi.mock('../../state/brainStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../state/brainStore')>()),
  useBrainStore: vi.fn(),
}));

const useSessionMock = vi.mocked(useSession);
const useBrainStoreMock = vi.mocked(useBrainStore);

function makeBrainState(status: BrainState['status']): BrainState {
  return {
    tier: 'plus',
    status,
    profile: null,
    progress: null,
    previousCrash: false,
    error: null,
    notice: null,
    streamingText: '',
    inferring: false,
  };
}

type SessionValue = ReturnType<typeof useSession>;

function makeSession(
  turn: EngineTurnResult | null,
  status: 'idle' | 'solving' | 'error',
  abort: () => void = vi.fn(),
  extra: Partial<Record<string, unknown>> = {}
): SessionValue {
  return {
    turn,
    status,
    abort,
    lastPrompt: null,
    turnPhase: 'idle',
    memAReady: true,
    lastError: null,
    capabilities: probeMockBootCapabilities(),
    ...extra,
  } as unknown as SessionValue;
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
  beforeEach(() => {
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
  });

  it('disables ASK and the chat input until the Brain is online', () => {
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    render(<SingleShotTerminal />);

    const ask = screen.getByRole('button', { name: '[ ASK ]' });
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/) as HTMLTextAreaElement;
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe(ACTIVATE_BRAIN_NOTICE);
  });

  it('keeps ASK disabled and asks to load MEMORY first while MEMORY is ejected', () => {
    useSessionMock.mockReturnValue(makeSession(null, 'idle', vi.fn(), { memAReady: false }));
    render(<SingleShotTerminal />);

    expect((screen.getByRole('button', { name: '[ ASK ]' }) as HTMLButtonElement).disabled).toBe(true);
    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/) as HTMLTextAreaElement;
    expect(input.placeholder).toBe(LOAD_MEMORY_NOTICE);
    expect(input.disabled).toBe(true);
    // The notice is the input placeholder, never terminal output.
    expect(screen.queryByTestId('cli-brain-notice')).toBeNull();
  });

  it('shows the activation invitation as the input placeholder once MEMORY is ready and BRAIN is ejected', () => {
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    render(<SingleShotTerminal />);

    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/) as HTMLTextAreaElement;
    expect(input.placeholder).toBe('Activate Brain to chat in MODULES.');
    expect(screen.queryByTestId('cli-brain-notice')).toBeNull();
  });

  it('replaces the invitation with the distinct SAFE_GUARD warning and never suggests activation', () => {
    useSessionMock.mockReturnValue(
      makeSession(null, 'idle', vi.fn(), { capabilities: probeMockBootCapabilities({ safeGuard: true }) })
    );
    render(<SingleShotTerminal />);

    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/) as HTMLTextAreaElement;
    expect(input.placeholder).toBe(SAFE_GUARD_NOTICE);
    expect(screen.queryByText(/Activate Brain to chat/)).toBeNull();
  });

  it('enables ASK when the Brain is online, and greys it again while a search runs', () => {
    useBrainStoreMock.mockReturnValue(makeBrainState('online'));
    useSessionMock.mockReturnValue(makeSession(null, 'idle'));
    const { rerender } = render(<SingleShotTerminal />);
    expect((screen.getByRole('button', { name: '[ ASK ]' }) as HTMLButtonElement).disabled).toBe(false);

    useSessionMock.mockReturnValue(makeSession(null, 'solving'));
    rerender(<SingleShotTerminal />);
    expect((screen.getByRole('button', { name: '[ ASK ]' }) as HTMLButtonElement).disabled).toBe(true);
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

  it('CLEAR resets the prompt, the terminal output and the GUI turn', async () => {
    const user = userEvent.setup();
    const onPromptChange = vi.fn();
    const clearTurn = vi.fn();
    useSessionMock.mockReturnValue(makeSession(solvedTurn(), 'idle', vi.fn(), { clearTurn }));
    render(<SingleShotTerminal prompt="teach squirtle dragon dance" onPromptChange={onPromptChange} />);

    expect(screen.getByText('Horsea -> Squirtle')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '[ CLEAR ]' }));

    expect(onPromptChange).toHaveBeenCalledWith('');
    expect(clearTurn).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Horsea -> Squirtle')).toBeNull();
    expect(screen.getByText(/SYSTEM STANDBY/)).not.toBeNull();
  });

  it('does not ask on Ctrl+Enter while the Brain is offline', async () => {
    const user = userEvent.setup();
    const ask = vi.fn();
    useSessionMock.mockReturnValue(makeSession(null, 'idle', vi.fn(), { ask }));
    render(<SingleShotTerminal />);

    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(ask).not.toHaveBeenCalled();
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

  it('renders error code/message inside the CLI output and offers Guided Breeder', async () => {
    const user = userEvent.setup();
    const listener = vi.fn();
    window.addEventListener('eyes:open-tab', listener);
    useSessionMock.mockReturnValue(makeSession(errorTurn(), 'error'));
    render(<SingleShotTerminal />);

    expect(screen.getByLabelText('CLI output').contains(screen.getByText('R2_UNREACHABLE'))).toBe(true);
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

  it('echoes the submitted prompt and shows the per-phase copy while solving', () => {
    useSessionMock.mockReturnValue(
      makeSession(null, 'solving', vi.fn(), { lastPrompt: 'How do I breed Belly Drum onto Charmander?', turnPhase: 'task-a' })
    );
    render(<SingleShotTerminal />);

    const echo = screen.getByTestId('cli-echo');
    expect(echo.textContent).toContain('YOU »');
    expect(echo.textContent).toContain('How do I breed Belly Drum onto Charmander?');
    const phase = screen.getByTestId('cli-phase');
    expect(phase.textContent).toBe('Interpreting query…');
    // The CRT output is the single polite live region; phase copy is not nested.
    expect(phase.getAttribute('aria-live')).toBeNull();
    expect(screen.getByLabelText('CLI output').contains(phase)).toBe(true);
  });

  it('walks the solve and Task B phases without announcing every token', () => {
    useSessionMock.mockReturnValue(
      makeSession(null, 'solving', vi.fn(), { lastPrompt: 'q', turnPhase: 'solving' })
    );
    const { unmount } = render(<SingleShotTerminal />);
    expect(screen.getByTestId('cli-phase').textContent).toBe('Finding breeding routes…');
    unmount();

    useSessionMock.mockReturnValue(
      makeSession(null, 'solving', vi.fn(), { lastPrompt: 'q', turnPhase: 'task-b' })
    );
    render(<SingleShotTerminal />);
    expect(screen.getByTestId('cli-phase').textContent).toBe('Preparing explanation…');
  });

  it('shows no phase copy for structured solves or after completion, but keeps the echo', () => {
    useSessionMock.mockReturnValue(makeSession(solvedTurn(), 'idle', vi.fn(), { lastPrompt: 'Run example query' }));
    render(<SingleShotTerminal />);

    expect(screen.getByTestId('cli-echo').textContent).toContain('Run example query');
    expect(screen.queryByTestId('cli-phase')).toBeNull();
  });

  function countIn(container: HTMLElement, text: string): number {
    return container.textContent!.split(text).length - 1;
  }

  it('shows a settled Brain prose exactly once when the persisted stream buffer matches it', () => {
    const prose = 'Top-1 route: breed Horsea with Squirtle in Water 1.';
    const turn = solvedTurn();
    if (turn.kind !== 'solved') throw new Error('unexpected kind');
    turn.prose = prose;
    turn.trace = makeTrace({ origin: 'brain' });
    useBrainStoreMock.mockReturnValue({ ...makeBrainState('online'), streamingText: prose, inferring: false });
    useSessionMock.mockReturnValue(makeSession(turn, 'idle', vi.fn(), { lastPrompt: 'q' }));
    render(<SingleShotTerminal />);

    expect(countIn(screen.getByLabelText('CLI output'), prose)).toBe(1);
    expect(screen.queryByTestId('brain-streaming')).toBeNull();
  });

  it('shows the partial stream once while Task B is active and no final prose exists yet', () => {
    const turn: EngineTurnResult = { ...solvedTurn(), trace: makeTrace({ origin: 'brain' }) };
    useBrainStoreMock.mockReturnValue({ ...makeBrainState('online'), streamingText: 'Top-1 route: breed', inferring: true });
    useSessionMock.mockReturnValue(makeSession(turn, 'solving', vi.fn(), { lastPrompt: 'q', turnPhase: 'task-b' }));
    render(<SingleShotTerminal />);

    expect(countIn(screen.getByLabelText('CLI output'), 'Top-1 route: breed')).toBe(1);
    expect(screen.getByTestId('brain-streaming').getAttribute('data-streaming')).toBe('true');
  });

  it('drops the stale partial text after a Brain error instead of re-rendering it', () => {
    useBrainStoreMock.mockReturnValue({ ...makeBrainState('online'), streamingText: 'half a sent answer', inferring: false });
    useSessionMock.mockReturnValue(makeSession(errorTurn(), 'error', vi.fn(), { lastPrompt: 'q' }));
    render(<SingleShotTerminal />);

    expect(screen.queryByTestId('brain-streaming')).toBeNull();
    expect(countIn(screen.getByLabelText('CLI output'), 'half a sent answer')).toBe(0);
  });

  it('keeps an abstained turn to its static refusal while a stale stream buffer lingers', () => {
    useBrainStoreMock.mockReturnValue({ ...makeBrainState('online'), streamingText: 'stale text', inferring: true });
    const brainAbstain: EngineTurnResult = { ...abstainedTurn(), trace: makeTrace({ origin: 'brain', dslText: null, cypherQuery: null }) };
    useSessionMock.mockReturnValue(makeSession(brainAbstain, 'idle', vi.fn(), { lastPrompt: 'q' }));
    render(<SingleShotTerminal />);

    const refusal = 'I can only help with Gen 9 breeding and evolution questions.';
    expect(screen.queryByTestId('brain-streaming')).toBeNull();
    expect(countIn(screen.getByLabelText('CLI output'), 'stale text')).toBe(0);
    expect(countIn(screen.getByLabelText('CLI output'), refusal)).toBe(1);
  });
});
