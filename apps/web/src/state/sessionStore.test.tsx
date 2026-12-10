// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  DEFAULT_SETTINGS,
  type BreederEnginePort,
  type BreederQueryIR,
  type CatalogItem,
  type CatalogKind,
  type EngineTurnResult,
  type ProgressEvent,
  type SessionSettings,
  type SolveResponse,
  type TerminalFieldDescriptor,
  type TerminalPreset,
} from '@pokebreeder/core';
import { SessionProvider, useSession } from './sessionStore';
import { SESSION_SETTINGS_STORAGE_KEY } from './session-contract';

interface PendingSolve {
  query: BreederQueryIR;
  settings: SessionSettings;
  signal?: AbortSignal;
  resolve: (result: EngineTurnResult) => void;
}

interface PendingAsk {
  prompt: string;
  opts: { brainTier: 'silly' | 'plus'; sessionSettings: SessionSettings; onToken?: (chunk: string) => void };
  signal?: AbortSignal;
  resolve: (result: EngineTurnResult) => void;
}

/** Deterministic port: each solve is resolved by the test, so races are observable. */
class ControllableEngine implements BreederEnginePort {
  readonly pending: PendingSolve[] = [];
  readonly pendingAsk: PendingAsk[] = [];

  getTerminalSchema(): TerminalFieldDescriptor[] {
    return [];
  }

  getPresets(): TerminalPreset[] {
    return [];
  }

  async searchCatalog(_kind: CatalogKind, _query: string, _limit?: number): Promise<CatalogItem[]> {
    return [];
  }

  solveStructured(query: BreederQueryIR, settings: SessionSettings, signal?: AbortSignal): Promise<EngineTurnResult> {
    return new Promise<EngineTurnResult>((resolve) => {
      this.pending.push({ query, settings, signal, resolve });
    });
  }

  async askNaturalLanguage(
    prompt: string,
    opts: { brainTier: 'silly' | 'plus'; sessionSettings: SessionSettings; onToken?: (chunk: string) => void },
    signal?: AbortSignal
  ): Promise<EngineTurnResult> {
    return new Promise<EngineTurnResult>((resolve) => {
      this.pendingAsk.push({ prompt, opts, signal, resolve });
    });
  }

  async runReadOnlyCypher(): Promise<unknown> {
    return [];
  }

  subscribeProgress(_cb: (ev: ProgressEvent) => void): () => void {
    return () => {};
  }
}

function solvedTurn(query: BreederQueryIR): EngineTurnResult {
  return {
    kind: 'solved',
    query,
    // Test fixture: the store hydrates from `query`/`graph`, not the solve payload.
    solve: {} as SolveResponse,
    graph: { nodes: [], edges: [], paths: [], activePathId: null },
    cards: [],
    trace: {
      origin: 'guided-terminal',
      dslText: null,
      cypherQuery: null,
      activeOverrides: [],
      timingsMs: { compile: 0, db: 0, solve: 0 },
    },
  };
}

function effectiveQuery(overrides: BreederQueryIR['overrides'] = {}): BreederQueryIR {
  return {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    entities: { targetPokemon: 'squirtle' },
    constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
    overrides,
  };
}

function wrapperFor(engine: BreederEnginePort, settingsSeed?: SessionSettings) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SessionProvider engine={engine} settingsSeed={settingsSeed}>
        {children}
      </SessionProvider>
    );
  };
}

