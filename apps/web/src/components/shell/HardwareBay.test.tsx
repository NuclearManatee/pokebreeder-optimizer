// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EngineTurnResult } from '@pokebreeder/core';

import type { BootCapabilities } from '../../infra/types';
import type { BrainState } from '../../state/brainStore';
import { useBrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { HardwareBay } from './HardwareBay';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));
vi.mock('../../state/brainStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../state/brainStore')>()),
  useBrainStore: vi.fn(),
}));

const useSessionMock = vi.mocked(useSession);
const useBrainStoreMock = vi.mocked(useBrainStore);

function makeCaps(overrides: Partial<BootCapabilities> = {}): BootCapabilities {
  return {
    isIOS: false,
    isAndroid: false,
    isSafariDesktop: false,
    isFirefox: false,
    isBrave: false,
    isInAppWebView: false,
    isIframe: false,
    crossOriginIsolated: true,
    hasSharedArrayBuffer: true,
    hasWasmSimd: true,
    deviceMemoryGB: 8,
    hardwareConcurrency: 8,
    connectionHint: { effectiveType: null, downlinkMbps: null, saveData: false },
    previousBrainCrash: false,
    gpuBlacklisted: false,
    hasAudioContext: false,
    hasSpeechSynthesis: false,
    hasSpeechRecognition: false,
    ...overrides,
  };
}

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
    settings: { allowMirrorHerb: false, allowDitto: true, forbidTrade: false, forbidEvoItems: false, maxHops: 3 },
    draft: {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: {},
      constraints: {
        allowMirrorHerb: false,
        allowDitto: true,
        forbidTrade: false,
        forbidEvoItems: false,
        maxHops: 3,
        excludedFamilies: [],
      },
      overrides: {},
    },
    turn: null as EngineTurnResult | null,
    status: 'idle',
    activePathId: null,
    lastError: null,
    lastPrompt: null,
    turnPhase: 'idle',
    memAReady: false,
    capabilities: makeCaps(),
    brainProfile: {},
    engine: {},
    clearAllCache: vi.fn(),
    bootMemory: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useSession>;
}

function slotButtons(code: string): HTMLButtonElement[] {
  const group = screen.getByRole('group', { name: code });
  return within(group).getAllByRole('button') as HTMLButtonElement[];
}

