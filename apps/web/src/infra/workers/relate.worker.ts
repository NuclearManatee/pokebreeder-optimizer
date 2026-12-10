import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { isWasmTrap } from '@relate/relate-wasm/trap.js';
import { createSHA256 } from 'hash-wasm';

import type { PokedexSeedPayload } from '@pokebreeder/core';
import { InfraError, toInfraError } from '../errors';
import { assertSeedPayload, buildHydrationPlan, planRowCount } from '../hydration';
import { HEARTBEAT_INTERVAL_MS } from '../progressBus';
import {
  clearSeedCache,
  clearSeedMarker,
  createOpfsSeedDeps,
  purgeStaleSeedFiles,
  readSeedMarker,
  streamSeed,
  verifySeedBytes,
  writeSeedMarker,
} from '../opfsStreamer';
import { fetchRange, headAsset } from '../r2Client';
import { assertReadOnlyCypher } from '../readOnly';
import type { MainToWorker, WorkerScope, WorkerToMain } from './relate-protocol';

const ctx = self as unknown as WorkerScope;
const DB_NAME = 'pokedex';
const RELATE_DIR = 'relate';

const post = (message: WorkerToMain): void => ctx.postMessage(message);

let db: RelateDb | null = null;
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

  const heartbeat = setInterval(() => {
    post({
      type: 'progress',
      event: { stage: 'seed_streaming', bytesLoaded: done, bytesTotal: total, message: 'hydrating' },
    });
  }, HEARTBEAT_INTERVAL_MS);

  try {
    post({ type: 'progress', event: { stage: 'warming_up', message: 'hydrating RelateDB' } });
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
    clearInterval(heartbeat);
  }
}

async function fetchFullSeed(url: string, signal: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new InfraError('R2_UNREACHABLE', `Seed fetch failed: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function boot(message: Extract<MainToWorker, { type: 'boot' }>): Promise<void> {
  // A boot means "try again": give it a fresh signal even if a previous boot
  // in this worker was aborted, and drop any still-open handle first.
  currentAbort = new AbortController();
  pauseFlag = { requested: false };
  db?.[Symbol.dispose]();
  db = null;
  await initWasm();
  const signal = currentAbort.signal;

  let storageMode = message.storageMode;
  let root: FileSystemDirectoryHandle | null = null;
  if (storageMode === 'opfs') {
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
      post({ type: 'progress', event: { stage: 'error', message: `OPFS open failed: ${String(err)}` } });
    }

    if (storageMode === 'opfs') {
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
            post({
              type: 'progress',
              event: {
                stage: 'seed_streaming',
                bytesLoaded: progress.bytesLoaded,
                bytesTotal: progress.bytesTotal,
                message: progress.resumedFrom > 0 ? `resumed at ${progress.resumedFrom}` : undefined,
              },
            }),
          signal,
          pause: pauseFlag,
        });
        try {
          // Fixed-interval anti-stall heartbeat: chunk arrival alone can gap
          // past 250 ms on throttled links (domain-infra-wasm-r2 §1.5).
          let streamedBytes = 0;
          const heartbeat = setInterval(() => {
            post({
              type: 'progress',
              event: { stage: 'seed_streaming', bytesLoaded: streamedBytes, bytesTotal: message.seed.sizeBytes, message: 'heartbeat' },
            });
          }, HEARTBEAT_INTERVAL_MS);
          try {
            await streamSeed(message.seed, {
              ...deps,
              progress: (progress) => {
                streamedBytes = progress.bytesLoaded;
                deps.progress?.(progress);
              },
            });
          } finally {
            clearInterval(heartbeat);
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
    post({ type: 'ready', storageMode, seedHash12, hydrated: true, cacheHit: true });
    return;
  }

  try {
    const readyBytes = root && storageMode === 'opfs' ? await readReadySeed(root, message.seed.filename) : null;
    const bytes = readyBytes ?? (await fetchFullSeed(message.seed.url, signal));
    await verifySeedBytes(bytes, message.seed, hashFactory);
    const payload = parseSeed(await gunzipBounded(bytes, message.uncompressedSizeBytes));
    if (root && storageMode === 'opfs') await clearSeedMarker(root);

    await hydrate(db!, payload, signal);
    if (signal.aborted) {
      // Committed but aborted: leave no marker so the next boot re-hydrates.
      db?.[Symbol.dispose]();
      db = null;
      post({ type: 'error', code: 'ABORTED', message: 'Seed boot aborted' });
      return;
    }

    hydrated = true;
    if (root && storageMode === 'opfs') await writeSeedMarker(root, seedHash12);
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
}

function query(message: Extract<MainToWorker, { type: 'query' }>): void {
  if (!db) {
    post({ type: 'error', id: message.id, code: 'WASM_TRAP', message: 'RelateDB is not booted' });
    return;
  }
  try {
    assertReadOnlyCypher(message.cypher);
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
