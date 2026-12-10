// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EngineTurnResult } from '@pokebreeder/core';

import { BRANDING } from '../../config/branding';
import type { BootCapabilities } from '../../infra/types';
import { useSession } from '../../state/sessionStore';
import { FooterDisclaimer } from './FooterDisclaimer';
import { MachineSettingsModal } from './MachineSettingsModal';
import { SettingsStrip } from './SettingsStrip';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));

const useSessionMock = vi.mocked(useSession);

const DEFAULT_SETTINGS_VALUE = {
  allowMirrorHerb: false,
  allowDitto: true,
  forbidTrade: false,
  forbidEvoItems: false,
  maxHops: 3,
};

function makeCaps(): BootCapabilities {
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
  };
}

function makeDraft(patch: Partial<(typeof DEFAULT_SETTINGS_VALUE) & { excludedFamilies: string[] }> = {}) {
  return {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    entities: {},
    constraints: {
      ...DEFAULT_SETTINGS_VALUE,
      excludedFamilies: [],
      ...patch,
    },
    overrides: {},
  };
}

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    settings: { ...DEFAULT_SETTINGS_VALUE },
    draft: makeDraft(),
    turn: null as EngineTurnResult | null,
    status: 'idle',
    activePathId: null,
    lastError: null,
    capabilities: makeCaps(),
    brainProfile: {},
    engine: {},
    saveSettings: vi.fn(),
    resetDraftToSettings: vi.fn(),
    clearAllCache: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useSession>;
}