describe('HardwareBay', () => {
  it('renders four larger slots with one button each and no nested buttons', () => {
    useSessionMock.mockReturnValue(makeSession());
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    const { container } = render(<HardwareBay onBootMemory={vi.fn()} />);

    expect(container.querySelectorAll('button button').length).toBe(0);
    const groups = container.querySelectorAll('[role="group"]');
    expect(groups).toHaveLength(4);
    for (const group of Array.from(groups)) {
      const buttons = within(group as HTMLElement).getAllByRole('button');
      expect(buttons).toHaveLength(1);
      expect(buttons[0]?.className).toContain('min-h-14');
    }
    expect(screen.getByRole('heading', { name: 'Active Modules' })).not.toBeNull();
    expect(screen.queryByText('OPTIONAL HARDWARE · STANDBY')).toBeNull();
  });

  it('renders a single four-column row from the tablet breakpoint (md), 2x2 below it', () => {
    useSessionMock.mockReturnValue(makeSession());
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    const { container } = render(<HardwareBay onBootMemory={vi.fn()} />);

    const grid = container.querySelector('div.grid') as HTMLElement | null;
    expect(grid).not.toBeNull();
    // domain-ui-design-system §2.3: tablet (md, 768–1023px) is one grid-cols-4 row;
    // mobile (< 768px) keeps the compact 2x2 grid.
    expect(grid?.className).toContain('grid-cols-2');
    expect(grid?.className).toContain('md:grid-cols-4');
    expect(grid?.className).not.toContain('sm:grid-cols-4');
    expect(grid?.className).not.toContain('lg:grid-cols-4');
  });

  it('exposes MEMORY/BRAIN readiness in the accessible names (never color alone)', () => {
    useSessionMock.mockReturnValue(makeSession());
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<HardwareBay onBootMemory={vi.fn()} />);

    expect(
      screen.getByRole('button', { name: 'Open Service Manual for MEMORY Breeder ROM · EJECTED' })
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Open Service Manual for BRAIN Wise-Core · EJECTED' })
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Open Service Manual for VOICE Synth-Out · DISABLED' })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Open Service Manual for SPEECH Field Mic · DISABLED' })).not.toBeNull();
  });

  it('marks MEMORY ready and stops the blink once memory is booted', () => {
    useSessionMock.mockReturnValue(makeSession({ memAReady: true }));
    useBrainStoreMock.mockReturnValue(makeBrainState('online'));
    const { container } = render(<HardwareBay onBootMemory={vi.fn()} />);

    const memButton = screen.getByRole('button', {
      name: 'Open Service Manual for MEMORY Breeder ROM · ONLINE',
    });
    expect(memButton.getAttribute('aria-pressed')).toBeNull();
    expect(container.querySelector('.cel-blink')).toBeNull();
  });

  it('lights the BRAIN LED green once the brain is online, and never while ejected', () => {
    useSessionMock.mockReturnValue(makeSession({ memAReady: true }));
    useBrainStoreMock.mockReturnValue(makeBrainState('online'));
    const { unmount } = render(<HardwareBay onBootMemory={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'BRAIN' }).querySelector('.bg-status-online')).not.toBeNull();
    unmount();

    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<HardwareBay onBootMemory={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'BRAIN' }).querySelector('.bg-status-online')).toBeNull();
  });

  it('blinks MEMORY while ejected and BRAIN only when MEMORY is ready, Brain ejected and not SAFE_GUARD', () => {
    useSessionMock.mockReturnValue(makeSession({ memAReady: true }));
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    const { container } = render(<HardwareBay onBootMemory={vi.fn()} />);

    const blinking = container.querySelectorAll('.cel-blink');
    expect(blinking).toHaveLength(1);
    // The single blinking LED is BRAIN's activation invitation.
    const cpuGroup = screen.getByRole('group', { name: 'BRAIN' });
    expect(cpuGroup.querySelector('.cel-blink')).not.toBeNull();
    const memGroup = screen.getByRole('group', { name: 'MEMORY' });
    expect(memGroup.querySelector('.cel-blink')).toBeNull();
  });

  it('never blinks BRAIN in SAFE_GUARD or while the Brain is not ejected', () => {
    useSessionMock.mockReturnValue(makeSession({ memAReady: true, capabilities: makeCaps({ isIOS: true }) }));
    useBrainStoreMock.mockReturnValue(makeBrainState('safe-guard'));
    const { container } = render(<HardwareBay onBootMemory={vi.fn()} />);
    expect(container.querySelectorAll('.cel-blink')).toHaveLength(0);

    useBrainStoreMock.mockReturnValue(makeBrainState('downloading'));
    const { container: c2 } = render(<HardwareBay onBootMemory={vi.fn()} />);
    expect(c2.querySelectorAll('.cel-blink')).toHaveLength(0);

    // MEMORY still blinks while memory is not ready, even under SAFE_GUARD.
    useSessionMock.mockReturnValue(makeSession({ capabilities: makeCaps({ isIOS: true }) }));
    useBrainStoreMock.mockReturnValue(makeBrainState('safe-guard'));
    const { container: c3 } = render(<HardwareBay onBootMemory={vi.fn()} />);
    expect(c3.querySelectorAll('.cel-blink')).toHaveLength(1);
  });

  it('uses the main slot buttons to open their Service Manuals', () => {
    useSessionMock.mockReturnValue(makeSession());
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<HardwareBay onBootMemory={vi.fn()} />);

    expect(
      screen.getByRole('button', { name: 'Open Service Manual for MEMORY Breeder ROM · EJECTED' })
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Open Service Manual for BRAIN Wise-Core · EJECTED' })
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Open Service Manual for VOICE Synth-Out · DISABLED' })
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Open Service Manual for SPEECH Field Mic · DISABLED' })
    ).not.toBeNull();
  });

  it('opens the MEMORY manual from the main slot button and boots memory from its Options action', async () => {
    const user = userEvent.setup();
    const onBootMemory = vi.fn();
    useSessionMock.mockReturnValue(makeSession());
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<HardwareBay onBootMemory={onBootMemory} />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for MEMORY Breeder ROM · EJECTED' }));
    expect(screen.getByRole('dialog', { name: 'Service Manual · MEMORY Breeder ROM' })).not.toBeNull();
    await user.click(screen.getByRole('button', { name: '[ LOAD MEMORY ]' }));
    expect(onBootMemory).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('standardizes every manual into exactly three sections with no Tier row', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession({ memAReady: true, bootMs: 12, nodesVisited: 34 }));
    useBrainStoreMock.mockReturnValue(makeBrainState('online'));
    render(<HardwareBay onBootMemory={vi.fn()} />);

    for (const [slot, name] of [
      ['MEMORY Breeder ROM', 'Open Service Manual for MEMORY Breeder ROM · ONLINE'],
      ['BRAIN Wise-Core', 'Open Service Manual for BRAIN Wise-Core · ONLINE'],
      ['VOICE Synth-Out', 'Open Service Manual for VOICE Synth-Out · DISABLED'],
      ['SPEECH Field Mic', 'Open Service Manual for SPEECH Field Mic · DISABLED'],
    ] as const) {
      await user.click(screen.getByRole('button', { name }));
      const dialog = screen.getByRole('dialog', { name: `Service Manual · ${slot}` });
      const headings = within(dialog).getAllByRole('heading', { level: 3 });
      expect(headings.map((heading) => heading.textContent)).toEqual([
        'Under the Hood',
        'Live Preflight Diagnostics',
        'Options',
      ]);
      // Tier was removed; runtime metrics fold into the diagnostics section.
      expect(within(dialog).queryByText('Tier')).toBeNull();
      expect(within(dialog).queryByRole('heading', { name: 'Live Runtime Metrics' })).toBeNull();
      // Footer keeps only the common action.
      const footer = dialog.lastElementChild as HTMLElement | null;
      expect(footer?.className).toContain('border-t-2');
      expect(
        within(footer as HTMLElement).getAllByRole('button').map((button) => button.textContent)
      ).toEqual(['[ CLOSE ]']);
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  it('keeps MEMORY runtime metrics inside Live Preflight Diagnostics when online', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession({ memAReady: true, bootMs: 12, nodesVisited: 34 }));
    useBrainStoreMock.mockReturnValue(makeBrainState('online'));
    render(<HardwareBay onBootMemory={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for MEMORY Breeder ROM · ONLINE' }));
    const dialog = screen.getByRole('dialog', { name: 'Service Manual · MEMORY Breeder ROM' });
    expect(within(dialog).getByText('bootMs')).not.toBeNull();
    expect(within(dialog).getByText('nodesVisited')).not.toBeNull();
    expect(within(dialog).getByText('[ CLEAR CACHE ]')).not.toBeNull();
  });

  it('shows the exact disabled Options copy for VOICE and SPEECH', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession());
    useBrainStoreMock.mockReturnValue(makeBrainState('ejected'));
    render(<HardwareBay onBootMemory={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for VOICE Synth-Out · DISABLED' }));
    expect(
      screen.getByText('VOICE is disabled in this build. Speech output is not available.')
    ).not.toBeNull();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for SPEECH Field Mic · DISABLED' }));
    expect(
      screen.getByText('SPEECH is disabled in this build. Microphone input is not available.')
    ).not.toBeNull();
  });

  it('shows BRAIN SAFE_GUARD details in its Service Manual', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession({ capabilities: makeCaps({ isIOS: true }) }));
    useBrainStoreMock.mockReturnValue(makeBrainState('safe-guard'));
    render(<HardwareBay onBootMemory={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for BRAIN Wise-Core · SAFE_GUARD' }));
    expect(screen.getByRole('dialog')).not.toBeNull();
    expect(screen.getByText(/SAFE_GUARD: this device is memory-limited/)).not.toBeNull();
  });
});