describe('apps/web/src/state · sessionStore', () => {
  it('never writes settings from draft edits or graph actions; only save/reset do', () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBeNull();

    act(() => result.current.updateConstraints({ allowMirrorHerb: true }));
    act(() => result.current.applyAction({ type: 'TOGGLE_CONSTRAINT_TAG', constraintKey: 'forbidTrade' }));

    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(result.current.draft.constraints.allowMirrorHerb).toBe(true);
    expect(result.current.draft.overrides.forbidTrade).toBe(true);

    const saved: SessionSettings = { ...DEFAULT_SETTINGS, allowDitto: false };
    act(() => result.current.saveSettings(saved));
    expect(JSON.parse(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY) ?? 'null')).toEqual(saved);
    expect(result.current.settings).toEqual(saved);
    expect(result.current.draft.constraints).toEqual({ ...saved, excludedFamilies: [] });

    act(() => result.current.resetSettings());
    expect(JSON.parse(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY) ?? 'null')).toEqual(DEFAULT_SETTINGS);
    expect(result.current.settings).toEqual(DEFAULT_SETTINGS);
    expect(result.current.draft.constraints).toEqual({ ...DEFAULT_SETTINGS, excludedFamilies: [] });
    expect(result.current.draft.overrides).toEqual({});
  });

  it('hydrates the draft from a solved turn and keeps intent, entities and overrides', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    act(() => {
      void result.current.solve();
    });
    expect(result.current.status).toBe('solving');
    expect(engine.pending).toHaveLength(1);

    const query = effectiveQuery({ allowMirrorHerb: true });
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(query));
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.turn?.kind).toBe('solved');
    expect(result.current.draft.intent).toBe('breeding_plan');
    expect(result.current.draft.entities.targetPokemon).toBe('squirtle');
    expect(result.current.draft.overrides).toEqual({ allowMirrorHerb: true });
    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBeNull();
  });

  it('ask() hydrates the same draft/turn state as solve() and never writes settings', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    act(() => {
      void result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    expect(result.current.status).toBe('solving');
    expect(engine.pendingAsk).toHaveLength(1);

    const query = effectiveQuery({ allowMirrorHerb: true });
    const turn = solvedTurn(query);
    if (turn.kind === 'solved') {
      turn.trace.origin = 'brain';
      turn.trace.activeOverrides = ['allowMirrorHerb'];
    }

    await act(async () => {
      engine.pendingAsk[0]!.resolve(turn);
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.turn?.trace?.origin).toBe('brain');
    expect(result.current.turn?.trace?.activeOverrides).toEqual(['allowMirrorHerb']);
    expect(result.current.draft.overrides).toEqual({ allowMirrorHerb: true });
    expect(engine.pendingAsk[0]!.opts.sessionSettings).toEqual(DEFAULT_SETTINGS);
    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBeNull();
  });

  it('discards a stale promise after abort', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    act(() => {
      void result.current.solve();
    });
    act(() => result.current.abort());
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(effectiveQuery()));
    });

    expect(result.current.turn).toBeNull();
    expect(result.current.draft.entities.targetPokemon).toBeUndefined();
    expect(result.current.status).toBe('idle');
  });

  it('falls back to core defaults when stored settings JSON is corrupt', () => {
    localStorage.setItem(SESSION_SETTINGS_STORAGE_KEY, '{not-json');
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    expect(result.current.settings).toEqual(DEFAULT_SETTINGS);
    expect(result.current.draft.constraints.allowDitto).toBe(true);
    expect(result.current.draft.constraints.excludedFamilies).toEqual([]);
  });

  it('treats SELECT_PATH as a local view change and resets it on the next turn', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    const callsBefore = engine.pending.length;
    act(() => result.current.selectPath('path-2'));
    expect(result.current.activePathId).toBe('path-2');
    expect(engine.pending).toHaveLength(callsBefore);

    act(() => {
      void result.current.solve();
    });
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.activePathId).toBeNull();
  });

  it('resetDraftToSettings clears overrides, exclusions and override badges', () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    act(() => result.current.applyAction({ type: 'EXCLUDE_ENTITY', familyBaseSlug: 'squirtle' }));
    act(() => result.current.applyAction({ type: 'TOGGLE_CONSTRAINT_TAG', constraintKey: 'allowDitto' }));
    expect(result.current.draft.overrides.allowDitto).toBe(false);
    expect(result.current.draft.constraints.excludedFamilies).toEqual(['squirtle']);

    act(() => result.current.resetDraftToSettings());
    expect(result.current.draft.overrides).toEqual({});
    expect(result.current.draft.constraints.excludedFamilies).toEqual([]);
    expect(result.current.turn).toBeNull();
    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBeNull();
  });
});
