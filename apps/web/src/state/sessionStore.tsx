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
  SESSION_SETTINGS_STORAGE_KEY,
  type SessionContextValue,
  type TurnStatus,
} from './session-contract';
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

  // Refs are the synchronous read path so an edit immediately followed by
  // solve() never observes stale React state.
  const settingsRef = useRef(settings);
  const draftRef = useRef(draft);
  const solveControllerRef = useRef<AbortController | null>(null);
  const cypherControllerRef = useRef<AbortController | null>(null);
  // Separate sequences: a Cypher query must never invalidate an in-flight solve (or vice versa).
  const solveRequestIdRef = useRef(0);
  const cypherRequestIdRef = useRef(0);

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

  const alignDraftToSettings = useCallback(
    (nextSettings: SessionSettings) => {
      invalidateRequests();
      commitDraft(draftFromSettings(nextSettings));
      setTurn(null);
      setActivePathId(null);
      setLastError(null);
      setStatus('idle');
    },
    [commitDraft, invalidateRequests]
  );

  const applyTurnResult = useCallback(
    (result: EngineTurnResult) => {
      setTurn(result);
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
        setStatus('idle');
      } else if (result.kind === 'abstained') {
        setActivePathId(null);
        setStatus('idle');
      } else {
        setLastError(result.message);
        setActivePathId(null);
        setStatus('error');
      }
    },
    [commitDraft]
  );

  const solve = useCallback(
    async (next?: ActiveQueryDraft): Promise<void> => {
      const requestId = ++solveRequestIdRef.current;
      solveControllerRef.current?.abort();
      const controller = new AbortController();
      solveControllerRef.current = controller;

      const target = next ?? draftRef.current;
      if (next) commitDraft(next);
      setStatus('solving');
      setLastError(null);

      try {
        const result = await resolvedEngine.solveStructured(target, settingsRef.current, controller.signal);
        if (requestId !== solveRequestIdRef.current || controller.signal.aborted) return;

        applyTurnResult(result);
      } catch (error) {
        if (requestId !== solveRequestIdRef.current || controller.signal.aborted) return;
        setLastError(error instanceof Error ? error.message : String(error));
        setStatus('error');
      }
    },
    [applyTurnResult, commitDraft, resolvedEngine]
  );

  const ask = useCallback(
    async (
      prompt: string,
      opts: { brainTier: 'silly' | 'plus'; onToken?: (chunk: string) => void }
    ): Promise<void> => {
      const requestId = ++solveRequestIdRef.current;
      solveControllerRef.current?.abort();
      const controller = new AbortController();
      solveControllerRef.current = controller;

      setStatus('solving');
      setLastError(null);

      try {
        const result = await resolvedEngine.askNaturalLanguage(
          prompt,
          {
            brainTier: opts.brainTier,
            // SessionSettings are read-only here; turn overrides live on the IR.
            sessionSettings: settingsRef.current,
            ...(opts.onToken ? { onToken: opts.onToken } : {}),
          },
          controller.signal
        );
        if (requestId !== solveRequestIdRef.current || controller.signal.aborted) return;
        applyTurnResult(result);
      } catch (error) {
        if (requestId !== solveRequestIdRef.current || controller.signal.aborted) return;
        setLastError(error instanceof Error ? error.message : String(error));
        setStatus('error');
      }
    },
    [applyTurnResult, resolvedEngine]
  );

  const runCypher = useCallback(
    async (query: string): Promise<unknown> => {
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
  }, [invalidateRequests]);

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

  const applyAction = useCallback(
    (action: GraphAction) => {
      // SELECT_PATH is a pure view change; INSPECT is owned by the UI popover.
      if (action.type === 'SELECT_PATH') {
        setActivePathId(action.pathId);
        return;
      }
      if (action.type === 'INSPECT') return;

      const next = applyGraphAction(draftRef.current, action, settingsRef.current);
      commitDraft(next);
      void solve(next);
    },
    [commitDraft, solve]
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

  const selectPath = useCallback((pathId: string) => setActivePathId(pathId), []);

  const dismissError = useCallback(() => {
    setLastError(null);
    setStatus((current) => (current === 'error' ? 'idle' : current));
  }, []);

  const clearAllCache = useCallback(async (): Promise<void> => {
    const withCache = resolvedEngine as Partial<WebEnginePort>;
    if (typeof withCache.clearAllCache === 'function') await withCache.clearAllCache();
  }, [resolvedEngine]);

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
      runCypher,
      abort,
      selectPath,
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
      runCypher,
      abort,
      selectPath,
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
