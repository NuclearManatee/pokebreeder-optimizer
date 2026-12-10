// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MockBreederEngine,
  type ActiveQueryDraft,
  type SessionSettings,
} from '@pokebreeder/core';
import type { SessionContextValue } from '../../state/session-contract';

const harness = vi.hoisted(() => ({
  session: { current: null as unknown as SessionContextValue },
}));

vi.mock('../../state/sessionStore', () => ({
  useSession: () => harness.session.current,
}));

// Imported after the mock so the component binds to the harness.
import { GuidedTerminal } from './GuidedTerminal';

function makeDraft(patch: Partial<ActiveQueryDraft> = {}): ActiveQueryDraft {
  return {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    subMode: 'target_plan',
    entities: {},
    constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
    overrides: {},
    ...patch,
  };
}

function makeCapabilities(): SessionContextValue['capabilities'] {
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
    connectionHint: { effectiveType: '4g', downlinkMbps: 20, saveData: false },
    previousBrainCrash: false,
    gpuBlacklisted: false,
    hasAudioContext: false,
    hasSpeechSynthesis: false,
    hasSpeechRecognition: false,
    storageMode: 'ram',
    webgpu: 'unknown',
    wasmSimd: 'unknown',
    safeGuard: false,
    reducedMotion: false,
    voice: { enabled: false, reason: 'Phase 3 voice is not wired in B08a.' },
    ears: { enabled: false, reason: 'Phase 3 ears are not wired in B08a.' },
  };
}

function makeActions() {
  return {
    updateDraft: vi.fn(),
    updateEntities: vi.fn(),
    updateConstraints: vi.fn(),
    replaceDraft: vi.fn(),
    applyAction: vi.fn(),
    resetDraftToSettings: vi.fn(),
    saveSettings: vi.fn(),
    resetSettings: vi.fn(),
    solve: vi.fn(async () => {}),
    runCypher: vi.fn(async () => ({})),
    abort: vi.fn(),
    selectPath: vi.fn(),
    dismissError: vi.fn(),
    clearAllCache: vi.fn(async () => {}),
  };
}

function makeSession(patch: Partial<SessionContextValue> = {}, draftPatch: Partial<ActiveQueryDraft> = {}) {
  return {
    settings: { ...DEFAULT_SETTINGS } as SessionSettings,
    draft: makeDraft(draftPatch),
    turn: null,
    status: 'idle',
    activePathId: null,
    lastError: null,
    engine: new MockBreederEngine(),
    capabilities: makeCapabilities(),
    brainProfile: {} as SessionContextValue['brainProfile'],
    ...makeActions(),
    ...patch,
  } as SessionContextValue;
}

function renderTerminal(session: SessionContextValue) {
  harness.session.current = session;
  return render(<GuidedTerminal />);
}