describe('MachineSettingsModal', () => {
  it('APPLY saves the exact edited SessionSettings once', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ saveSettings }));
    render(<MachineSettingsModal open onClose={vi.fn()} />);

    fireEvent.change(screen.getByRole('slider'), { target: { value: '2' } });
    await user.click(screen.getByRole('switch', { name: 'Allow Mirror Herb' }));
    await user.click(screen.getByRole('switch', { name: 'Forbid Trade' }));

    await user.click(screen.getByRole('button', { name: '[ APPLY SETTINGS ]' }));

    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledWith({
      allowMirrorHerb: true,
      allowDitto: true,
      forbidTrade: true,
      forbidEvoItems: false,
      maxHops: 2,
    });
  });

  it('CANCEL never writes settings', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn();
    const onClose = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ saveSettings }));
    render(<MachineSettingsModal open onClose={onClose} />);

    await user.click(screen.getByRole('switch', { name: 'Allow Ditto' }));
    await user.click(screen.getByRole('button', { name: '[ CANCEL ]' }));

    expect(saveSettings).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('RESET DEFAULTS restores the form without writing, until APPLY', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ saveSettings }));
    render(<MachineSettingsModal open onClose={vi.fn()} />);

    fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } });
    await user.click(screen.getByRole('switch', { name: 'Allow Mirror Herb' }));
    await user.click(screen.getByRole('switch', { name: 'Forbid Evo Items' }));

    await user.click(screen.getByRole('button', { name: '[ RESET DEFAULTS ]' }));

    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('3');
    expect(screen.getByRole('switch', { name: 'Allow Mirror Herb' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'Allow Ditto' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Forbid Evo Items' }).getAttribute('aria-checked')).toBe('false');
    expect(saveSettings).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '[ APPLY SETTINGS ]' }));
    expect(saveSettings).toHaveBeenCalledWith(DEFAULT_SETTINGS_VALUE);
  });

  it('steps max hops with the [ - ] / [ + ] tap targets and clamps to 1..3', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ saveSettings }));
    render(<MachineSettingsModal open onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Decrease max hops' }));
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('2');
    await user.click(screen.getByRole('button', { name: 'Increase max hops' }));
    await user.click(screen.getByRole('button', { name: 'Increase max hops' }));
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('3');

    await user.click(screen.getByRole('button', { name: 'Decrease max hops' }));
    await user.click(screen.getByRole('button', { name: 'Decrease max hops' }));
    await user.click(screen.getByRole('button', { name: 'Decrease max hops' }));
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('1');

    await user.click(screen.getByRole('button', { name: '[ APPLY SETTINGS ]' }));
    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ maxHops: 1 }));
  });

  it('shows the local-only disclosure and clears the local cache', async () => {
    const user = userEvent.setup();
    const clearAllCache = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ clearAllCache }));
    render(<MachineSettingsModal open onClose={vi.fn()} />);

    expect(screen.getByText(BRANDING.localStorageNotice)).not.toBeNull();
    expect(screen.getByText('Local-Only & Storage')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '[ CLEAR LOCAL CACHE ]' }));
    expect(clearAllCache).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsStrip', () => {
  it('renders read-only pills and opens the settings modal', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession());
    render(<SettingsStrip />);

    expect(screen.getByText('Max Hops: 3')).not.toBeNull();
    expect(screen.getByText('Mirror Herb: OFF')).not.toBeNull();
    expect(screen.getByText('Ditto: ON')).not.toBeNull();
    expect(screen.getByText('Trade: OK')).not.toBeNull();
    expect(screen.getByText('Evo Items: OK')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '[ RESET TO SETTINGS ]' })).toBeNull();

    await user.click(screen.getByRole('button', { name: '[ CONFIGURE SETTINGS ]' }));
    expect(screen.getByRole('dialog')).not.toBeNull();
  });

  it('opens Machine Settings when a summary pill is tapped', async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue(makeSession());
    render(<SettingsStrip />);

    await user.click(screen.getByRole('button', { name: /Max Hops: 3/ }));
    expect(screen.getByRole('dialog')).not.toBeNull();
  });

  it('shows RESET TO SETTINGS when the draft differs and calls resetDraftToSettings', async () => {
    const user = userEvent.setup();
    const resetDraftToSettings = vi.fn();
    useSessionMock.mockReturnValue(
      makeSession({
        draft: makeDraft({ allowMirrorHerb: true, maxHops: 1 }),
        resetDraftToSettings,
      })
    );
    render(<SettingsStrip />);

    const reset = screen.getByRole('button', { name: '[ RESET TO SETTINGS ]' });
    await user.click(reset);
    expect(resetDraftToSettings).toHaveBeenCalledTimes(1);
  });

  it('shows RESET TO SETTINGS when trace.activeOverrides is non-empty', () => {
    const turn = {
      kind: 'empty',
      trace: {
        origin: 'guided-terminal',
        dslText: null,
        cypherQuery: null,
        activeOverrides: ['allowMirrorHerb'],
        timingsMs: { compile: 1, db: 1, solve: 1 },
      },
    } as unknown as EngineTurnResult;
    useSessionMock.mockReturnValue(makeSession({ turn }));
    render(<SettingsStrip />);

    expect(screen.getByRole('button', { name: '[ RESET TO SETTINGS ]' })).not.toBeNull();
  });
});

describe('FooterDisclaimer', () => {
  it('renders external links safely and the mandatory attribution copy', () => {
    useSessionMock.mockReturnValue(makeSession());
    render(<FooterDisclaimer />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(BRANDING.footerLinks.length);
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(screen.getByText(BRANDING.nonAffiliation)).not.toBeNull();
    expect(screen.getByText(BRANDING.dataAttribution)).not.toBeNull();
  });

  it('opens the Licenses & Notices modal and clears the cache', async () => {
    const user = userEvent.setup();
    const clearAllCache = vi.fn();
    useSessionMock.mockReturnValue(makeSession({ clearAllCache }));
    render(<FooterDisclaimer />);

    await user.click(screen.getByRole('button', { name: '[ Licenses & Notices ]' }));
    expect(screen.getByRole('dialog')).not.toBeNull();
    expect(screen.getByText(/THIRD_PARTY_NOTICES\.md/)).not.toBeNull();
    await user.click(screen.getByRole('button', { name: '[ CLOSE ]' }));

    await user.click(screen.getByRole('button', { name: '[ Clear OPFS ]' }));
    expect(clearAllCache).toHaveBeenCalledTimes(1);
  });
});
