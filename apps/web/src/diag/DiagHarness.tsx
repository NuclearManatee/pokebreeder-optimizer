import { useCallback, useEffect, useRef, useState } from 'react';

import type { ProgressEvent } from '@pokebreeder/core';

import { MobileGuard } from '../components/guards/MobileGuard';
import { InfraError } from '../infra/errors';
import { loadManifest, type Manifest } from '../infra/manifest';
import { readSeedCacheState } from '../infra/opfsStreamer';
import { preflightBrain, preflightEyes, probeBootCapabilities } from '../infra/preflight';
import { probeWebGpu } from '../infra/webgpuGuard';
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
export function DiagHarness() {
  const params = new URLSearchParams(window.location.search);
  const r2BaseUrl = import.meta.env.VITE_R2_PUBLIC_URL ?? '';
  const forceSeedMismatch = params.get('force_seed_mismatch') === '1';
  const stagingManifestUrl =
    params.get('q3_preview') === '1' && r2BaseUrl ? `${r2BaseUrl.replace(/\/+$/, '')}/staging/manifest-staging.json` : undefined;

  const [caps, setCaps] = useState<BootCapabilities | null>(null);
  const [eyes, setEyes] = useState<EyesPreflightResult | null>(null);
  const [storageMode, setStorageMode] = useState<'opfs' | 'in-memory'>('in-memory');
  const [r2Status, setR2Status] = useState('probing');
  const [eyesStatus, setEyesStatus] = useState('booting');
  const [hydrated, setHydrated] = useState<boolean | null>(null);
  const [cacheHit, setCacheHit] = useState<boolean | null>(null);
  const [seedStatus, setSeedStatus] = useState('idle');
  const [seedHash, setSeedHash] = useState<string | null>(null);
  const [resumedFrom, setResumedFrom] = useState<number | null>(null);
  const [heartbeatMs, setHeartbeatMs] = useState<string>('…');
  const [orphans, setOrphans] = useState<number | null>(null);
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
  const bootedRef = useRef(false);
  const cancelledRef = useRef(false);
  const abortedRef = useRef(false);
  const queryIdRef = useRef(0);
  const lastProgressRef = useRef(0);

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
          setSeedStatus('hydrating');
        } else if (event.stage === 'error') {
          setSeedStatus(`error: ${event.message ?? 'unknown'}`);
        }
        return;
      }
      if (message.type === 'ready') {
        setStorageMode(message.storageMode);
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
      }
    },
    [append],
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

  const boot = useCallback(async () => {
    append(`boot r2=${r2BaseUrl || '(none)'}`);
    const capabilities = await probeBootCapabilities();
    if (cancelledRef.current) return;
    setCaps(capabilities);
    void probeWebGpu().then((r) => {
      if (cancelledRef.current) return;
      setWebgpuStatus(r.status);
      setBackend(r.status === 'hardware' ? 'webgpu' : capabilities.hasWasmSimd ? 'wasm-simd' : 'wasm-compat');
    });
    const preflight = await preflightEyes(capabilities);
    if (cancelledRef.current) {
      releaseStorageLock();
      return;
    }
    setEyes(preflight);
    setStorageMode(preflight.relateStorageMode);

    if (!r2BaseUrl) {
      setR2Status('NO_R2_URL');
      setEyesStatus(preflight.relateStorageMode);
      return;
    }

    try {
      const head = await headAsset(`${r2BaseUrl.replace(/\/+$/, '')}/manifest.json`);
      if (cancelledRef.current) {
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
      if (cancelledRef.current) {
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
    if (!bootedRef.current) {
      bootedRef.current = true;
      void boot();
    }
    // Always return cleanup: React StrictMode mounts effects twice in dev.
    return () => {
      cancelledRef.current = true;
      const worker = workerRef.current;
      workerRef.current = null;
      brainWorkerRef.current?.terminate();
      brainWorkerRef.current = null;
      if (!worker) {
        releaseStorageLock();
        return;
      }
      // Cooperative close barrier: never release the storage lock while the
      // worker may still hold OPFS sync access handles.
      let released = false;
      const finish = (): void => {
        if (released) return;
        released = true;
        worker.terminate();
        releaseStorageLock();
      };
      worker.onmessage = (event: MessageEvent<WorkerToMain>) => {
        if (event.data.type === 'closed') finish();
      };
      worker.postMessage({ type: 'close' } satisfies MainToWorker);
      setTimeout(finish, 500);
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
    if (storageMode !== 'opfs') {
      // A degraded tab must not even read the lock holder's OPFS state.
      setOrphans(0);
      return;
    }
    void (async () => {
      const filename = manifestRef.current?.database.seed.filename;
      if (!filename) {
        setOrphans(0);
        return;
      }
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          const root = await navigator.storage.getDirectory();
          const state = await readSeedCacheState(root, filename);
          const count = state.orphans + (state.partBytes > 0 ? 1 : 0);
          setOrphans(count);
          if (count === 0) return;
        } catch {
          setOrphans(0);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    })();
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
        if (m.state === 'crashed') setBrainCrashBlocked(true);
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

  const testBrain = useCallback(async (mode: 'load' | 'download' = 'load') => {
    brainAbortedRef.current = false;
    brainModeRef.current = mode;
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
    if (capsNow.previousBrainCrash) {
      setBrainCrashBlocked(true);
      setBrainStatus('crash-blocked');
      return;
    }
    const tier = resolveDeviceTier(capsNow);
    const variant =
      tier === 'SAFE_GUARD'
        ? (manifest.models.brain_plus.variants.q3_k_m ?? manifest.models.brain_plus.variants.q4_k_m)
        : manifest.models.brain_plus.variants.q4_k_m;
    const profile = await preflightBrain(capsNow, {
      url: variant.url,
      filename: variant.filename,
      sizeBytes: variant.sizeBytes,
      sha256: variant.sha256,
      quant: variant.quant,
    });
    setBrainProfile(profile);
    if (tier === 'SAFE_GUARD') {
      setBrainCrashBlocked(false);
      setBrainStatus('mobile-guard');
      return;
    }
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
    if (mode === 'download') {
      worker.postMessage({ type: 'download', params: lastBrainDownloadRef.current } satisfies MainToBrainWorker);
      setBrainStatus('streaming');
      return;
    }
    worker.postMessage({
      type: 'load',
      params: {
        ...lastBrainDownloadRef.current,
        parallelDownloads: tier === 'FULL' ? 3 : 1,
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

  const bootAnyway = useCallback(() => {
    setBrainCrashBlocked(false);
    void testBrain();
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
        <dd data-testid="diag-crash-sentinel">{caps?.previousBrainCrash ? 'crashed / blocked' : 'ok'}</dd>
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
