// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  DEFAULT_SETTINGS,
  type ActiveQueryDraft,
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
import { MEMORY_GATE_MESSAGE, SESSION_SETTINGS_STORAGE_KEY } from './session-contract';
import { buildMemoryOverview, type MemoryOverview } from '../engine/memory-overview';

const FIXED_OVERVIEW: MemoryOverview = buildMemoryOverview(
  [
    { slug: 'monster', name: 'Monster' },
    { slug: 'water1', name: 'Water 1' },
  ],
  [{ a: 'monster', b: 'water1', families: 3 }]
);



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

interface PendingCypher {
  query: string;
  signal?: AbortSignal;
  resolve: (result: unknown) => void;
}

/** Deterministic port: each solve is resolved by the test, so races are observable. */
class ControllableEngine implements BreederEnginePort {
  readonly pending: PendingSolve[] = [];
  readonly pendingAsk: PendingAsk[] = [];
  readonly pendingCypher: PendingCypher[] = [];
  bootMemoryCalls = 0;
  holdBoot = false;
  private bootRelease: (() => void) | null = null;

  releaseBoot(): void {
    this.bootRelease?.();
    this.bootRelease = null;
  }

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

  /** Boot-only MEM-A path: no solve, no settings change. */
  async bootMemory(): Promise<void> {
    this.bootMemoryCalls += 1;
    if (this.holdBoot) {
      await new Promise<void>((resolve) => {
        this.bootRelease = resolve;
      });
    }
  }

  runReadOnlyCypher(query: string, signal?: AbortSignal): Promise<unknown> {
    return new Promise<unknown>((resolve) => {
      this.pendingCypher.push({ query, signal, resolve });
    });
  }

  subscribeProgress(_cb: (ev: ProgressEvent) => void): () => void {
    return () => {};
  }
}

interface PendingProgressAsk {
  prompt: string;
  opts: { brainTier: 'silly' | 'plus'; sessionSettings: SessionSettings; onToken?: (chunk: string) => void };
  signal?: AbortSignal;
  onProgress: (progress: { phase: string; turn?: EngineTurnResult }) => void;
  resolve: (result: EngineTurnResult) => void;
}

/** Port exposing only the optional Worker-side progress capability. */
class ProgressEngine extends ControllableEngine {
  readonly pendingProgressAsk: PendingProgressAsk[] = [];
  askNaturalLanguageCalls = 0;

  override async askNaturalLanguage(): Promise<EngineTurnResult> {
    this.askNaturalLanguageCalls += 1;
    throw new Error('askNaturalLanguage must not be used when the progress capability exists.');
  }

  askNaturalLanguageWithProgress(
    prompt: string,
    opts: { brainTier: 'silly' | 'plus'; sessionSettings: SessionSettings; onToken?: (chunk: string) => void },
    signal: AbortSignal | undefined,
    onProgress: (progress: { phase: string; turn?: EngineTurnResult }) => void
  ): Promise<EngineTurnResult> {
    return new Promise<EngineTurnResult>((resolve) => {
      this.pendingProgressAsk.push({ prompt, opts, signal, onProgress, resolve });
    });
  }
}

/** Adds the optional app-local overview capability to the controllable port. */
class OverviewEngine extends ControllableEngine {
  overviewCalls = 0;
  overviewFails = false;

  async getMemoryOverview(): Promise<MemoryOverview> {
    this.overviewCalls += 1;
    if (this.overviewFails) throw new Error('overview unavailable');
    return FIXED_OVERVIEW;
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

/** MEMORY is loaded only through the explicit manual action; queries are gated until then. */
async function loadMemory(result: { current: ReturnType<typeof useSession> }): Promise<void> {
  await act(async () => {
    await result.current.bootMemory();
  });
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
    await loadMemory(result);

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
    await loadMemory(result);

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

  it('clearTurn resets the GUI turn, active path and prompt echo', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    await act(async () => {
      await result.current.bootMemory();
    });
    act(() => {
      void result.current.solve();
    });
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(effectiveQuery()));
    });
    act(() => result.current.selectPath('path-2'));
    expect(result.current.turn?.kind).toBe('solved');

    act(() => result.current.clearTurn());