describe('GuidedTerminal', () => {
  it('renders the engine schema grouped into target, requirements and constraints sections', () => {
    renderTerminal(makeSession());

    expect(screen.getByRole('heading', { name: 'Target' })).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Requirements' })).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Constraints' })).not.toBeNull();

    expect(screen.getByLabelText('Query Mode')).not.toBeNull();
    expect(screen.getByLabelText('Target Pokémon')).not.toBeNull();
    expect(screen.getByLabelText('Target Egg Move')).not.toBeNull();
    expect(screen.getByRole('switch', { name: /allow ditto/i })).not.toBeNull();
  });

  it('renders preset chips and applies a preset through replaceDraft then solve', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    renderTerminal(session);

    const presetChip = screen.getByRole('button', { name: /squirtle · aqua jet/i });
    await user.click(presetChip);

    expect(session.replaceDraft).toHaveBeenCalledTimes(1);
    expect(session.replaceDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        intent: 'breeding_plan',
        entities: expect.objectContaining({ targetPokemon: 'squirtle', move: 'aqua-jet' }),
      })
    );
    expect(session.solve).toHaveBeenCalledWith(
      expect.objectContaining({
        entities: expect.objectContaining({ targetPokemon: 'squirtle', move: 'aqua-jet' }),
      })
    );
  });

  it('updates the draft intent when the query mode enum changes', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    renderTerminal(session);

    await user.selectOptions(screen.getByLabelText('Query Mode'), 'evolution_path');

    expect(session.updateDraft).toHaveBeenCalledWith(
      expect.objectContaining({ intent: 'evolution_path' })
    );
  });

  it('shows evolution fields and hides egg-bridge fields for evolution_path', async () => {
    const session = makeSession({}, { intent: 'evolution_path' });
    renderTerminal(session);

    expect(screen.getByLabelText('From Pokémon')).not.toBeNull();
    expect(screen.getByLabelText('To Pokémon')).not.toBeNull();
    expect(screen.queryByLabelText('Egg Group A')).toBeNull();
    expect(screen.queryByLabelText('Target Egg Move')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Requirements' })).toBeNull();

    // Flush the async catalog label lookups triggered by hydrated entity slugs.
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('reveals Egg Group A/B and hides target fields for egg_bridge', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    const { rerender } = renderTerminal(session);

    await user.selectOptions(screen.getByLabelText('Query Mode'), 'egg_bridge');
    expect(session.updateDraft).toHaveBeenCalledWith(
      expect.objectContaining({ intent: 'egg_bridge' })
    );

    harness.session.current = makeSession({ ...session, draft: makeDraft({ intent: 'egg_bridge' }) });
    rerender(<GuidedTerminal />);

    expect(screen.getByLabelText('Egg Group A')).not.toBeNull();
    expect(screen.getByLabelText('Egg Group B')).not.toBeNull();
    expect(screen.queryByLabelText('Target Pokémon')).toBeNull();
    expect(screen.queryByLabelText('From Pokémon')).toBeNull();
  });

  it('toggles a boolean constraint and keeps the override map aligned', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    renderTerminal(session);

    await user.click(screen.getByRole('switch', { name: /allow ditto/i }));

    expect(session.updateDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        constraints: expect.objectContaining({ allowDitto: false }),
        overrides: expect.objectContaining({ allowDitto: false }),
      })
    );
  });

  it('marks constraint turn overrides and resets the draft to settings', async () => {
    const user = userEvent.setup();
    const session = makeSession(
      {},
      {
        constraints: { ...DEFAULT_SETTINGS, allowMirrorHerb: true, excludedFamilies: [] },
        overrides: { allowMirrorHerb: true },
      }
    );
    renderTerminal(session);

    expect(screen.getAllByText('TURN OVERRIDE').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: /reset to settings/i }));
    expect(session.resetDraftToSettings).toHaveBeenCalledTimes(1);
  });

  it('does not show the reset action when the draft matches settings', () => {
    renderTerminal(makeSession());

    expect(screen.queryByText('TURN OVERRIDE')).toBeNull();
    expect(screen.queryByRole('button', { name: /reset to settings/i })).toBeNull();
  });

  it('re-solves immediately on every field edit with no debounce', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    renderTerminal(session);

    expect(session.solve).not.toHaveBeenCalled();

    await user.click(screen.getByRole('switch', { name: /allow ditto/i }));
    expect(session.updateDraft).toHaveBeenCalledTimes(1);
    expect(session.solve).toHaveBeenCalledTimes(1);

    // A second edit starts a new solve right away; the store discards the stale one.
    await user.click(screen.getByRole('switch', { name: /allow ditto/i }));
    expect(session.updateDraft).toHaveBeenCalledTimes(2);
    expect(session.solve).toHaveBeenCalledTimes(2);
  });

  it('submits the guided draft to solve', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    renderTerminal(session);

    await user.click(screen.getByRole('button', { name: /solve draft/i }));

    expect(session.solve).toHaveBeenCalledTimes(1);
    expect(session.solve).toHaveBeenCalledWith(session.draft);
  });

  it('adds and removes entity-multi chips through the combobox', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    const { rerender } = renderTerminal(session);

    const addCombobox = screen.getByRole('combobox', { name: /excluded pokémon families/i });
    await user.type(addCombobox, 'squirtle');

    const option = await screen.findByRole('option', { name: /^squirtle/i });
    await user.click(option);

    expect(session.updateDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        constraints: expect.objectContaining({ excludedFamilies: ['squirtle'] }),
      })
    );

    harness.session.current = {
      ...session,
      draft: makeDraft({ constraints: { ...DEFAULT_SETTINGS, excludedFamilies: ['squirtle'] } }),
    };
    rerender(<GuidedTerminal />);

    await user.click(screen.getByRole('button', { name: 'Remove Squirtle' }));
    expect(session.updateDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        constraints: expect.objectContaining({ excludedFamilies: [] }),
      })
    );
  });

  it('exposes aria-disabled and a description on conditionally disabled fields', async () => {
    const session = makeSession(
      {},
      { entities: { targetPokemon: 'squirtle', partnerPokemon: 'ditto' } }
    );
    renderTerminal(session);

    const moveCombobox = screen.getByRole('combobox', { name: /target egg move/i });
    expect(moveCombobox.getAttribute('aria-disabled')).toBe('true');
    expect((moveCombobox as HTMLInputElement).disabled).toBe(true);

    const descriptionId = moveCombobox.getAttribute('aria-describedby');
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId ?? '')).not.toBeNull();

    await waitFor(() => expect(screen.getAllByRole('combobox').length).toBeGreaterThan(0));
  });
});
