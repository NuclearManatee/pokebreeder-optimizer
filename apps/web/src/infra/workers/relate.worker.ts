import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { isWasmTrap } from '@relate/relate-wasm/trap.js';
import { createSHA256 } from 'hash-wasm';

import type { PokedexSeedPayload } from '@pokebreeder/core';
import { InfraError, toInfraError } from '../errors';
import { assertSeedPayload, buildHydrationPlan, planRowCount } from '../hydration';
import { Heartbeat, ProgressBusImpl } from '../progressBus';
import {
  clearSeedCache,
  clearSeedMarker,
  createOpfsSeedDeps,
  purgeStaleSeedFiles,
  readSeedMarker,
  streamSeed,
  streamSeedIntoMemory,
  verifySeedBytes,
  writeSeedMarker,
  type SeedDescriptor,
} from '../opfsStreamer';
import { fetchRange, headAsset } from '../r2Client';
import { assertSafeQueryRequest } from '../readOnly';
import type { MainToWorker, WorkerScope, WorkerToMain } from './relate-protocol';

const ctx = self as unknown as WorkerScope;
const DB_NAME = 'pokedex';
const RELATE_DIR = 'relate';

const post = (message: WorkerToMain): void => ctx.postMessage(message);

/**
 * R2-B07a1-17: the worker now emits every progress event through the shared
 * ProgressBus; Heartbeat provides the strictly-below-250 ms anti-stall ticks
 * (`HEARTBEAT_INTERVAL_MS` stays the shared interval contract). No duplicate
 * interval/emit implementations are kept in this file.
 */
const progressBus = new ProgressBusImpl();
progressBus.subscribe((event) => post({ type: 'progress', event }));

let db: RelateDb | null = null;
/**
 * SEC-F1: true once the query handle has been reopened in relate-wasm's
 * read-only mode. The writable handle exists only while the hydration
 * transaction runs; every user query afterwards must hit a read-only handle
 * (OPFS keeps the hydrated bytes, so `RelateDb.open(uri, true)` reattaches
 * them). The degraded in-memory mode keeps a writable handle — an in-memory
 * store cannot be reattached read-only — and relies on the core allowlist
 * guard in `query()` as its write barrier.
 */
let queryHandleReadOnly = false;
let wasmReady = false;
let currentAbort = new AbortController();
let currentStorageMode: 'opfs' | 'in-memory' = 'in-memory';
let pauseFlag = { requested: false };
let queue: Promise<void> = Promise.resolve();

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const hashFactory = async () => {
  const hasher = await createSHA256();
  return { update: (bytes: Uint8Array) => hasher.update(bytes), digest: () => hasher.digest('hex') };
};

async function initWasm(): Promise<void> {
  if (wasmReady) return;
  await init(wasmUrl);
  wasmReady = true;
}

async function rootDirectory(): Promise<FileSystemDirectoryHandle> {
  return navigator.storage.getDirectory();
}

async function deleteRelateDb(root: FileSystemDirectoryHandle): Promise<void> {
  try {
    const relate = await root.getDirectoryHandle(RELATE_DIR, { create: false });
    await relate.removeEntry(DB_NAME, { recursive: true });
  } catch {
    // Nothing to wipe.
  }
}

async function readReadySeed(root: FileSystemDirectoryHandle, filename: string): Promise<Uint8Array | null> {
  try {
    const seedDir = await root.getDirectoryHandle('pokedex-seed', { create: false });
    const handle = await seedDir.getFileHandle(filename);
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  } catch {
    return null;
  }
}

async function removeReadySeed(root: FileSystemDirectoryHandle, filename: string): Promise<void> {
  try {
    const seedDir = await root.getDirectoryHandle('pokedex-seed', { create: false });
    await seedDir.removeEntry(filename);
  } catch {
    // Absent.
  }
}