    expect(result.current.turn).toBeNull();
    expect(result.current.activePathId).toBeNull();
    expect(result.current.lastPrompt).toBeNull();
    expect(result.current.status).toBe('idle');
  });

  it('discards a stale promise after abort', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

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

  it('discards a stale solve result when a newer solve supersedes it (immediate re-solve)', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    // First edit starts solve A…
    act(() => {
      void result.current.solve();
    });
    // …a second edit starts solve B with no debounce; B must cancel A.
    act(() => {
      void result.current.solve({
        ...result.current.draft,
        constraints: { ...result.current.draft.constraints, maxHops: 2 },
      });
    });
    expect(engine.pending).toHaveLength(2);
    expect(engine.pending[0]!.signal?.aborted).toBe(true);
    expect(engine.pending[1]!.signal?.aborted).toBe(false);

    // The late resolution of the superseded solve A is discarded entirely.
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(effectiveQuery({ allowMirrorHerb: true })));
    });
    expect(result.current.turn).toBeNull();
    expect(result.current.draft.constraints.maxHops).toBe(2);

    await act(async () => {
      engine.pending[1]!.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.turn?.kind).toBe('solved');
    expect(result.current.status).toBe('idle');
  });

  it('abortCypher cancels only the Cypher request, never an in-flight structured solve', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.solve();
    });
    act(() => {
      void result.current.runCypher('MATCH (n:Nature) RETURN n');
    });
    expect(engine.pending).toHaveLength(1);
    expect(engine.pendingCypher).toHaveLength(1);

    act(() => result.current.abortCypher());
    expect(engine.pendingCypher[0]!.signal?.aborted).toBe(true);
    expect(engine.pending[0]!.signal?.aborted).toBe(false);

    // The unrelated solve still completes normally and is not discarded.
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.turn?.kind).toBe('solved');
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
    await loadMemory(result);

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

  it('refuses solve, ASK, examples, graph actions and Cypher while MEMORY is ejected, without touching the engine', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    await act(async () => {
      await result.current.solve();
    });
    await act(async () => {
      await result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    act(() => result.current.runExample('Show a breeding route for Dragon Dance on Gengar.', effectiveQuery()));
    act(() => result.current.applyAction({ type: 'EXCLUDE_ENTITY', familyBaseSlug: 'squirtle' }));

    let cypherError: unknown = null;
    await act(async () => {
      try {
        await result.current.runCypher('MATCH (n:Nature) RETURN n');
      } catch (error) {
        cypherError = error;
      }
    });

    expect(engine.pending).toHaveLength(0);
    expect(engine.pendingAsk).toHaveLength(0);
    expect(engine.pendingCypher).toHaveLength(0);
    expect(result.current.lastError).toBe(MEMORY_GATE_MESSAGE);
    expect((cypherError as Error).message).toBe(MEMORY_GATE_MESSAGE);
    expect(result.current.turn).toBeNull();
  });

  it('marks MEMORY ready only on a successful manual boot; a failed boot stays ejected', async () => {
    const failing = new ControllableEngine();
    failing.bootMemory = async () => {
      throw new Error('seed download failed');
    };
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(failing) });
    await act(async () => {
      await result.current.bootMemory();
    });
    expect(result.current.memAReady).toBe(false);
    expect(result.current.lastError).toBe('seed download failed');
  });

  it('loads the Egg Group overview after a manual boot and clears it on cache clear', async () => {
    const engine = new OverviewEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    expect(result.current.memoryOverview).toBeNull();

    await loadMemory(result);
    expect(engine.overviewCalls).toBe(1);
    expect(result.current.memoryOverview).toEqual(FIXED_OVERVIEW);

    await act(async () => {
      await result.current.clearAllCache();
    });
    expect(result.current.memAReady).toBe(false);
    expect(result.current.memoryOverview).toBeNull();
  });

  it('an overview read failure never ejects MEMORY', async () => {
    const engine = new OverviewEngine();
    engine.overviewFails = true;
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    await loadMemory(result);
    expect(result.current.memAReady).toBe(true);
    expect(result.current.memoryOverview).toBeNull();
  });

  it('ASK clears the previous result and active path at start; abort keeps the cleared state', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.solve();
    });
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(effectiveQuery()));
    });
    act(() => result.current.selectPath('path-1'));
    expect(result.current.turn?.kind).toBe('solved');

    act(() => {
      void result.current.ask('how do I breed squirtle?', { brainTier: 'plus' });
    });
    expect(result.current.turn).toBeNull();
    expect(result.current.activePathId).toBeNull();

    act(() => result.current.abort());
    expect(result.current.turn).toBeNull();
    expect(result.current.status).toBe('idle');
  });

  it('bootMemory marks MEM-A ready without any structured solve or settings change', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    expect(result.current.memAReady).toBe(false);
    await act(async () => {
      await result.current.bootMemory();
    });

    expect(engine.bootMemoryCalls).toBe(1);
    expect(result.current.memAReady).toBe(true);
    expect(engine.pending).toHaveLength(0);
    expect(engine.pendingAsk).toHaveLength(0);
    expect(result.current.turn).toBeNull();
    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBeNull();
  });

  it('treats a port without the boot capability as ready after the explicit action', async () => {
    // Minimal generic BreederEnginePort (no bootMemory capability at all).
    const bare: BreederEnginePort = {
      getTerminalSchema: () => [],
      getPresets: () => [],
      searchCatalog: async () => [],
      solveStructured: () => new Promise(() => {}),
      askNaturalLanguage: () => new Promise(() => {}),
      runReadOnlyCypher: async () => undefined,
      subscribeProgress: () => () => {},
    };
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(bare) });

    await act(async () => {
      await result.current.bootMemory();
    });
    expect(result.current.memAReady).toBe(true);
  });

  it('a memory boot resolving after clearAllCache cannot re-mark MEM-A ready', async () => {
    const engine = new ControllableEngine();
    engine.holdBoot = true;
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    let booting!: Promise<void>;
    act(() => {
      booting = result.current.bootMemory();
    });

    await act(async () => {
      await result.current.clearAllCache();
    });
    await act(async () => {
      engine.releaseBoot();
      await booting;
    });

    expect(result.current.memAReady).toBe(false);
  });

  it('clearAllCache returns MEM-A to not-ready', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });

    await act(async () => {
      await result.current.bootMemory();
    });
    expect(result.current.memAReady).toBe(true);

    await act(async () => {
      await result.current.clearAllCache();
    });
    expect(result.current.memAReady).toBe(false);
  });

  it('runExample echoes the prompt and solves the structured IR without the Brain NL path', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    const ir: ActiveQueryDraft = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'raichu', move: 'fake-out' },
      constraints: { ...DEFAULT_SETTINGS, allowMirrorHerb: true, allowDitto: false, excludedFamilies: [] },
      overrides: { allowMirrorHerb: true, allowDitto: false },
    };
    act(() => result.current.runExample('How can I transfer Fake Out onto Raichu using Mirror Herb without Ditto?', ir));

    expect(result.current.lastPrompt).toBe('How can I transfer Fake Out onto Raichu using Mirror Herb without Ditto?');
    expect(engine.pendingAsk).toHaveLength(0);
    expect(engine.pending).toHaveLength(1);
    expect(engine.pending[0]!.query.overrides).toEqual({ allowMirrorHerb: true, allowDitto: false });
    expect(result.current.status).toBe('solving');

    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(ir));
    });
    expect(result.current.turn?.kind).toBe('solved');
    expect(result.current.lastPrompt).toBe('How can I transfer Fake Out onto Raichu using Mirror Herb without Ditto?');
    // SessionSettings stay untouched; the override lives on the query only.
    expect(result.current.settings).toEqual(DEFAULT_SETTINGS);
    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBeNull();
  });

  it('applies the intermediate result-ready turn before the ask promise resolves, keeping status solving', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    const pending = engine.pendingProgressAsk[0]!;
    expect(result.current.status).toBe('solving');
    expect(result.current.lastPrompt).toBe('mirror herb dragon dance on squirtle');
    expect(result.current.turnPhase).toBe('task-a');

    act(() => pending.onProgress({ phase: 'solving' }));
    expect(result.current.turnPhase).toBe('solving');

    const intermediate = solvedTurn(effectiveQuery({ allowMirrorHerb: true }));
    act(() => pending.onProgress({ phase: 'result-ready', turn: intermediate }));
    // Graph/Results already reflect the parsed IR and solver output…
    expect(result.current.turn?.kind).toBe('solved');
    expect(result.current.draft.overrides).toEqual({ allowMirrorHerb: true });
    // …while the turn is still busy until Task B prose completes.
    expect(result.current.status).toBe('solving');

    act(() => pending.onProgress({ phase: 'task-b' }));
    expect(result.current.turnPhase).toBe('task-b');

    const final = solvedTurn(effectiveQuery({ allowMirrorHerb: true }));
    await act(async () => {
      pending.resolve(final);
    });
    expect(result.current.status).toBe('idle');
    expect(result.current.turnPhase).toBe('idle');
    expect(result.current.turn?.kind).toBe('solved');
    expect(engine.askNaturalLanguageCalls).toBe(0);
  });

  it('abstain intermediate shows the static refusal immediately with no streaming state', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('what are dragonite base stats?', { brainTier: 'plus' });
    });
    const pending = engine.pendingProgressAsk[0]!;

    act(() => {
      pending.onProgress({
        phase: 'result-ready',
        turn: {
          kind: 'abstained',
          query: effectiveQuery(),
          reason: 'battle_stats',
          staticMessage: 'I do not calculate IVs, EVs, stats, or battle damage.',
          trace: {
            origin: 'brain',
            dslText: null,
            cypherQuery: null,
            activeOverrides: [],
            timingsMs: { llmTaskA: 1, compile: 0, db: 0, solve: 0 },
          },
        },
      });
    });
    expect(result.current.turn?.kind).toBe('abstained');

    await act(async () => {
      pending.resolve({
        kind: 'abstained',
        query: effectiveQuery(),
        reason: 'battle_stats',
        staticMessage: 'I do not calculate IVs, EVs, stats, or battle damage.',
        trace: {
          origin: 'brain',
          dslText: null,
          cypherQuery: null,
          activeOverrides: [],
          timingsMs: { llmTaskA: 1, compile: 0, db: 0, solve: 0 },
        },
      });
    });
    expect(result.current.status).toBe('idle');
    expect(result.current.turnPhase).toBe('idle');
  });

  it('discards progress from a superseded ask so it never overwrites a newer turn', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('first question', { brainTier: 'plus' });
    });
    act(() => {
      void result.current.ask('second question', { brainTier: 'plus' });
    });
    expect(engine.pendingProgressAsk).toHaveLength(2);
    const stale = engine.pendingProgressAsk[0]!;
    const fresh = engine.pendingProgressAsk[1]!;
    expect(stale.signal?.aborted).toBe(true);

    act(() => stale.onProgress({ phase: 'result-ready', turn: solvedTurn(effectiveQuery()) }));
    // The superseded request's intermediate result never lands.
    expect(result.current.turn).toBeNull();
    expect(result.current.lastPrompt).toBe('second question');
    expect(result.current.status).toBe('solving');

    await act(async () => {
      fresh.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.turn?.kind).toBe('solved');
    expect(result.current.status).toBe('idle');
    expect(result.current.turnPhase).toBe('idle');
  });

  it('abort clears the busy phase, keeps the echo and any valid solver result', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    const pending = engine.pendingProgressAsk[0]!;
    act(() => pending.onProgress({ phase: 'result-ready', turn: solvedTurn(effectiveQuery()) }));
    expect(result.current.turn?.kind).toBe('solved');

    act(() => result.current.abort());
    expect(result.current.status).toBe('idle');
    expect(result.current.turnPhase).toBe('idle');
    expect(result.current.lastPrompt).toBe('mirror herb dragon dance on squirtle');
    expect(result.current.turn?.kind).toBe('solved');

    await act(async () => {
      pending.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.turn?.kind).toBe('solved');
  });

  it('falls back to askNaturalLanguage for a generic BreederEnginePort without the capability', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    expect(engine.pendingAsk).toHaveLength(1);
    expect(result.current.status).toBe('solving');
    expect(result.current.lastPrompt).toBe('mirror herb dragon dance on squirtle');

    await act(async () => {
      engine.pendingAsk[0]!.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.status).toBe('idle');
    expect(result.current.turnPhase).toBe('idle');
    expect(engine.pendingAsk[0]!.opts.sessionSettings).toEqual(DEFAULT_SETTINGS);
  });

  it('graph presentation: ASK starts in overview, focuses the solved result on result-ready, and the final prose keeps the same request', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    const started = result.current.graphPresentation;
    expect(started.mode).toBe('overview');

    const pending = engine.pendingProgressAsk[0]!;
    act(() => pending.onProgress({ phase: 'result-ready', turn: solvedTurn(effectiveQuery()) }));
    const focused = result.current.graphPresentation;
    expect(focused).toEqual({ mode: 'focus', requestId: started.requestId });

    await act(async () => {
      pending.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.graphPresentation).toBe(focused);
  });

  it('graph presentation: an empty or abstained result stays in overview', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('gengar with dragon dance?', { brainTier: 'plus' });
    });
    const pending = engine.pendingProgressAsk[0]!;
    act(() =>
      pending.onProgress({
        phase: 'result-ready',
        turn: {
          kind: 'empty',
          query: effectiveQuery(),
          solve: {} as SolveResponse,
          graph: { nodes: [], edges: [], paths: [], activePathId: null },
          trace: { origin: 'brain', dslText: null, cypherQuery: null, activeOverrides: [], timingsMs: { compile: 0, db: 0, solve: 0 } },
        },
      })
    );
    expect(result.current.graphPresentation.mode).toBe('overview');

    await act(async () => {
      pending.resolve({
        kind: 'abstained',
        query: effectiveQuery(),
        reason: 'off_topic',
        staticMessage: 'Out of scope.',
        trace: { origin: 'brain', dslText: null, cypherQuery: null, activeOverrides: [], timingsMs: { compile: 0, db: 0, solve: 0 } },
      });
    });
    expect(result.current.graphPresentation.mode).toBe('overview');
  });

  it('graph presentation: abort after result-ready returns to overview but keeps the intermediate turn', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    act(() => engine.pendingProgressAsk[0]!.onProgress({ phase: 'result-ready', turn: solvedTurn(effectiveQuery()) }));
    expect(result.current.graphPresentation.mode).toBe('focus');

    act(() => result.current.abort());
    expect(result.current.turn?.kind).toBe('solved');
    expect(result.current.graphPresentation.mode).toBe('overview');
  });

  it('graph presentation: CLEAR invalidates the in-flight ask so a late result cannot repaint the cleared GUI', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('mirror herb dragon dance on squirtle', { brainTier: 'plus' });
    });
    const pending = engine.pendingProgressAsk[0]!;
    const before = result.current.graphPresentation.requestId;

    act(() => result.current.clearTurn());
    expect(pending.signal?.aborted).toBe(true);
    expect(result.current.graphPresentation).toEqual({ mode: 'overview', requestId: before + 1 });

    act(() => pending.onProgress({ phase: 'result-ready', turn: solvedTurn(effectiveQuery()) }));
    await act(async () => {
      pending.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.turn).toBeNull();
    expect(result.current.graphPresentation.mode).toBe('overview');
  });

  it('graph presentation: a superseded request never moves the newer request out of overview or focus', async () => {
    const engine = new ProgressEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.ask('first question', { brainTier: 'plus' });
    });
    act(() => {
      void result.current.ask('second question', { brainTier: 'plus' });
    });
    const stale = engine.pendingProgressAsk[0]!;
    const fresh = engine.pendingProgressAsk[1]!;
    const freshId = result.current.graphPresentation.requestId;

    act(() => stale.onProgress({ phase: 'result-ready', turn: solvedTurn(effectiveQuery()) }));
    expect(result.current.graphPresentation).toEqual({ mode: 'overview', requestId: freshId });

    act(() => fresh.onProgress({ phase: 'result-ready', turn: solvedTurn(effectiveQuery()) }));
    expect(result.current.graphPresentation).toEqual({ mode: 'focus', requestId: freshId });
  });

  it('graph presentation: selecting a route refocuses without re-running the solver; OVERVIEW keeps the turn', async () => {
    const engine = new ControllableEngine();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(engine) });
    await loadMemory(result);

    act(() => {
      void result.current.solve();
    });
    await act(async () => {
      engine.pending[0]!.resolve(solvedTurn(effectiveQuery()));
    });
    expect(result.current.graphPresentation.mode).toBe('focus');
    const solvesBefore = engine.pending.length;

    act(() => result.current.returnToOverview());
    expect(result.current.graphPresentation.mode).toBe('overview');
    expect(result.current.turn?.kind).toBe('solved');

    act(() => result.current.selectPath('path-2'));
    expect(result.current.graphPresentation.mode).toBe('focus');
    expect(result.current.activePathId).toBe('path-2');
    expect(engine.pending.length).toBe(solvesBefore);
  });
});
