// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EngineTurnResult } from '@pokebreeder/core';

import type { BootCapabilities } from '../../infra/types';
import { useSession } from '../../state/sessionStore';
import { HardwareBay } from './HardwareBay';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));

const useSessionMock = vi.mocked(useSession);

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
    capabilities: makeCaps(),
    brainProfile: {},
    engine: {},
    clearAllCache: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useSession>;
}

function slotButtons(code: string): HTMLButtonElement[] {
  const group = screen.getByRole('group', { name: code });
  return within(group).getAllByRole('button') as HTMLButtonElement[];
}

describe('HardwareBay', () => {
  it('renders exactly four slots with zero nested buttons and two sibling buttons per slot', () => {
    useSessionMock.mockReturnValue(makeSession());
    const { container } = render(<HardwareBay onBootEyes={vi.fn()} />);

    expect(container.querySelectorAll('button button').length).toBe(0);
    const groups = container.querySelectorAll('[role="group"]');
    expect(groups).toHaveLength(4);
    for (const group of Array.from(groups)) {
      expect(within(group as HTMLElement).getAllByRole('button')).toHaveLength(2);
    }
  });

  it('labels every [i] Service Manual trigger descriptively', () => {
    useSessionMock.mockReturnValue(makeSession());
    render(<HardwareBay onBootEyes={vi.fn()} />);

    expect(
      screen.getByRole('button', { name: 'Technical Service Manual for MEM-A Breeder ROM' })
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Technical Service Manual for CPU-B Wise-Core' })
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: /OUT-C Synth-Out.*disabled in this build/ })).not.toBeNull();
    expect(screen.getByRole('button', { name: /IN-D Field Mic.*disabled in this build/ })).not.toBeNull();
  });

  it('boots Eyes from the MEM-A main button while ejected', async () => {
    const user = userEvent.setup();
    const onBootEyes = vi.fn();
    useSessionMock.mockReturnValue(makeSession());
    render(<HardwareBay onBootEyes={onBootEyes} />);

    const [main] = slotButtons('MEM-A');
    expect(main?.getAttribute('aria-pressed')).toBe('false');
    expect(main?.getAttribute('aria-describedby')).toBe('desc-mem-a');
    expect(screen.getByText('EJECTED')).not.toBeNull();

    await user.click(main as HTMLButtonElement);
    expect(onBootEyes).toHaveBeenCalledTimes(1);
  });

  it('reports ONLINE (RAM) and a pressed MEM-A main button once a turn exists', () => {
    const turn = { kind: 'solved', trace: { activeOverrides: [] } } as unknown as EngineTurnResult;
    useSessionMock.mockReturnValue(makeSession({ turn }));
    render(<HardwareBay onBootEyes={vi.fn()} />);

    expect(screen.getByText('ONLINE (RAM)')).not.toBeNull();
    expect(slotButtons('MEM-A')[0]?.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows CPU-B SAFE_GUARD on guarded hardware and opens the manual from its main button', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession({ capabilities: makeCaps({ isIOS: true }) }));
    render(<HardwareBay onBootEyes={vi.fn()} />);

    const group = screen.getByRole('group', { name: 'CPU-B' });
    expect(within(group).getByText('SAFE_GUARD')).not.toBeNull();

    await user.click(slotButtons('CPU-B')[0] as HTMLButtonElement);
    expect(screen.getByRole('dialog')).not.toBeNull();
    expect(screen.getByText(/STAY IN GUIDED EYES MODE/)).not.toBeNull();
  });

  it('keeps OUT-C and IN-D disabled with aria-disabled and an explicit standby status', () => {
    useSessionMock.mockReturnValue(makeSession());
    render(<HardwareBay onBootEyes={vi.fn()} />);

    for (const code of ['OUT-C', 'IN-D']) {
      const [main] = slotButtons(code);
      expect((main as HTMLButtonElement).disabled).toBe(true);
      expect(main?.getAttribute('aria-disabled')).toBe('true');
    }
    expect(screen.getAllByText('OPTIONAL HARDWARE · STANDBY')).toHaveLength(2);
  });

  it('opens the MEM-A Service Manual and boots from its primary action', async () => {
    const user = userEvent.setup();
    const onBootEyes = vi.fn();
    useSessionMock.mockReturnValue(makeSession());
    render(<HardwareBay onBootEyes={onBootEyes} />);

    await user.click(screen.getByRole('button', { name: 'Technical Service Manual for MEM-A Breeder ROM' }));
    expect(screen.getByRole('dialog')).not.toBeNull();
    expect(screen.getByText('Under the Hood')).not.toBeNull();
    expect(screen.getByText('Live Preflight Diagnostics')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '[ INSERT & BOOT MODULE ]' }));
    expect(onBootEyes).toHaveBeenCalledTimes(1);
  });
});