/** Decompresses gzip with a hard output cap (zip-bomb guard). */
async function gunzipBounded(bytes: Uint8Array, maxBytes: number): Promise<string> {
  const stream = new Response(bytes as unknown as BodyInit).body!.pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new InfraError('SEED_INTEGRITY', `Seed decompresses past ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    merged.set(chunk, at);
    at += chunk.length;
  }
  return new TextDecoder().decode(merged);
}

function parseSeed(text: string): PokedexSeedPayload {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new InfraError('SEED_INTEGRITY', 'Seed payload is not valid JSON', { cause: err });
  }
  assertSeedPayload(value);
  return value;
}

function execute(dbInstance: RelateDb, cypher: string, params?: Record<string, unknown>): unknown[] {
  const wire = dbInstance.execute(cypher, params ? JSON.stringify(params) : null);
  const envelope = JSON.parse(wire) as { rows?: unknown[]; error?: string | null };
  if (envelope.error) throw new Error(envelope.error);
  return envelope.rows ?? [];
}

/**
 * Hydrates in batches while yielding to the event loop: the 200 ms heartbeat
 * keeps firing and an Abort can interleave between statements.
 */
async function hydrate(dbInstance: RelateDb, payload: PokedexSeedPayload, signal: AbortSignal): Promise<void> {
  const plan = buildHydrationPlan(payload);
  const total = planRowCount(plan);
  let done = 0;

  const heartbeat = new Heartbeat(progressBus, () => ({
    stage: 'seed_streaming',
    bytesLoaded: done,
    bytesTotal: total,
    message: 'hydrating',
  }));

  try {
    progressBus.emit({ stage: 'warming_up', message: 'hydrating RelateDB' });
    heartbeat.start();
    dbInstance.begin();
    try {
      for (const statement of plan) {
        if (signal.aborted) throw new InfraError('ABORTED', 'Hydration aborted');
        execute(dbInstance, statement.cypher, statement.rows.length ? { rows: statement.rows } : undefined);
        done += statement.rows.length;
        await yieldToEventLoop();
      }
      dbInstance.commit();
    } catch (err) {
      try {
        dbInstance.rollback();
      } catch {
        // Preserve the original error.
      }
      throw err;
    }
  } finally {
    heartbeat.stop();
  }
}

/**
 * B07a1-M3 / R2-B07a1-7: the in-memory fallback streams the seed with
 * per-chunk progress, a transfer-time size cap and abort support, plus the
 * shared anti-stall heartbeat. Intentionally non-resumable: a degraded tab
 * without the storage lock must not write OPFS `.part` files, so an aborted
 * in-memory boot restarts from zero.
 */
async function fetchFullSeed(seed: SeedDescriptor, signal: AbortSignal): Promise<Uint8Array> {
  let streamedBytes = 0;
  const heartbeat = new Heartbeat(progressBus, () => ({
    stage: 'seed_streaming',
    bytesLoaded: streamedBytes,
    bytesTotal: seed.sizeBytes,
    message: 'heartbeat',
  }));
  heartbeat.start();
  try {
    return await streamSeedIntoMemory(seed, {
      fetch: (url, init) => fetch(url, init),
      signal,
      progress: (progress) => {
        streamedBytes = progress.bytesLoaded;
        progressBus.emit({
          stage: 'seed_streaming',
          bytesLoaded: progress.bytesLoaded,
          bytesTotal: progress.bytesTotal,
        });
      },
    });
  } finally {
    heartbeat.stop();
  }
}

/**
 * SEC-F1 / R2-B07a1-2: swaps the writable OPFS handle for `RelateDb.open(uri,
 * read_only = true)` once hydration has committed. The persisted OPFS bytes
 * are reattached read-only, so user queries can no longer mutate the store
 * even if the allowlist guard were bypassed. Returns false (after posting an
 * error) when the read-only open fails, so the caller fails closed.
 */
async function reopenReadOnly(): Promise<boolean> {
  if (currentStorageMode !== 'opfs' || !db) return true;
  db[Symbol.dispose]();
  db = null;
  try {
    db = await RelateDb.open(`opfs://${DB_NAME}`, true);
    queryHandleReadOnly = true;
    return true;
  } catch (err) {
    post({ type: 'error', code: 'WASM_TRAP', message: `Read-only DB reopen failed: ${String(err)}` });
    return false;
  }
}

