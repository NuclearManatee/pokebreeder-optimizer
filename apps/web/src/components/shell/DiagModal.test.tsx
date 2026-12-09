// @vitest-environment jsdom
import { DEFAULT_SETTINGS, type ActiveQueryDraft } from '@pokebreeder/core';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { APP_META } from '../../config/app-meta';
import { BRANDING } from '../../config/branding';
import type { BootCapabilities } from '../../infra/boot-capabilities';
import { useSession } from '../../state/sessionStore';
import { DiagModal } from './DiagModal';

vi.mock('../../state/sessionStore', () => ({ useSession: vi.fn() }));
const useSessionMock = vi.mocked(useSession);

const SETTINGS = { allowMirrorHerb: false, allowDitto: true, forbidTrade: false, forbidEvoItems: false, maxHops: 3 };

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
    storageMode: 'ram',
    webgpu: 'unknown',
    wasmSimd: 'unknown',
    safeGuard: false,
    reducedMotion: false,
    voice: { enabled: false, reason: 'off' },
    ears: { enabled: false, reason: 'off' },
  };
}

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    settings: { ...SETTINGS },
    draft: {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: {},
      constraints: { ...SETTINGS, excludedFamilies: [] },
      overrides: {},
    },
    capabilities: makeCaps(),
    engine: { getPresets: vi.fn(() => []) },
    replaceDraft: vi.fn(),
    solve: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as ReturnType<typeof useSession>;
}

describe('DiagModal', () => {
  it('unmounts while closed and shows the title and capability rows when open', () => {
    useSessionMock.mockReturnValue(makeSession());
    const { rerender } = render(<DiagModal open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(<DiagModal open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: BRANDING.diag.title });
    expect(within(dialog).getByText(BRANDING.diag.title)).not.toBeNull();
    for (const label of [
      'Build',
      'Engine',
      'Device tier',
      'Storage mode',
      'Cross-origin isolated',
      'WebGPU',
      'WASM SIMD',
      'SAFE_GUARD',
      'Reduced motion',
      'Contract version',
      'Settings max hops',
      'Draft overrides',
      'Settings defaults',
    ]) {
      expect(within(dialog).getByText(label)).not.toBeNull();
    }
    expect(within(dialog).getByText(APP_META.buildLabel)).not.toBeNull();
    expect(within(dialog).getByText('FULL')).not.toBeNull();
    expect(within(dialog).getByText('ram')).not.toBeNull();
    expect(within(dialog).getByText(String(SETTINGS.maxHops))).not.toBeNull();
    expect(within(dialog).getByText(`maxHops=${DEFAULT_SETTINGS.maxHops}`)).not.toBeNull();
  });

  it('closes via [ CLOSE ] and Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    useSessionMock.mockReturnValue(makeSession());
    render(<DiagModal open onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: '[ CLOSE ]' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('EMPTY [] writes a typed draft, solves it and closes', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    useSessionMock.mockReturnValue(session);
    const onClose = vi.fn();
    render(<DiagModal open onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: '[ EMPTY [] ]' }));

    const expected = expect.objectContaining({
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'gengar', move: 'dragon-dance' },
    }) as unknown as ActiveQueryDraft;
    expect(session.replaceDraft).toHaveBeenCalledWith(expected);
    expect(session.solve).toHaveBeenCalledWith(expected);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ABSTAIN writes an abstain draft with its static reason', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    useSessionMock.mockReturnValue(session);
    render(<DiagModal open onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: '[ ABSTAIN ]' }));

    const expected = expect.objectContaining({
      intent: 'abstain',
      abstainReason: 'battle_stats',
    }) as unknown as ActiveQueryDraft;
    expect(session.replaceDraft).toHaveBeenCalledWith(expected);
    expect(session.solve).toHaveBeenCalledWith(expected);
  });

  it('SOLVED MULTI-HOP uses the charmander-belly-drum preset IR', async () => {
    const user = userEvent.setup();
    const presetIr = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'charizard' },
      constraints: { ...SETTINGS, excludedFamilies: [] },
      overrides: {},
    } as ActiveQueryDraft;
    const getPresets = vi.fn(() => [{ id: 'charmander-belly-drum', ir: presetIr }]);
    const session = makeSession({ engine: { getPresets } });
    useSessionMock.mockReturnValue(session);
    render(<DiagModal open onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: '[ SOLVED MULTI-HOP ]' }));

    expect(getPresets).toHaveBeenCalledTimes(1);
    expect(session.replaceDraft).toHaveBeenCalledWith(presetIr);
    expect(session.solve).toHaveBeenCalledWith(presetIr);
  });
});
