import { useCallback, useEffect, useRef, useState } from 'react';

import type { ProgressEvent } from '@pokebreeder/core';

import { InfraError } from '../infra/errors';
import { loadManifest, type Manifest } from '../infra/manifest';
import { readSeedCacheState } from '../infra/opfsStreamer';
import { preflightEyes, probeBootCapabilities } from '../infra/preflight';
import { headAsset } from '../infra/r2Client';
import { releaseStorageLock } from '../infra/storageGuard';
import { resolveDeviceTier, resolveThreadCount } from '../infra/tiering';
import type { BootCapabilities, EyesPreflightResult } from '../infra/types';
import type { MainToWorker, WorkerToMain } from '../infra/workers/relate-protocol';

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
    abortedRef.current = false;
    const manifest = manifestRef.current;
    if (manifest) startWorker(storageMode, manifest);
  };

  const clearCache = (): void => post({ type: 'clear' });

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
        <button type="button" onClick={() => post({ type: 'pause' })} data-testid="diag-pause-download">
          Pause
        </button>
        <button type="button" onClick={abort} data-testid="diag-abort-download">
          Abort
        </button>
        <button type="button" onClick={clearCache} data-testid="diag-clear-opfs">
          Clear OPFS Cache
        </button>
      </div>

      {eyes && (
        <p className="mt-3 text-xs text-ink-muted" data-testid="diag-warnings">
          {eyes.warnings.join(', ') || 'no warnings'}
        </p>
      )}
      <pre className="mt-3 max-h-64 overflow-auto text-[10px] text-ink-muted" data-testid="diag-log">
        {log.join('\n')}
      </pre>
    </div>
  );
}