async function boot(message: Extract<MainToWorker, { type: 'boot' }>): Promise<void> {
  // A boot means "try again": give it a fresh signal even if a previous boot
  // in this worker was aborted, and drop any still-open handle first.
  currentAbort = new AbortController();
  pauseFlag = { requested: false };
  queryHandleReadOnly = false;
  db?.[Symbol.dispose]();
  db = null;

  // R2-B07a1-6: one shared anti-stall heartbeat covers every long boot phase
  // without a byte count of its own (wasm init, OPFS open, cache verify,
  // gunzip, parse). It is paused while a byte-counting heartbeat (seed
  // streaming / hydration) owns the progress channel.
  const phase = { message: 'booting' };
  const bootHeartbeat = new Heartbeat(progressBus, () => ({
    stage: 'warming_up',
    bytesLoaded: 0,
    bytesTotal: 0,
    message: phase.message,
  }));
  bootHeartbeat.start();

  try {
    phase.message = 'wasm init';
    await initWasm();
    const signal = currentAbort.signal;

    let storageMode = message.storageMode;
    let root: FileSystemDirectoryHandle | null = null;
    if (storageMode === 'opfs') {
      phase.message = 'opfs open';
      try {
        root = await rootDirectory();
      } catch {
        storageMode = 'in-memory';
      }
    }
    currentStorageMode = storageMode;

    const seedHash12 = message.manifestSeedSha256.slice(0, 12);
    let needsHydration = true;
    let hydrated = false;

    if (root && storageMode === 'opfs') {
      if (message.forceSeedMismatch) {
        await clearSeedMarker(root);
        await deleteRelateDb(root);
      }
      await purgeStaleSeedFiles(root, message.seed.filename);
      const marker = await readSeedMarker(root);
      const markerMatches = marker === seedHash12;
      if (!markerMatches) await deleteRelateDb(root);

      try {
        db = await RelateDb.open(`opfs://${DB_NAME}`);
      } catch (err) {
        // Lock collision or restricted storage: degrade, never crash.
        storageMode = 'in-memory';
        currentStorageMode = 'in-memory';
        db = new RelateDb();
        progressBus.emit({ stage: 'error', message: `OPFS open failed: ${String(err)}` });
      }

      if (storageMode === 'opfs') {
        phase.message = 'verify cache';
        const existing = await readReadySeed(root, message.seed.filename);
        if (existing) {
          try {
            await verifySeedBytes(existing, message.seed, hashFactory);
          } catch {
            // A corrupt .ready is never trusted: drop it and re-stream.
            await removeReadySeed(root, message.seed.filename);
            if (await readReadySeed(root, message.seed.filename)) {
              post({ type: 'error', code: 'SEED_INTEGRITY', message: 'Corrupt .ready seed could not be removed' });
              return;
            }
          }
        }
        if (!(await readReadySeed(root, message.seed.filename))) {
          const deps = await createOpfsSeedDeps(root, {
            head: (url) => headAsset(url),
            fetchRange: (url, options) => fetchRange(url, options),
            createSha256: hashFactory,
            progress: (progress) =>
              progressBus.emit({
                stage: 'seed_streaming',
                bytesLoaded: progress.bytesLoaded,
                bytesTotal: progress.bytesTotal,
                message: progress.resumedFrom > 0 ? `resumed at ${progress.resumedFrom}` : undefined,
              }),
            signal,
            pause: pauseFlag,
          });
          try {
            // Fixed-interval anti-stall heartbeat: chunk arrival alone can gap
            // past 250 ms on throttled links (domain-infra-wasm-r2 §1.5).
            let streamedBytes = 0;
            const streamHeartbeat = new Heartbeat(progressBus, () => ({
              stage: 'seed_streaming',
              bytesLoaded: streamedBytes,
              bytesTotal: message.seed.sizeBytes,
              message: 'heartbeat',
            }));
            bootHeartbeat.pause();
            try {
              streamHeartbeat.start();
              await streamSeed(message.seed, {
                ...deps,
                progress: (progress) => {
                  streamedBytes = progress.bytesLoaded;
                  deps.progress?.(progress);
                },
              });
            } finally {
              streamHeartbeat.stop();
              bootHeartbeat.resume();
            }
          } catch (err) {
            db?.[Symbol.dispose]();
            db = null;
            const infra = toInfraError(err, 'SEED_INTEGRITY');
            post({ type: 'error', code: infra.code, message: infra.message });
            return;
          }
        }
        needsHydration = !markerMatches;
        if (!needsHydration && db) {
          // Marker says committed, but never trust it blindly: an empty store
          // (external wipe / interrupted write) must be re-hydrated.
          try {
            const rows = execute(db, 'MATCH (n) RETURN count(n) AS c');
            const count = Number((rows[0] as { c?: number } | undefined)?.c ?? 0);
            if (count === 0) needsHydration = true;
          } catch (err) {
            if (isWasmTrap(err)) {
              db[Symbol.dispose]();
              db = null;
              post({ type: 'trap', message: toInfraError(err, 'WASM_TRAP').message });
              return;
            }
            needsHydration = true;
          }
        }
      }
    } else {
      db = new RelateDb();
    }

    if (!needsHydration) {
      if (!(await reopenReadOnly())) return;
      post({ type: 'ready', storageMode, seedHash12, hydrated: true, cacheHit: true });
      return;
    }

    try {
      const readyBytes = root && storageMode === 'opfs' ? await readReadySeed(root, message.seed.filename) : null;
      let bytes: Uint8Array;
      if (readyBytes) {
        bytes = readyBytes;
      } else {
        phase.message = 'fetch';
        bootHeartbeat.pause();
        try {
          bytes = await fetchFullSeed(message.seed, signal);
        } finally {
          bootHeartbeat.resume();
        }
      }
      phase.message = 'verify';
      await verifySeedBytes(bytes, message.seed, hashFactory);
      phase.message = 'gunzip';
      const payload = parseSeed(await gunzipBounded(bytes, message.uncompressedSizeBytes));
      if (root && storageMode === 'opfs') await clearSeedMarker(root);

      phase.message = 'hydrate';
      bootHeartbeat.pause();
      try {
        await hydrate(db!, payload, signal);
      } finally {
        bootHeartbeat.resume();
      }
      if (signal.aborted) {
        // Committed but aborted: leave no marker so the next boot re-hydrates.
        db?.[Symbol.dispose]();
        db = null;
        post({ type: 'error', code: 'ABORTED', message: 'Seed boot aborted' });
        return;
      }

      hydrated = true;
      if (root && storageMode === 'opfs') {
        await writeSeedMarker(root, seedHash12);
        // From here on the query path runs against a read-only handle.
        if (!(await reopenReadOnly())) return;
      }
    } catch (err) {
      if (isWasmTrap(err)) {
        db?.[Symbol.dispose]();
        db = null;
        post({ type: 'trap', message: toInfraError(err, 'WASM_TRAP').message });
        return;
      }
      db?.[Symbol.dispose]();
      db = null;
      if (signal.aborted) {
        post({ type: 'error', code: 'ABORTED', message: 'Seed boot aborted' });
        return;
      }
      const infra = toInfraError(err, 'SEED_INTEGRITY');
      post({ type: 'error', code: infra.code, message: infra.message });
      return;
    }

    post({ type: 'ready', storageMode, seedHash12, hydrated, cacheHit: false });
  } finally {
    bootHeartbeat.stop();
  }
}

