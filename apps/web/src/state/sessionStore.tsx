import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_SETTINGS,
  applyGraphAction,
  type ActiveQueryDraft,
  type BreederEnginePort,
  type EngineTurnResult,
  type GraphAction,
  type SessionSettings,
} from '@pokebreeder/core';
import {
  MEMORY_GATE_MESSAGE,
  SESSION_SETTINGS_STORAGE_KEY,
  type GraphPresentation,
  type SessionContextValue,
  type TurnPhase,
  type TurnStatus,
} from './session-contract';
import type { BrainAskProgress, BrainAskProgressListener } from '../engine/workerBreederEngine';
import type { MemoryOverview } from '../engine/memory-overview';
import { probeBootCapabilities } from '../infra/boot-capabilities';
import { createMockBrainProfile, createWebEngine, type WebEnginePort } from '../infra/create-web-engine';

const SessionContext = createContext<SessionContextValue | null>(null);

export interface SessionProviderProps {
  children: ReactNode;
  /** Injected engine (tests); production falls back to createWebEngine(). */
  engine?: BreederEnginePort;
  /** Optional test seed; when supplied the provider skips the localStorage read. */
  settingsSeed?: SessionSettings;
}

function draftFromSettings(settings: SessionSettings): ActiveQueryDraft {
  return {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    entities: {},
    constraints: {
      allowMirrorHerb: settings.allowMirrorHerb,
      allowDitto: settings.allowDitto,
      forbidTrade: settings.forbidTrade,
      forbidEvoItems: settings.forbidEvoItems,
      maxHops: settings.maxHops,
      excludedFamilies: [],
    },
    overrides: {},
  };
}

function isSessionSettings(value: unknown): value is SessionSettings {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.allowMirrorHerb === 'boolean' &&
    typeof candidate.allowDitto === 'boolean' &&
    typeof candidate.forbidTrade === 'boolean' &&
    typeof candidate.forbidEvoItems === 'boolean' &&
    (candidate.maxHops === 1 || candidate.maxHops === 2 || candidate.maxHops === 3)
  );
}

/** One-time, validated read. Corrupt or partial payloads fall back to core defaults. */
function readStoredSettings(): SessionSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS };
    const raw = localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY);
    if (raw === null) return { ...DEFAULT_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    return isSessionSettings(parsed) ? { ...parsed } : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** The ONLY writer of `pokebreeder_session_settings`. */
function persistSettings(next: SessionSettings): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SESSION_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Private-browsing / quota failures must not crash the store.
  }
}

