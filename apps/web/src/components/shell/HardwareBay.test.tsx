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
  it('renders four larger slots with one button each and no nested buttons', () => {
    useSessionMock.mockReturnValue(makeSession());
    const { container } = render(<HardwareBay onBootEyes={vi.fn()} />);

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

  it('uses the main slot buttons to open their Service Manuals', () => {
    useSessionMock.mockReturnValue(makeSession());
    render(<HardwareBay onBootEyes={vi.fn()} />);

    expect(
      screen.getByRole('button', { name: 'Open Service Manual for MEM-A Breeder ROM' })
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Open Service Manual for CPU-B Wise-Core' })
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Open Service Manual for OUT-C Synth-Out' })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Open Service Manual for IN-D Field Mic' })).not.toBeNull();
  });

  it('opens the MEM-A manual from the main slot button and boots from its confirm action', async () => {
    const user = userEvent.setup();
    const onBootEyes = vi.fn();
    useSessionMock.mockReturnValue(makeSession());
    render(<HardwareBay onBootEyes={onBootEyes} />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for MEM-A Breeder ROM' }));
    expect(screen.getByRole('dialog', { name: 'Service Manual · MEM-A Breeder ROM' })).not.toBeNull();
    await user.click(screen.getByRole('button', { name: '[ INSERT & BOOT MODULE ]' }));
    expect(onBootEyes).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('marks MEM-A pressed once a turn exists', () => {
    const turn = { kind: 'solved', trace: { activeOverrides: [] } } as unknown as EngineTurnResult;
    useSessionMock.mockReturnValue(makeSession({ turn }));
    render(<HardwareBay onBootEyes={vi.fn()} />);

    expect(slotButtons('MEM-A')[0]?.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows CPU-B SAFE_GUARD details in its Service Manual', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession({ capabilities: makeCaps({ isIOS: true }) }));
    render(<HardwareBay onBootEyes={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for CPU-B Wise-Core' }));
    expect(screen.getByRole('dialog')).not.toBeNull();
    expect(screen.getByText(/SAFE_GUARD: this device is memory-limited/)).not.toBeNull();
    expect(screen.getByText(/STAY IN GUIDED EYES MODE/)).not.toBeNull();
  });

  it('opens informative manuals for optional modules instead of showing status subtext', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession());
    render(<HardwareBay onBootEyes={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for OUT-C Synth-Out' }));
    expect(screen.getByRole('dialog')).not.toBeNull();
    expect(screen.getByText(/OUT-C is disabled in this phase-3 build/)).not.toBeNull();
    expect(screen.queryByText('OPTIONAL HARDWARE · STANDBY')).toBeNull();
  });
});
