import { useCallback, useEffect, useRef, useState } from 'react';

import type { ProgressEvent } from '@pokebreeder/core';

import { MobileGuard } from '../components/guards/MobileGuard';
import { markCrashed, markLoading, markReady, resolveCrashSentinel } from '../infra/crashSentinel';
import { InfraError } from '../infra/errors';
import { loadManifest, type Manifest } from '../infra/manifest';
import { readSeedCacheState } from '../infra/opfsStreamer';
import { preflightBrain, preflightEyes, probeBootCapabilities } from '../infra/preflight';
import { blacklistGpu, probeWebGpu, WEBGPU_WATCHDOG_MS } from '../infra/webgpuGuard';
import { headAsset } from '../infra/r2Client';
import { releaseStorageLock } from '../infra/storageGuard';
import { resolveDeviceTier, resolveThreadCount } from '../infra/tiering';
import type { BootCapabilities, BrainExecutionProfile, EyesPreflightResult } from '../infra/types';
import type { MainToWorker, WorkerToMain } from '../infra/workers/relate-protocol';
import type { BrainWorkerToMain, MainToBrainWorker } from '../infra/workers/wllama.protocol';

/**
 * ?diag=1 Eyes harness (B07a1 D5). Exposes the platform metrics and controls
 * consumed by the LOCAL-TEST-LAB Playwright chaos suite. Brain controls are
 * added by B07a2.
 */

/** Bounded fallback before `terminate()` when the worker never acknowledges abort/close. */
export const UNMOUNT_ACK_TIMEOUT_MS = 5_000;