export function SessionProvider({ children, engine, settingsSeed }: SessionProviderProps) {
  const resolvedEngine = useMemo(() => engine ?? createWebEngine(), [engine]);

  const [settings, setSettingsState] = useState<SessionSettings>(() =>
    settingsSeed ? { ...settingsSeed } : readStoredSettings()
  );
  const [draft, setDraftState] = useState<ActiveQueryDraft>(() => draftFromSettings(settings));
  const [turn, setTurn] = useState<EngineTurnResult | null>(null);
  const [status, setStatus] = useState<TurnStatus>('idle');
  const [activePathId, setActivePathId] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastPrompt, setLastPrompt] = useState<string | null>(null);
  const [turnPhase, setTurnPhase] = useState<TurnPhase>('idle');
  const [memAReady, setMemAReady] = useState(false);
  const [memoryOverview, setMemoryOverview] = useState<MemoryOverview | null>(null);
  const [graphPresentation, setGraphPresentation] = useState<GraphPresentation>({ mode: 'overview', requestId: 0 });

  // Refs are the synchronous read path so an edit immediately followed by
  // solve() never observes stale React state.
  const settingsRef = useRef(settings);
  const draftRef = useRef(draft);
  /** Mirrors memAReady for the gate: every query path checks it before the engine. */
  const memReadyRef = useRef(false);
  const solveControllerRef = useRef<AbortController | null>(null);
  const cypherControllerRef = useRef<AbortController | null>(null);
  // Separate sequences: a Cypher query must never invalidate an in-flight solve (or vice versa).
  const solveRequestIdRef = useRef(0);
  const cypherRequestIdRef = useRef(0);
  /** Invalidates an in-flight memory boot when the cache is cleared. */
  const memGenerationRef = useRef(0);

  const commitSettings = useCallback((next: SessionSettings) => {
    settingsRef.current = next;
    setSettingsState(next);
  }, []);

  const commitDraft = useCallback((next: ActiveQueryDraft) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const invalidateRequests = useCallback(() => {
    solveRequestIdRef.current += 1;
    cypherRequestIdRef.current += 1;
    solveControllerRef.current?.abort();
    cypherControllerRef.current?.abort();
    solveControllerRef.current = null;
    cypherControllerRef.current = null;
  }, []);

  /** Graph presentation keyed by request identity; a no-op when already applied. */
  const presentGraph = useCallback((mode: GraphPresentation['mode'], requestId: number) => {
    setGraphPresentation((prev) => (prev.mode === mode && prev.requestId === requestId ? prev : { mode, requestId }));
  }, []);

  const alignDraftToSettings = useCallback(
    (nextSettings: SessionSettings) => {
      invalidateRequests();
      commitDraft(draftFromSettings(nextSettings));
      setTurn(null);
      setActivePathId(null);
      setLastError(null);
      setStatus('idle');
      setTurnPhase('idle');
      presentGraph('overview', solveRequestIdRef.current);
    },
    [commitDraft, invalidateRequests, presentGraph]
  );

  /** Draft hydration shared by final and intermediate (result-ready) turns. */
  const hydrateTurn = useCallback(
    (result: EngineTurnResult) => {
      if (result.kind === 'solved' || result.kind === 'empty') {
        // Hydrate from the effective IR: intent / entities / overrides are
        // owned by the result, never re-merged from stored settings.
        const effective = result.query;
        commitDraft({
          schemaVersion: 'ir-v1',
          intent: effective.intent,
          entities: { ...effective.entities },
          constraints: {
            ...effective.constraints,
            excludedFamilies: [...effective.constraints.excludedFamilies],
          },
          overrides: { ...effective.overrides },
          ...(effective.abstainReason ? { abstainReason: effective.abstainReason } : {}),
        });
        setActivePathId(result.graph.activePathId ?? null);
      } else if (result.kind === 'abstained') {
        setActivePathId(null);
      } else {
        setLastError(result.message);
        setActivePathId(null);
      }
    },
    [commitDraft]
  );

  const applyTurnResult = useCallback(
    (result: EngineTurnResult, requestId: number) => {
      setTurn(result);
      hydrateTurn(result);
      if (result.kind === 'error') setStatus('error');
      else setStatus('idle');
      setTurnPhase('idle');
      presentGraph(result.kind === 'solved' ? 'focus' : 'overview', requestId);
    },
    [hydrateTurn, presentGraph]
  );

  /** Refuses a query while MEMORY is ejected; the engine is never reached. */
  const memoryGate = useCallback((): boolean => {
    if (memReadyRef.current) return true;
    setLastError(MEMORY_GATE_MESSAGE);
    return false;
  }, []);

  const solve = useCallback(
    async (next?: ActiveQueryDraft): Promise<void> => {
      if (!memoryGate()) return;
      const requestId = ++solveRequestIdRef.current;
      solveControllerRef.current?.abort();
      const controller = new AbortController();
      solveControllerRef.current = controller;

      const target = next ?? draftRef.current;
      if (next) commitDraft(next);
      setStatus('solving');
      setLastError(null);
      presentGraph('overview', requestId);

      try {
        const result = await resolvedEngine.solveStructured(target, settingsRef.current, controller.signal);
        if (requestId !== solveRequestIdRef.current || controller.signal.aborted) return;

        applyTurnResult(result, requestId);
      } catch (error) {
        if (requestId !== solveRequestIdRef.current || controller.signal.aborted) return;
        setLastError(error instanceof Error ? error.message : String(error));
        setStatus('error');
      }
    },
    [applyTurnResult, commitDraft, memoryGate, presentGraph, resolvedEngine]
  );

  const ask = useCallback(
    async (
      prompt: string,
      opts: { brainTier: 'silly' | 'plus'; onToken?: (chunk: string) => void }
    ): Promise<void> => {
      if (!memoryGate()) return;
      const requestId = ++solveRequestIdRef.current;
      solveControllerRef.current?.abort();
      const controller = new AbortController();
      solveControllerRef.current = controller;
      // A superseded/aborted request must never apply its progress or result.
      const live = (): boolean => requestId === solveRequestIdRef.current && !controller.signal.aborted;

      // Optimistic echo: the submitted prompt is visible in the CLI immediately.
      // The previous result and active path are cleared so the GUI shows the
      // MEMORY overview until this turn's solver result is ready.
      setLastPrompt(prompt);
      setTurn(null);
      setActivePathId(null);
      setStatus('solving');
      setLastError(null);
      setTurnPhase('task-a');
      presentGraph('overview', requestId);

      const onProgress = (progress: BrainAskProgress): void => {
        if (!live()) return;
        switch (progress.phase) {
          case 'task-a':
            setTurnPhase('task-a');
            break;
          case 'solving':
            setTurnPhase('solving');
            break;
          case 'result-ready':
            // Early GUI refresh: Graph/Results reflect the parsed IR and solver
            // output while the turn status stays `solving` until Task B ends.
            if (progress.turn) {
              if (progress.turn.kind === 'abstained') {
                // Static refusal appears immediately; no streaming state.
                setTurn(progress.turn);
                setTurnPhase('idle');
                presentGraph('overview', requestId);
              } else if (progress.turn.kind === 'solved' || progress.turn.kind === 'empty') {
                setTurn(progress.turn);
                hydrateTurn(progress.turn);
                presentGraph(progress.turn.kind === 'solved' ? 'focus' : 'overview', requestId);
              }
            }
            break;
          case 'task-b':
            setTurnPhase('task-b');
            break;
        }
      };

      try {
        let result: EngineTurnResult;
        const withProgress = resolvedEngine as {
          askNaturalLanguageWithProgress?: (
            prompt: string,
            opts: { brainTier: 'silly' | 'plus'; sessionSettings: SessionSettings; onToken?: (chunk: string) => void },
            signal: AbortSignal | undefined,
            onProgress?: BrainAskProgressListener
          ) => Promise<EngineTurnResult>;
        };
        if (typeof withProgress.askNaturalLanguageWithProgress === 'function') {
          result = await withProgress.askNaturalLanguageWithProgress(
            prompt,
            {
              brainTier: opts.brainTier,
              // SessionSettings are read-only here; turn overrides live on the IR.
              sessionSettings: settingsRef.current,
              ...(opts.onToken ? { onToken: opts.onToken } : {}),
            },
            controller.signal,
            onProgress
          );
        } else {
          // Generic BreederEnginePort fallback: no progress seam, same contract.
          result = await resolvedEngine.askNaturalLanguage(
            prompt,
            {
              brainTier: opts.brainTier,
              sessionSettings: settingsRef.current,
              ...(opts.onToken ? { onToken: opts.onToken } : {}),
            },
            controller.signal
          );
        }
        if (!live()) return;
        applyTurnResult(result, requestId);
      } catch (error) {
        if (!live()) return;
        setLastError(error instanceof Error ? error.message : String(error));
        setStatus('error');
        setTurnPhase('idle');
      }
    },
    [applyTurnResult, hydrateTurn, memoryGate, presentGraph, resolvedEngine]
  );

  const runExample = useCallback(
    (prompt: string, ir: ActiveQueryDraft) => {
      // Honest example path: deterministic structured solve, never the Brain
      // NL path. The prompt is echoed in the CLI; per-turn overrides stay on
      // the IR and SessionSettings are untouched.
      if (!memoryGate()) return;
      setLastPrompt(prompt);
      void solve(ir);
    },
    [memoryGate, solve]
  );

  const setMemoryReady = useCallback((ready: boolean) => {
    memReadyRef.current = ready;
    setMemAReady(ready);
  }, []);

  const bootMemory = useCallback(async (): Promise<void> => {
    const withBoot = resolvedEngine as Partial<WebEnginePort>;
    const generation = memGenerationRef.current;
    try {
      if (typeof withBoot.bootMemory === 'function') await withBoot.bootMemory();
      if (generation !== memGenerationRef.current) return;
      // Ports without the capability (mock-style in-memory engines) are ready
      // immediately after the explicit user action.
      setMemoryReady(true);
    } catch (error) {
      if (generation !== memGenerationRef.current) return;
      setLastError(error instanceof Error ? error.message : String(error));
      setMemoryReady(false);
      setMemoryOverview(null);
      return;
    }
    // Overview is a best-effort read: its failure never ejects MEMORY.
    if (typeof withBoot.getMemoryOverview === 'function') {
      try {
        const overview = await withBoot.getMemoryOverview();
        if (generation === memGenerationRef.current && memReadyRef.current) setMemoryOverview(overview);
      } catch {
        if (generation === memGenerationRef.current) setMemoryOverview(null);
      }
    }
  }, [resolvedEngine, setMemoryReady]);

  /** CLEAR in the CLI also invalidates the active solve and resets the GUI turn/path/echo. */
  const clearTurn = useCallback(() => {
    solveRequestIdRef.current += 1;
    solveControllerRef.current?.abort();
    solveControllerRef.current = null;
    setTurn(null);
    setActivePathId(null);
    setLastPrompt(null);
    setTurnPhase('idle');
    setLastError(null);
    setStatus('idle');
    presentGraph('overview', solveRequestIdRef.current);
  }, [presentGraph]);

  const runCypher = useCallback(
    async (query: string): Promise<unknown> => {
      if (!memReadyRef.current) throw new Error(MEMORY_GATE_MESSAGE);
      const requestId = ++cypherRequestIdRef.current;
      cypherControllerRef.current?.abort();
      const controller = new AbortController();
      cypherControllerRef.current = controller;

      try {
        const result = await resolvedEngine.runReadOnlyCypher(query, controller.signal);
        if (requestId !== cypherRequestIdRef.current || controller.signal.aborted) return undefined;
        setLastError(null);
        return result;
      } catch (error) {
        if (requestId !== cypherRequestIdRef.current || controller.signal.aborted) return undefined;
        const message = error instanceof Error ? error.message : String(error);
        setLastError(message);
        setStatus('error');
        // Callers (Cypher Console) render the guard rejection inline; rethrow so the
        // promise contract matches BreederEnginePort.runReadOnlyCypher.
        throw error instanceof Error ? error : new Error(message);
      }
    },
    [resolvedEngine]
  );

  const abort = useCallback(() => {
    invalidateRequests();
    setStatus((current) => (current === 'solving' ? 'idle' : current));
    // Clear the busy phase; keep any valid solver result and the prompt echo.
    setTurnPhase('idle');
    // The retained result stays readable, but the graph returns to the overview.
    presentGraph('overview', solveRequestIdRef.current);
  }, [invalidateRequests, presentGraph]);

  // Scoped stop for the Cypher Console: touches only the Cypher sequence so an
  // unrelated in-flight solve keeps its request id, controller and result.
  const abortCypher = useCallback(() => {
    cypherRequestIdRef.current += 1;
    cypherControllerRef.current?.abort();
    cypherControllerRef.current = null;
  }, []);

  const updateDraft = useCallback(
    (patch: Partial<ActiveQueryDraft>) => commitDraft({ ...draftRef.current, ...patch }),
    [commitDraft]
  );

  const updateEntities = useCallback(
    (patch: Partial<ActiveQueryDraft['entities']>) =>
      commitDraft({ ...draftRef.current, entities: { ...draftRef.current.entities, ...patch } }),
    [commitDraft]
  );

  const updateConstraints = useCallback(
    (patch: Partial<ActiveQueryDraft['constraints']>) =>
      commitDraft({ ...draftRef.current, constraints: { ...draftRef.current.constraints, ...patch } }),
    [commitDraft]
  );

  const replaceDraft = useCallback((next: ActiveQueryDraft) => commitDraft(next), [commitDraft]);

  const selectPath = useCallback(
    (pathId: string) => {
      setActivePathId(pathId);
      presentGraph('focus', solveRequestIdRef.current);
    },
    [presentGraph]
  );

  const applyAction = useCallback(
    (action: GraphAction) => {
      // SELECT_PATH is a pure view change; INSPECT is owned by the UI popover.
      if (action.type === 'SELECT_PATH') {
        selectPath(action.pathId);
        return;
      }
      if (action.type === 'INSPECT') return;

      const next = applyGraphAction(draftRef.current, action, settingsRef.current);
      commitDraft(next);
      void solve(next);
    },
    [commitDraft, selectPath, solve]
  );

  const resetDraftToSettings = useCallback(
    () => alignDraftToSettings(settingsRef.current),
    [alignDraftToSettings]
  );

  const saveSettings = useCallback(
    (next: SessionSettings) => {
      persistSettings(next);
      commitSettings({ ...next });
      alignDraftToSettings(settingsRef.current);
    },
    [alignDraftToSettings, commitSettings]
  );

  const resetSettings = useCallback(() => {
    const next = { ...DEFAULT_SETTINGS };
    persistSettings(next);
    commitSettings(next);
    alignDraftToSettings(next);
  }, [alignDraftToSettings, commitSettings]);

  const returnToOverview = useCallback(() => {
    setGraphPresentation((prev) => (prev.mode === 'overview' ? prev : { mode: 'overview', requestId: prev.requestId }));
  }, []);

  const dismissError = useCallback(() => {
    setLastError(null);
    setStatus((current) => (current === 'error' ? 'idle' : current));
  }, []);

  const clearAllCache = useCallback(async (): Promise<void> => {
    // Invalidate any in-flight memory boot before awaiting the clear.
    memGenerationRef.current += 1;
    const withCache = resolvedEngine as Partial<WebEnginePort>;
    if (typeof withCache.clearAllCache === 'function') await withCache.clearAllCache();
    // Clearing the cache ejects the seeded memory: MEMORY is not ready again.
    setMemoryReady(false);
    setMemoryOverview(null);
  }, [resolvedEngine, setMemoryReady]);

  const capabilities = useMemo(() => {
    const withCaps = resolvedEngine as Partial<WebEnginePort>;
    return typeof withCaps.getCapabilities === 'function'
      ? withCaps.getCapabilities()
      : probeBootCapabilities();
  }, [resolvedEngine]);

  const brainProfile = useMemo(() => {
    const withProfile = resolvedEngine as Partial<WebEnginePort>;
    return typeof withProfile.getBrainProfile === 'function'
      ? withProfile.getBrainProfile()
      : createMockBrainProfile(capabilities.safeGuard);
  }, [capabilities.safeGuard, resolvedEngine]);

  const value = useMemo<SessionContextValue>(
    () => ({
      settings,
      draft,
      turn,
      status,
      activePathId,
      lastError,
      lastPrompt,
      turnPhase,
      memAReady,
      memoryOverview,
      graphPresentation,
      engine: resolvedEngine,
      capabilities,
      brainProfile,
      updateDraft,
      updateEntities,
      updateConstraints,
      replaceDraft,
      applyAction,
      resetDraftToSettings,
      saveSettings,
      resetSettings,
      solve,
      ask,
      runExample,
      bootMemory,
      runCypher,
      clearTurn,
      abort,
      abortCypher,
      selectPath,
      returnToOverview,
      dismissError,
      clearAllCache,
    }),
    [
      capabilities,
      brainProfile,
      resolvedEngine,
      settings,
      draft,
      turn,
      status,
      activePathId,
      lastError,
      lastPrompt,
      turnPhase,
      memAReady,
      memoryOverview,
      graphPresentation,
      updateDraft,
      updateEntities,
      updateConstraints,
      replaceDraft,
      applyAction,
      resetDraftToSettings,
      saveSettings,
      resetSettings,
      solve,
      ask,
      runExample,
      bootMemory,
      runCypher,
      clearTurn,
      abort,
      abortCypher,
      selectPath,
      returnToOverview,
      dismissError,
      clearAllCache,
    ]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside a SessionProvider.');
  return value;
}