function query(message: Extract<MainToWorker, { type: 'query' }>): void {
  if (!db) {
    post({ type: 'error', id: message.id, code: 'WASM_TRAP', message: 'RelateDB is not booted' });
    return;
  }
  try {
    // SEC-F6: shape/type of cypher and params is validated here, at the worker
    // boundary, not only in the UI; SEC-F1: the read-only allowlist then runs.
    assertSafeQueryRequest(message.cypher, message.params);
    if (!queryHandleReadOnly && currentStorageMode === 'opfs') {
      // Defense in depth: a boot that somehow skipped the reopen must not
      // silently serve queries from the writable handle.
      post({ type: 'error', id: message.id, code: 'WASM_TRAP', message: 'Query handle is not read-only' });
      return;
    }
    const rows = execute(db, message.cypher, message.params);
    post({ type: 'result', id: message.id, rows });
  } catch (err) {
    if (isWasmTrap(err)) {
      db[Symbol.dispose]();
      db = null;
      post({ type: 'trap', id: message.id, message: toInfraError(err, 'WASM_TRAP').message });
      return;
    }
    const infra = toInfraError(err, 'WASM_TRAP');
    post({ type: 'error', id: message.id, code: infra.code, message: infra.message });
  }
}

async function clear(): Promise<void> {
  const mode = currentStorageMode;
  db?.[Symbol.dispose]();
  db = null;
  // A tab that does not hold the storage lock must never touch OPFS.
  if (mode === 'opfs') {
    try {
      const root = await rootDirectory();
      await deleteRelateDb(root);
      await clearSeedCache(root);
    } catch {
      // Restricted storage: nothing persisted to clear.
    }
  }
  post({ type: 'cleared' });
}

ctx.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'abort') {
    currentAbort.abort();
    // R2-B07a1-4: acknowledge after the in-flight boot has fully unwound
    // (stream `.part` removed via fail(), handles disposed) so the harness
    // can check OPFS state without blind polling.
    queue = queue.then(() => post({ type: 'aborted' })).catch(() => {});
    return;
  }
  if (message.type === 'pause') {
    pauseFlag.requested = true;
    return;
  }
  queue = queue
    .then(async () => {
      if (message.type === 'boot') await boot(message);
      else if (message.type === 'query') query(message);
      else if (message.type === 'clear') await clear();
      else if (message.type === 'close') {
        db?.[Symbol.dispose]();
        db = null;
        post({ type: 'closed' });
      }
    })
    .catch((err) => {
      const infra = toInfraError(err);
      post({ type: 'error', code: infra.code, message: infra.message });
    });
});