export function DiagHarness() {
  const params = new URLSearchParams(window.location.search);
  const r2BaseUrl = import.meta.env.VITE_R2_PUBLIC_URL ?? '';
  const forceSeedMismatch = params.get('force_seed_mismatch') === '1';
  const stagingManifestUrl =
    params.get('q3_preview') === '1' && r2BaseUrl ? `${r2BaseUrl.replace(/\/+$/, '')}/staging/manifest-staging.json` : undefined;

  const [caps, setCaps] = useState<BootCapabilities | null>(null);
  const [eyes, setEyes] = useState<EyesPreflightResult | null>(null);
  const [storageMode, setStorageMode] = useState<'opfs' | 'in-memory'>('in-memory');
  /** Ref mirror of `storageMode` so message handlers never go stale. */
  const storageModeRef = useRef<'opfs' | 'in-memory'>('in-memory');
  const [r2Status, setR2Status] = useState('probing');
  const [eyesStatus, setEyesStatus] = useState('booting');
  const [hydrated, setHydrated] = useState<boolean | null>(null);
  const [cacheHit, setCacheHit] = useState<boolean | null>(null);
  const [seedStatus, setSeedStatus] = useState('idle');
  const [seedHash, setSeedHash] = useState<string | null>(null);
  const [resumedFrom, setResumedFrom] = useState<number | null>(null);
  const [heartbeatMs, setHeartbeatMs] = useState<string>('…');
  const [orphans, setOrphans] = useState<number | 'unknown' | null>(null);
  const [rows, setRows] = useState<unknown[] | null>(null);
  const [pokemonCount, setPokemonCount] = useState<string>('…');
  const [log, setLog] = useState<string[]>([]);

  const [brainStatus, setBrainStatus] = useState<string>('idle');
  const [brainProfile, setBrainProfile] = useState<BrainExecutionProfile | null>(null);
  const [brainCrashBlocked, setBrainCrashBlocked] = useState<boolean>(false);
  const [brainProgress, setBrainProgress] = useState<string>('…');
  const [webgpuStatus, setWebgpuStatus] = useState<string>('probing');
  const [backend, setBackend] = useState<string>('…');
  const brainWorkerRef = useRef<Worker | null>(null);
  const brainAbortedRef = useRef(false);
  const brainModeRef = useRef<'load' | 'download' | null>(null);
  /** R2-B07a2-4: one automatic CPU-WASM recovery after a WebGPU watchdog abort. */
  const watchdogRecoveredRef = useRef(false);
  const lastBrainDownloadRef = useRef<{
    modelUrl: string;
    filename: string;
    sizeBytes: number;
    sha256: string;
    config: { n_ctx: number; n_batch: number; n_threads: number; kvCacheType: 'f16' | 'q8_0' };
  } | null>(null);

  const append = useCallback((line: string) => setLog((prev) => [...prev.slice(-29), line]), []);
  const workerRef = useRef<Worker | null>(null);
  const manifestRef = useRef<Manifest | null>(null);
  /** Per-boot cancellation token (R2-B07a1-5): StrictMode runs setup → cleanup → setup on the same instance, so a shared boolean cannot tell two runs apart. */
  const bootRunRef = useRef<{ cancelled: boolean } | null>(null);
  const abortedRef = useRef(false);
  const queryIdRef = useRef(0);
  const lastProgressRef = useRef(0);

  const updateStorageMode = useCallback((mode: 'opfs' | 'in-memory') => {
    storageModeRef.current = mode;
    setStorageMode(mode);
  }, []);

  /**
   * R2-B07a1-4: one post-acknowledgement read replaces the old 10 s blind
   * poll. `.part` is counted by existence, even at zero bytes, and any OPFS
   * read error surfaces as `unknown` instead of a false-pass `0`.
   */
  const reconcileOrphansAfterAbort = useCallback(async (): Promise<void> => {
    const filename = manifestRef.current?.database.seed.filename;
    if (!filename) {
      setOrphans(0);
      return;
    }
    try {
      const root = await navigator.storage.getDirectory();
      const state = await readSeedCacheState(root, filename);
      setOrphans(state.orphans + (state.partExists ? 1 : 0));
    } catch {
      setOrphans('unknown');
    }
  }, []);

  const onWorkerMessage = useCallback(
    (message: WorkerToMain) => {
      append(`worker:${message.type}`);
      if (message.type === 'progress') {
        const event: ProgressEvent = message.event;
        if (event.stage === 'seed_streaming' || event.stage === 'model_streaming') {
          const now = Date.now();
          if (lastProgressRef.current > 0) setHeartbeatMs(String(now - lastProgressRef.current));
          lastProgressRef.current = now;
          if (event.message?.startsWith('resumed at ')) setResumedFrom(Number(event.message.slice('resumed at '.length)));
          if (event.bytesTotal) {
            const label = event.message === 'hydrating' ? 'hydrating' : 'streaming';
            setSeedStatus(`${label} ${event.bytesLoaded ?? 0}/${event.bytesTotal}`);
          }
        } else if (event.stage === 'warming_up') {
          // R2-B07a1-6: long boot phases emit phase-labelled warming_up events
          // (wasm init, opfs open, verify, gunzip, hydrating…).
          setSeedStatus(event.message ?? 'hydrating');
        } else if (event.stage === 'error') {
          setSeedStatus(`error: ${event.message ?? 'unknown'}`);
        }
        return;
      }
      if (message.type === 'ready') {
        updateStorageMode(message.storageMode);
        setSeedHash(message.seedHash12);
        setHydrated(message.hydrated);
        setCacheHit(message.cacheHit);
        setEyesStatus(message.hydrated ? 'ready' : `${message.storageMode} (not hydrated)`);
        if (!abortedRef.current) setSeedStatus(message.hydrated ? 'ready' : 'not hydrated');
        return;
      }
      if (message.type === 'result') {
        const first = message.rows[0] as Record<string, unknown> | undefined;
        if (first && 'c' in first) setPokemonCount(String(first.c));
        else setRows(message.rows);
        setEyesStatus('ready');
        return;
      }
      if (message.type === 'error') {
        if (message.code === 'PAUSED') {
          setSeedStatus('paused');
          return;
        }
        setEyesStatus(`error: ${message.code}`);
        setSeedStatus(`error: ${message.code}`);
        append(`worker:error ${message.code} ${message.message}`);
        return;
      }
      if (message.type === 'trap') {
        setEyesStatus('WASM_TRAP');
        append(`worker:trap ${message.message}`);
        workerRef.current?.terminate();
        workerRef.current = null;
        return;
      }
      if (message.type === 'cleared') {
        setSeedStatus('cleared');
        setOrphans(0);
        setRows(null);
        return;
      }
      if (message.type === 'aborted') {
        // R2-B07a1-4: the abort is acknowledgement-driven — the worker posts
        // `aborted` after the in-flight boot unwound and removed the `.part`.
        setSeedStatus('aborted');
        if (storageModeRef.current === 'opfs') void reconcileOrphansAfterAbort();
        return;
      }
    },
    [append, reconcileOrphansAfterAbort],
  );

  const startWorker = useCallback(
    (mode: 'opfs' | 'in-memory', manifest: Manifest) => {
      workerRef.current?.terminate();
      const worker = new Worker(new URL('../infra/workers/relate.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<WorkerToMain>) => onWorkerMessage(event.data);
      worker.onerror = (event) => {
        setEyesStatus(`worker error: ${event.message}`);
        append(`worker:onerror ${event.message}`);
      };
      worker.onmessageerror = () => append('worker:messageerror');
      workerRef.current = worker;
      append('worker:created');
      const seed = manifest.database.seed;
      const boot: MainToWorker = {
        type: 'boot',
        storageMode: mode,
        seed: { url: seed.url, filename: seed.filename, sizeBytes: seed.sizeBytes, sha256: seed.sha256 },
        manifestSeedSha256: seed.sha256,
        uncompressedSizeBytes: seed.uncompressedSizeBytes,
        r2BaseUrl,
        forceSeedMismatch,
      };
      worker.postMessage(boot);
    },
    [append, forceSeedMismatch, onWorkerMessage, r2BaseUrl],
  );

  const boot = useCallback(async (run: { cancelled: boolean }) => {
    append(`boot r2=${r2BaseUrl || '(none)'}`);
    // R2-B07a2-3: resolve the Crash-Sentinel on boot from the window — a prior
    // 'loading' state is a Jetsam/LMK kill, it transitions to 'crashed' and
    // blocks auto-load until the user explicitly opts in.
    const sentinel = resolveCrashSentinel(window.sessionStorage);
    if (sentinel.previousCrash) {
      setBrainCrashBlocked(true);
      append('crash-sentinel: previous load crashed (Jetsam/LMK)');
    }
    const capabilities = await probeBootCapabilities();
    if (run.cancelled) return;
    setCaps(capabilities);
    void probeWebGpu().then((r) => {
      if (run.cancelled) return;
      setWebgpuStatus(r.status);
      setBackend(r.status === 'hardware' ? 'webgpu' : capabilities.hasWasmSimd ? 'wasm-simd' : 'wasm-compat');
    });
    const preflight = await preflightEyes(capabilities);
    if (run.cancelled) {
      releaseStorageLock();
      return;
    }
    setEyes(preflight);
    updateStorageMode(preflight.relateStorageMode);

    if (!r2BaseUrl) {
      setR2Status('NO_R2_URL');
      setEyesStatus(preflight.relateStorageMode);
      return;
    }

    try {
      const head = await headAsset(`${r2BaseUrl.replace(/\/+$/, '')}/manifest.json`);
      if (run.cancelled) {
        releaseStorageLock();
        return;
      }
      setR2Status(head.sizeBytes == null || !Number.isFinite(head.sizeBytes) ? 'OK' : `OK ${head.sizeBytes}`);
    } catch (err) {
      append(`head:error ${err instanceof Error ? err.message : String(err)}`);
      setR2Status(err instanceof InfraError ? err.code : 'R2_UNREACHABLE');
      setEyesStatus(preflight.relateStorageMode);
      return;
    }

    try {
      const manifest = await loadManifest(r2BaseUrl, { stagingManifestUrl });
      if (run.cancelled) {
        releaseStorageLock();
        return;
      }
      manifestRef.current = manifest;
      setSeedHash(manifest.database.seed.sha256.slice(0, 12));
      append('manifest:ok');
      startWorker(preflight.relateStorageMode, manifest);
    } catch (err) {
      append(`manifest:error ${String(err)}`);
      setR2Status(err instanceof InfraError ? err.code : 'MANIFEST_INVALID');
      setEyesStatus(preflight.relateStorageMode);
    }
  }, [append, r2BaseUrl, stagingManifestUrl, startWorker]);

  useEffect(() => {
    // R2-B07a1-5: StrictMode invokes setup → cleanup → setup on the same
    // instance. Mark any previous run cancelled and boot again with a fresh
    // per-run token so the second mount actually boots.
    if (bootRunRef.current) bootRunRef.current.cancelled = true;
    const run = { cancelled: false };
    bootRunRef.current = run;
    void boot(run);
    return () => {
      run.cancelled = true;
      if (bootRunRef.current === run) bootRunRef.current = null;
      const worker = workerRef.current;
      workerRef.current = null;
      brainWorkerRef.current?.terminate();
      brainWorkerRef.current = null;
      if (!worker) {
        releaseStorageLock();
        return;
      }
      // B07a1-M5 / R2-B07a1-9: abort first, then wait for the worker's
      // `aborted`/`closed` acknowledgement before terminating — terminating
      // mid-OPFS-write leaves a `.part` behind and tears down sync handles
      // under the storage lock. The bounded fallback is for a stuck worker.
      let released = false;
      const finish = (): void => {
        if (released) return;
        released = true;
        worker.terminate();
        releaseStorageLock();
      };
      worker.onmessage = (event: MessageEvent<WorkerToMain>) => {
        if (event.data.type === 'aborted') {
          worker.postMessage({ type: 'close' } satisfies MainToWorker);
          return;
        }
        if (event.data.type === 'closed') finish();
      };
      worker.postMessage({ type: 'abort' } satisfies MainToWorker);
      setTimeout(finish, UNMOUNT_ACK_TIMEOUT_MS);
    };
  }, [boot]);

  const post = (message: MainToWorker): void => workerRef.current?.postMessage(message);

  const testEyes = (): void => {
    queryIdRef.current += 1;
    post({ type: 'query', id: queryIdRef.current, cypher: 'RETURN 1 AS n' });
  };

  const countPokemon = (): void => {
    queryIdRef.current += 1;
    post({ type: 'query', id: queryIdRef.current, cypher: 'MATCH (p:Pokemon) RETURN count(p) AS c' });
  };

  const abort = (): void => {
    abortedRef.current = true;
    post({ type: 'abort' });
    brainWorkerRef.current?.postMessage({ type: 'abort' } satisfies MainToBrainWorker);
    setSeedStatus('aborted');
    if (storageModeRef.current !== 'opfs') {
      // A degraded tab must not even read the lock holder's OPFS state.
      setOrphans(0);
      return;
    }
    // R2-B07a1-4: the orphan check runs on the worker's `aborted`
    // acknowledgement (see onWorkerMessage), not on blind OPFS polling.
  };

  const resume = (): void => {
    if (brainModeRef.current === 'download' && lastBrainDownloadRef.current && brainWorkerRef.current) {
      setBrainStatus('resuming');
      brainWorkerRef.current.postMessage({
        type: 'download',
        params: lastBrainDownloadRef.current,
      } satisfies MainToBrainWorker);
      return;
    }
    abortedRef.current = false;
    const manifest = manifestRef.current;
    if (manifest) startWorker(storageMode, manifest);
  };

  const clearCache = (): void => post({ type: 'clear' });

  const startBrainWorker = useCallback(() => {
    brainWorkerRef.current?.terminate();
    const worker = new Worker(new URL('../infra/workers/wllama.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<BrainWorkerToMain>) => {
      const m = event.data;
      append(`brain:${m.type}`);
      if (m.type === 'progress') {
        const ev = m.event;
        if (ev.stage === 'model_streaming') {
          setBrainProgress(`${ev.bytesLoaded ?? 0}/${ev.bytesTotal ?? '?'}`);
          setBrainStatus(`partial ${ev.bytesLoaded ?? 0}/${ev.bytesTotal ?? '?'}`);
        }
        return;
      }
      if (m.type === 'loaded') {
        // R2-B07a2-3: the main thread owns the sentinel persistence around the
        // real load; the worker scope has no sessionStorage.
        if (m.ok) {
          markReady(window.sessionStorage);
          setBrainCrashBlocked(false);
        } else {
          markCrashed(window.sessionStorage);
          setBrainCrashBlocked(true);
        }
        setBrainStatus(
          m.ok
            ? brainModeRef.current === 'download'
              ? 'verified · ready'
              : 'loaded'
            : `error: ${m.error ?? 'unknown'}`,
        );
        return;
      }
      if (m.type === 'token') {
        setBrainProgress(m.text);
        return;
      }
      if (m.type === 'done') {
        setBrainStatus('done');
        setBrainProgress(m.text);
        return;
      }
      if (m.type === 'error') {
        if (m.code === 'GPU_WATCHDOG') {
          // R2-B07a2-4 / R2-DELTA-3: the worker aborted the stalled load;
          // blacklist the GPU and recover automatically on CPU WASM once.
          blacklistGpu(window.localStorage);
          setWebgpuStatus('blacklisted');
          setBackend('wasm-simd');
          if (!watchdogRecoveredRef.current && brainModeRef.current && lastBrainDownloadRef.current && brainWorkerRef.current) {
            watchdogRecoveredRef.current = true;
            markLoading(window.sessionStorage);
            setBrainStatus('recovering on cpu wasm');
            append('brain:gpu-watchdog → cpu wasm recovery');
            brainWorkerRef.current.postMessage({
              type: 'load',
              params: { ...lastBrainDownloadRef.current, watchdogMs: 0 },
            } satisfies MainToBrainWorker);
            return;
          }
          setBrainStatus('gpu-watchdog · cpu recovery unavailable');
          return;
        }
        if (m.code === 'PAUSED') setBrainStatus('paused · partial kept');
        else if (m.code === 'ABORTED') setBrainStatus('aborted');
        else if (brainModeRef.current === 'download') setBrainStatus(`interrupted · partial kept (${m.code})`);
        else setBrainStatus(`error: ${m.code}`);
        return;
      }
      if (m.type === 'cleared') {
        setBrainStatus('cleared');
        return;
      }
      if (m.type === 'sentinel') {
        // The worker mirrors its load lifecycle; storage writes stay here.
        if (m.state === 'ready') {
          markReady(window.sessionStorage);
          setBrainCrashBlocked(false);
        } else if (m.state === 'crashed') {
          markCrashed(window.sessionStorage);
          setBrainCrashBlocked(true);
        }
        return;
      }
    };
    worker.onerror = (event) => {
      setBrainStatus(`worker error: ${event.message}`);
      append(`brain:onerror ${event.message}`);
    };
    brainWorkerRef.current = worker;
    append('brain:worker:created');
  }, [append]);

  const testBrain = useCallback(async (mode: 'load' | 'download' = 'load', options?: { confirmedOptIn?: boolean }) => {
    brainAbortedRef.current = false;
    brainModeRef.current = mode;
    watchdogRecoveredRef.current = false;
    let manifest = manifestRef.current;
    if (!manifest) {
      // Wait briefly for the manifest to finish loading (lazy boot race).
      for (let i = 0; i < 50 && !manifest; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, 100));
        manifest = manifestRef.current;
      }
    }
    if (!manifest) {
      setBrainStatus('no manifest');
      return;
    }
    const capsNow = caps ?? (await probeBootCapabilities());
    if (capsNow.previousBrainCrash && !options?.confirmedOptIn) {
      setBrainCrashBlocked(true);
      setBrainStatus('crash-blocked');
      return;
    }
    const tier = resolveDeviceTier(capsNow);
    // domain-infra-wasm-r2 §3.1: Q3_K_M is an explicit experimental opt-in —
    // never the default SAFE_GUARD variant (TECH-LEAD #16).
    const variant =
      options?.confirmedOptIn && tier === 'SAFE_GUARD'
        ? (manifest.models.brain_plus.variants.q3_k_m ?? manifest.models.brain_plus.variants.q4_k_m)
        : manifest.models.brain_plus.variants.q4_k_m;
    // R2-B07a2-11: wire the real OPFS cache/resume state into the profile so
    // the telemetry (cacheState/resumeOffsetBytes) is live, not dead fields.
    let opfsRoot: FileSystemDirectoryHandle | null = null;
    try {
      opfsRoot = await navigator.storage.getDirectory();
    } catch {
      opfsRoot = null;
    }
    const profile = await preflightBrain({
      caps: capsNow,
      modelMeta: {
        url: variant.url,
        filename: variant.filename,
        sizeBytes: variant.sizeBytes,
        sha256: variant.sha256,
        quant: variant.quant,
      },
      ...(opfsRoot
        ? {
            readCacheState: async (_root: unknown, filename: string) => {
              const state = await readSeedCacheState(opfsRoot, filename);
              return { ready: state.ready, partBytes: state.partBytes };
            },
            root: opfsRoot,
          }
        : {}),
    });
    setBrainProfile(profile);
    if (tier === 'SAFE_GUARD' && !options?.confirmedOptIn) {
      setBrainCrashBlocked(false);
      setBrainStatus('mobile-guard');
      return;
    }
    // R2-B07a2-5 / TECH-LEAD #15: the confirmed opt-in bypasses the SAFE_GUARD
    // prompt and the crash re-block, but NEVER the quota / canRunLocally gates.
    if (!profile.hasEnoughQuota || !profile.canRunLocally) {
      setBrainStatus(
        !profile.hasEnoughQuota
          ? 'quota-blocked · clear OPFS cache or use Eyes'
          : 'unavailable · R2 unreachable and nothing cached',
      );
      return;
    }
    // R2-B07a2-3: write 'loading' from the window around the real load; the
    // worker's ready/crashed messages transition it.
    markLoading(window.sessionStorage);
    startBrainWorker();
    const worker = brainWorkerRef.current;
    if (!worker) return;
    const config = {
      n_ctx: profile.wllamaConfig.n_ctx,
      n_batch: profile.wllamaConfig.n_batch,
      n_threads: profile.wllamaConfig.n_threads,
      kvCacheType: profile.wllamaConfig.kvCacheType,
    };
    lastBrainDownloadRef.current = {
      modelUrl: variant.url,
      filename: variant.filename,
      sizeBytes: variant.sizeBytes,
      sha256: variant.sha256,
      config,
    };
    // R2-B07a2-4: the 12–15 s WebGPU watchdog is armed only on the GPU path.
    const watchdogMs = profile.backend === 'webgpu' ? WEBGPU_WATCHDOG_MS : 0;
    if (mode === 'download') {
      worker.postMessage({
        type: 'download',
        params: { ...lastBrainDownloadRef.current, ...(watchdogMs ? { watchdogMs } : {}) },
      } satisfies MainToBrainWorker);
      setBrainStatus('streaming');
      return;
    }
    worker.postMessage({
      type: 'load',
      params: {
        ...lastBrainDownloadRef.current,
        ...(watchdogMs ? { watchdogMs } : {}),
        grammar: undefined,
      },
    } satisfies MainToBrainWorker);
    setBrainStatus('loading');
  }, [caps, manifestRef, startBrainWorker]);

  const abortBrain = useCallback(() => {
    brainAbortedRef.current = true;
    const worker = brainWorkerRef.current;
    worker?.postMessage({ type: 'abort' } satisfies MainToBrainWorker);
    setBrainStatus('aborted');
  }, []);

  const clearBrainCache = useCallback(() => {
    const worker = brainWorkerRef.current;
    worker?.postMessage({ type: 'clearCache' } satisfies MainToBrainWorker);
  }, []);

  // R2-B07a2-5: the Mobile Guard's explicit, user-confirmed opt-in actually
  // starts the documented Q3 profile (Q3_K_M / q8_0 / n_ctx 768 / n_threads 2)
  // instead of re-entering the same guard. Quota/canRunLocally stay enforced.
  const bootAnyway = useCallback(() => {
    setBrainCrashBlocked(false);
    void testBrain('load', { confirmedOptIn: true });
  }, [testBrain]);

  return (
    <div className="min-h-dvh bg-chassis-bg p-4 font-mono text-sm text-ink-light">
      <h1 className="font-display text-lg font-bold">DIAG HARNESS · EYES</h1>

      {caps?.isIframe && <p className="my-2 border border-deck-cyan p-2">OPEN IN FULL TAB</p>}
      {caps?.isInAppWebView && <p className="my-2 border border-deck-cyan p-2">Open in system browser</p>}
      {eyes?.warnings.includes('MULTI_TAB_DETECTED') && (
        <p className="my-2 border border-amber-500 p-2">TERMINAL ALREADY ACTIVE IN ANOTHER TAB</p>
      )}
      {eyes?.warnings.includes('INCOGNITO_EPHEMERAL_MODE') && (
        <p className="my-2 border border-amber-500 p-2">INCOGNITO_EPHEMERAL_MODE · EPHEMERAL RAM STORE</p>
      )}

      <dl className="my-3 grid grid-cols-2 gap-1">
        <dt>crossOriginIsolated</dt>
        <dd data-testid="diag-isolated">{String(caps?.crossOriginIsolated ?? false)}</dd>
        <dt>SharedArrayBuffer</dt>
        <dd data-testid="diag-sab">{String(caps?.hasSharedArrayBuffer ?? false)}</dd>
        <dt>tier</dt>
        <dd data-testid="diag-tier">{caps ? resolveDeviceTier(caps) : '…'}</dd>
        <dt>n_threads</dt>
        <dd data-testid="diag-n-threads">{caps ? resolveThreadCount(caps) : '…'}</dd>
        <dt>eyes storage</dt>
        <dd data-testid="diag-eyes-storage">{storageMode}</dd>
        <dt>eyes status</dt>
        <dd data-testid="diag-eyes-status">{eyesStatus}</dd>
        <dt>opfs available</dt>
        <dd data-testid="diag-opfs-available">{eyes ? String(eyes.opfsAvailable) : '…'}</dd>
        <dt>storage lock</dt>
        <dd data-testid="diag-lock-acquired">{eyes ? String(eyes.tabLockAcquired) : '…'}</dd>
        <dt>opfs quota</dt>
        <dd data-testid="diag-opfs-quota">{eyes?.quotaBytes != null ? String(eyes.quotaBytes) : '…'}</dd>
        <dt>opfs usage</dt>
        <dd data-testid="diag-opfs-usage">{eyes?.usageBytes != null ? String(eyes.usageBytes) : '…'}</dd>
        <dt>hydrated</dt>
        <dd data-testid="diag-hydrated">{hydrated === null ? '…' : String(hydrated)}</dd>
        <dt>cache hit</dt>
        <dd data-testid="diag-cache-hit">{cacheHit === null ? '…' : String(cacheHit)}</dd>
        <dt>R2 HEAD</dt>
        <dd data-testid="diag-r2-status">{r2Status}</dd>
        <dt>heartbeat ms</dt>
        <dd data-testid="diag-heartbeat-ms">{heartbeatMs}</dd>
        <dt>seed hash</dt>
        <dd data-testid="diag-seed-hash">{seedHash ?? '…'}</dd>
        <dt>seed status</dt>
        <dd data-testid="diag-seed-status">{seedStatus}</dd>
        <dt>seed resumed from</dt>
        <dd data-testid="diag-resumed-from">{resumedFrom ?? '…'}</dd>
        <dt>opfs orphans</dt>
        <dd data-testid="diag-opfs-orphans">{orphans ?? '…'}</dd>
        <dt>RETURN 1</dt>
        <dd data-testid="diag-query-result">{rows ? JSON.stringify(rows) : '…'}</dd>
        <dt>Pokemon count</dt>
        <dd data-testid="diag-pokemon-count">{pokemonCount}</dd>
        <dt>brain status</dt>
        <dd data-testid="diag-brain-status">{brainStatus}</dd>
        <dt>brain progress</dt>
        <dd data-testid="diag-brain-progress">{brainProgress}</dd>
        <dt>brain tier</dt>
        <dd data-testid="diag-brain-tier">{brainProfile ? brainProfile.tier : (caps ? resolveDeviceTier(caps) : '…')}</dd>
        <dt>webgpu status</dt>
        <dd data-testid="diag-webgpu-status">{webgpuStatus}</dd>
        <dt>backend</dt>
        <dd data-testid="diag-backend">{backend}</dd>
        <dt>crash sentinel</dt>
        <dd data-testid="diag-crash-sentinel">{brainCrashBlocked ? 'crashed / blocked' : 'ok'}</dd>
        <dt>download status</dt>
        <dd data-testid="diag-download-status">{brainStatus}</dd>
      </dl>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={testEyes} data-testid="diag-test-eyes">
          Test Eyes
        </button>
        <button
          type="button"
          onClick={() => {
            countPokemon();
            setPokemonCount('…');
          }}
          data-testid="diag-count-pokemon"
        >
          Count Pokemon
        </button>
        <button type="button" onClick={resume} data-testid="diag-resume-download">
          Resume
        </button>
        <button
          type="button"
          onClick={() => {
            post({ type: 'pause' });
            brainWorkerRef.current?.postMessage({ type: 'pause' } satisfies MainToBrainWorker);
          }}
          data-testid="diag-pause-download"
        >
          Pause
        </button>
        <button type="button" onClick={abort} data-testid="diag-abort-download">
          Abort
        </button>
        <button type="button" onClick={clearCache} data-testid="diag-clear-opfs">
          Clear OPFS Cache
        </button>
        <button type="button" onClick={() => void testBrain()} data-testid="diag-test-brain">
          Test Brain
        </button>
        <button type="button" onClick={() => void testBrain('download')} data-testid="diag-download-gguf">
          Download GGUF
        </button>
        <button type="button" onClick={abortBrain} data-testid="diag-abort-brain">
          Abort Brain
        </button>
        <button type="button" onClick={clearBrainCache} data-testid="diag-clear-brain-cache">
          Clear Brain Cache
        </button>
      </div>

      {brainCrashBlocked && brainProfile && (
        <MobileGuard
          profile={brainProfile}
          previousCrash={true}
          onStayGuided={() => setBrainStatus('stayed-guided')}
          onBootAnyway={bootAnyway}
        />
      )}
      {brainCrashBlocked && !brainProfile && (
        <div className="my-3 border border-amber-500 p-3 text-xs" data-testid="mobile-guard">
          <p className="font-bold">SAFE_GUARD · MOBILE GUARD</p>
          <p className="mt-2 text-red-400" data-testid="crash-sentinel-block">
            Previous Brain load crashed (Jetsam/LMK). Auto-load blocked.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => setBrainStatus('stayed-guided')} data-testid="mobile-guard-stay">
              STAY IN GUIDED EYES MODE
            </button>
            <button type="button" onClick={bootAnyway} data-testid="mobile-guard-boot">
              BOOT ANYWAY (EXPERIMENTAL)
            </button>
          </div>
        </div>
      )}
      {!brainCrashBlocked && brainProfile && brainProfile.tier === 'SAFE_GUARD' && brainStatus === 'mobile-guard' && (
        <MobileGuard
          profile={brainProfile}
          previousCrash={false}
          onStayGuided={() => setBrainStatus('stayed-guided')}
          onBootAnyway={bootAnyway}
        />
      )}

      {eyes && (
        <p className="mt-3 text-xs text-ink-muted" data-testid="diag-warnings">
          {eyes.warnings.length ? `${eyes.warnings.length} warning(s)` : 'no warnings'}
        </p>
      )}
      <pre className="mt-3 max-h-64 overflow-auto text-[10px] text-ink-muted" data-testid="diag-log">
        {log.join('\n')}
      </pre>
    </div>
  );
}
