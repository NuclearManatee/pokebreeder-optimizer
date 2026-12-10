// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { BrainState } from '../../state/brainStore';
import { useBrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { BRAIN_EXAMPLES, STRUCTURED_EXAMPLES } from './examples';
import { TerminalShell } from './TerminalShell';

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

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    turn: null,
    status: 'idle',
    lastPrompt: null,
    lastError: null,
    turnPhase: 'idle',
    memAReady: false,
    capabilities: { safeGuard: false },
    engine: { getPresets: () => [] },
    runExample: vi.fn(),
    ask: vi.fn(),
    bootMemory: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useSession>;
}

const STRUCTURED_GROUP = 'MEMORY · STRUCTURED';
const BRAIN_GROUP = 'BRAIN · CHAT';

describe('TerminalShell · MEMORY readiness, chat notices and Examples', () => {
  it('shows MEMORY EJECTED with the blinking cue, no upload control and no Examples', () => {
    useSessionMock.mockReturnValue(makeSession());
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    const { container } = render(<TerminalShell />);

    const status = screen.getByTestId('mem-a-status');
    expect(status.textContent).toBe('MEMORY EJECTED');
    expect(status.querySelector('.cel-blink')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /upload/i })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Examples' })).toBeNull();
    expect(container.textContent).not.toContain('MULTI-HOP CHAIN');
  });

  it('shows MEMORY ONLINE without blink; the Examples area appears with the four structured examples', () => {
    useSessionMock.mockReturnValue(makeSession({ memAReady: true }));
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<TerminalShell />);

    expect(screen.getByTestId('mem-a-status').textContent).toBe('MEMORY ONLINE');
    expect(screen.getByTestId('mem-a-status').querySelector('.cel-blink')).toBeNull();
    const examples = screen.getByRole('region', { name: 'Examples' });
    expect(within(examples).getByText(STRUCTURED_GROUP)).not.toBeNull();
    expect(within(examples).queryByText(BRAIN_GROUP)).toBeNull();
    const buttons = within(examples).getAllByRole('button');
    expect(buttons).toHaveLength(4);
    expect(within(examples).queryByText(/upload|Activate Brain/i)).toBeNull();
  });

  it('shows only the BRAIN · CHAT examples when the Brain is online', () => {
    useSessionMock.mockReturnValue(makeSession({ memAReady: true }));
    useBrainStoreMock.mockReturnValue(makeBrainState('online'));
    render(<TerminalShell />);

    const examples = screen.getByRole('region', { name: 'Examples' });
    expect(within(examples).getAllByRole('button')).toHaveLength(4);
    expect(within(examples).getByText(BRAIN_GROUP)).not.toBeNull();
    expect(within(examples).queryByText(STRUCTURED_GROUP)).toBeNull();
    for (const example of BRAIN_EXAMPLES) {
      const button = within(examples).getByRole('button', { name: example.description });
      expect(button.textContent).toBe(example.description);
      expect(button.className).toContain('min-h-11');
    }
    expect(examples.querySelectorAll('button button')).toHaveLength(0);
    expect(examples.className).toContain('flex-col');
  });

  it('never shows Brain examples while the Brain is ejected, guarded, loading or errored', () => {
    for (const status of ['ejected', 'preflight', 'downloading', 'warming', 'resumable', 'safe-guard', 'error'] as const) {
      useSessionMock.mockReturnValue(makeSession({ memAReady: true }));
      useBrainStoreMock.mockReturnValue(makeBrainState(status));
      const { unmount } = render(<TerminalShell />);
      const examples = screen.getByRole('region', { name: 'Examples' });
      expect(within(examples).getAllByRole('button')).toHaveLength(4);
      expect(within(examples).queryByText(BRAIN_GROUP)).toBeNull();
      unmount();
    }
  });

  it('runs structured examples through runExample with the exact IR and never asks the Brain', async () => {
    const user = userEvent.setup();
    const runExample = vi.fn();
    const ask = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ memAReady: true, runExample, ask }));
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<TerminalShell />);

    const examples = screen.getByRole('region', { name: 'Examples' });
    const chain = STRUCTURED_EXAMPLES[0]!;
    await user.click(within(examples).getByRole('button', { name: new RegExp(chain.label) }));

    expect(runExample).toHaveBeenCalledTimes(1);
    const [prompt, ir] = runExample.mock.calls[0] as [string, unknown];
    expect(prompt).toBe('Show a multi-hop Egg Move chain for Belly Drum on Charmander.');
    expect(ir).toEqual({
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'charmander', move: 'belly-drum' },
      constraints: {
        allowMirrorHerb: false,
        allowDitto: true,
        forbidTrade: false,
        forbidEvoItems: false,
        maxHops: 3,
        excludedFamilies: [],
      },
      overrides: {},
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('fills the CLI prompt with the exact Brain example text and asks once with the selected tier', async () => {
    const user = userEvent.setup();
    const runExample = vi.fn();
    const ask = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ memAReady: true, runExample, ask }));
    useBrainStoreMock.mockReturnValue(makeBrainState('online'));
    render(<TerminalShell />);

    const brain = BRAIN_EXAMPLES[1]!;
    await user.click(screen.getByRole('button', { name: brain.description }));

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(brain.prompt, { brainTier: 'plus' });
    expect(runExample).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/Ask a Gen 9 breeding question/) as HTMLTextAreaElement).value).toBe(brain.prompt);
  });

  it('shows MEMORY/Brain notices as the chat input placeholder, never in Examples', () => {
    useSessionMock.mockReturnValue(makeSession({ memAReady: false }));
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<TerminalShell />);

    const input = screen.getByLabelText(/Ask a Gen 9 breeding question/) as HTMLTextAreaElement;
    expect(input.placeholder).toBe('Load MEMORY in MODULES before asking.');
    expect(input.disabled).toBe(true);
    expect(screen.queryByTestId('cli-brain-notice')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Examples' })).toBeNull();
  });

  it('uses a blink class that is frozen by both reduced-motion signals in the stylesheet', () => {
    // Resolve from this file's location, not process.cwd(): the root Vitest run
    // executes with the repo root as cwd, where `src/styles/tokens.css` doesn't exist.
    // Vitest's jsdom env rewrites `import.meta.url` to an http URL, so prefer the
    // on-disk `import.meta.dirname` and fall back to the file URL when present.
    const here = import.meta.dirname ?? fileURLToPath(new URL('.', import.meta.url));
    const css = readFileSync(join(here, '../../styles/tokens.css'), 'utf8');
    expect(css).toContain('.cel-blink');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('[data-reduced-motion="true"]');
  });
});
