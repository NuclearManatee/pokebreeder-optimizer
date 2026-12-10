import { InfraError } from './errors';
import type { AssetHead } from './r2Client';

/**
 * Atomic, resumable seed streaming (domain-infra-wasm-r2 §3.2):
 * `.part` written with `Range: 206` + `If-Range: ETag`, then promoted to
 * `.ready` only after exact size, gzip magic and streaming SHA-256 match.
 *
 * The `seed_hash` marker is deliberately NOT written here: the worker writes it
 * only after RelateDB hydration commits, so a failed hydration is retried.
 */

export interface Sha256Hasher {
  update(data: Uint8Array): void;
  digest(): string;
}

export interface PartFile {
  size(): Promise<number>;
  read(offset: number, length: number): Promise<Uint8Array>;
  write(offset: number, bytes: Uint8Array): Promise<void>;
  flush(): Promise<void>;
  truncate(size: number): Promise<void>;
  close(): Promise<void>;
}

export interface SeedDescriptor {
  url: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
}

export interface SeedProgress {
  bytesLoaded: number;
  bytesTotal: number;
  resumedFrom: number;
}

export type Sha256Factory = () => Promise<Sha256Hasher> | Sha256Hasher;

export interface SeedStreamDeps {
  head(url: string): Promise<AssetHead>;
  fetchRange(
    url: string,
    options: { offset: number; etag: string; signal?: AbortSignal },
  ): Promise<{ response: Response; restarted: boolean }>;
  openPart(name: string): Promise<PartFile>;
  createSha256: Sha256Factory;
  promote(partName: string, readyName: string): Promise<void>;
  remove(partName: string): Promise<void>;
  progress?(state: SeedProgress): void;
  signal?: AbortSignal;
  /** Cooperative pause: stop after the current chunk but keep `.part` for resume. */
  pause?: { requested: boolean };
  maxAttempts?: number;
  /** Expected leading magic bytes; defaults to gzip (0x1f 0x8b) for the RelateDB seed. */
  magic?: readonly number[];
}

export interface SeedStreamResult {
  resumedFrom: number;
  bytes: number;
}

const GZIP_MAGIC = [0x1f, 0x8b];
/** GGUF magic header (domain-infra-wasm-r2 §3.2): ASCII "GGUF". */
export const GGUF_MAGIC = [0x47, 0x47, 0x55, 0x46];

function abortError(): InfraError {
  return new InfraError('ABORTED', 'Seed streaming aborted by user');
}

async function hashExisting(part: PartFile, hasher: Sha256Hasher, size: number): Promise<void> {
  const chunk = 64 * 1024;
  for (let at = 0; at < size; at += chunk) {
    const bytes = await part.read(at, Math.min(chunk, size - at));
    if (bytes.length === 0) break;
    hasher.update(bytes);
  }
}

/** Validates a complete seed buffer (size, gzip magic, SHA-256) before hydration. */
export async function verifySeedBytes(
  bytes: Uint8Array,
  seed: Pick<SeedDescriptor, 'sizeBytes' | 'sha256'>,
  createSha256: Sha256Factory,
): Promise<void> {
  if (bytes.length !== seed.sizeBytes) {
    throw new InfraError('SEED_INTEGRITY', `Seed size mismatch: expected ${seed.sizeBytes}, got ${bytes.length}`);
  }
  if (bytes[0] !== GZIP_MAGIC[0] || bytes[1] !== GZIP_MAGIC[1]) {
    throw new InfraError('SEED_INTEGRITY', 'Seed is not gzip-compressed (bad magic header)');
  }
  const hasher = await createSha256();
  hasher.update(bytes);
  const digest = hasher.digest().toLowerCase();
  if (digest !== seed.sha256.toLowerCase()) {
    throw new InfraError('SEED_INTEGRITY', `Seed SHA-256 mismatch: expected ${seed.sha256}, got ${digest}`);
  }
}

/** A 206 must describe the range we asked for; a changed ETag means restart. */
function responseMatchesRange(response: Response, offset: number, etag: string): boolean {
  const contentRange = response.headers.get('content-range');
  if (contentRange && !contentRange.startsWith(`bytes ${offset}-`)) return false;
  const responseEtag = response.headers.get('etag');
  if (responseEtag && responseEtag !== etag) return false;
  return true;
}

export interface MemorySeedStreamDeps {
  fetch: typeof fetch;
  progress?(state: { bytesLoaded: number; bytesTotal: number }): void;
  signal?: AbortSignal;
}

/**
 * B07a1-M3 / R2-B07a1-7: the degraded in-memory path (multi-tab, Incognito)
 * cannot hold the storage lock, so it must not write OPFS `.part` files. It
 * streams the seed over the network with per-chunk progress, a transfer-time
 * size cap and abort support. This mode is intentionally NON-RESUMABLE: an
 * abort restarts from zero on the next boot.
 */
export async function streamSeedIntoMemory(
  seed: Pick<SeedDescriptor, 'url' | 'sizeBytes'>,
  deps: MemorySeedStreamDeps,
): Promise<Uint8Array> {
  const response = await deps.fetch(seed.url, { signal: deps.signal });
  if (!response.ok) {
    throw new InfraError('R2_UNREACHABLE', `Seed fetch failed: HTTP ${response.status}`);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    // No streamable body: fall back to a single buffered read (still capped).
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > seed.sizeBytes) {
      throw new InfraError('SEED_INTEGRITY', `Seed exceeds expected size: ${buffer.byteLength} > ${seed.sizeBytes}`);
    }
    return new Uint8Array(buffer);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (deps.signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new InfraError('ABORTED', 'Seed streaming aborted by user');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.length;
    if (total > seed.sizeBytes) {
      await reader.cancel().catch(() => {});
      throw new InfraError('SEED_INTEGRITY', `Seed exceeds expected size: ${total} > ${seed.sizeBytes}`);
    }
    chunks.push(value);
    deps.progress?.({ bytesLoaded: total, bytesTotal: seed.sizeBytes });
  }

  const merged = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    merged.set(chunk, at);
    at += chunk.length;
  }
  return merged;
}

/**
 * Streams a seed into `.part`, resuming from the persisted offset. Existing
 * bytes are re-hashed on resume so the final digest stays valid.
 */
export async function streamSeed(seed: SeedDescriptor, deps: SeedStreamDeps): Promise<SeedStreamResult> {
  const partName = `${seed.filename}.part`;
  const head = await deps.head(seed.url);
  if (!head.etag) throw new InfraError('RANGE_UNSUPPORTED', `R2 asset ${seed.url} exposes no ETag`);
  if (!head.acceptRangesBytes) throw new InfraError('RANGE_UNSUPPORTED', `R2 asset ${seed.url} does not accept ranges`);
  let etag = head.etag;
  const part = await deps.openPart(partName);
  let offset = await part.size();
  if (offset > seed.sizeBytes) {
    // A corrupt/oversized .part can never be promoted and would 416 forever.
    await part.truncate(0);
    offset = 0;
  }
  const resumedFrom = offset;
  let hasher = await deps.createSha256();
  await hashExisting(part, hasher, offset);
  const maxAttempts = deps.maxAttempts ?? 3;
  let attempts = 0;
  let failHandled = false;

  const fail = async (err: unknown): Promise<never> => {
    // R2-B07a1-12: cleanup runs exactly once. A rejection escaping `fail` (e.g.
    // the PAUSED control-flow error) must never re-enter the cleanup pass —
    // a second `fail()` would double-close the handle and re-throw a stale
    // error instead of the caller's.
    if (failHandled) {
      throw err instanceof Error ? err : new Error(String(err));
    }
    failHandled = true;
    await part.close().catch(() => {});
    if (deps.signal?.aborted || (err instanceof InfraError && err.code === 'ABORTED')) {
      await deps.remove(partName).catch(() => {});
      throw abortError();
    }
    if (err instanceof InfraError && err.code === 'SEED_INTEGRITY') {
      await deps.remove(partName).catch(() => {});
    }
    throw err;
  };
  // A fully downloaded .part only needs verification, never another Range.
  while (offset < seed.sizeBytes) {
    if (deps.signal?.aborted) return fail(abortError());
    try {
      const { response, restarted } = await deps.fetchRange(seed.url, { offset, etag, signal: deps.signal });
      if (restarted) {
        // ETag changed: the object was replaced mid-download. Discard the
        // mixed-version prefix instead of concatenating incompatible bytes.
        offset = 0;
        await part.truncate(0);
        hasher = await deps.createSha256();
        // Adopt the replacement object's validator so later resumes do not
        // keep sending the stale If-Range and restarting from zero.
        const nextEtag = response.headers.get('etag');
        if (nextEtag) etag = nextEtag;
      } else if (!responseMatchesRange(response, offset, etag)) {
        await response.body?.cancel().catch(() => {});
        offset = 0;
        await part.truncate(0);
        hasher = await deps.createSha256();
        attempts += 1;
        if (attempts >= maxAttempts) {
          return fail(new InfraError('SEED_INTEGRITY', 'R2 returned a range that does not match the request'));
        }
        continue;
      }

      const reader = response.body?.getReader();
      if (!reader) throw new InfraError('SEED_INTEGRITY', 'Range response has no readable body');

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          await part.write(offset, value);
          hasher.update(value);
          offset += value.length;
          deps.progress?.({ bytesLoaded: offset, bytesTotal: seed.sizeBytes, resumedFrom });
        }
        if (deps.signal?.aborted) {
          await reader.cancel().catch(() => {});
          return fail(abortError());
        }
        if (deps.pause?.requested) {
          await reader.cancel().catch(() => {});
          await part.flush();
          return fail(new InfraError('PAUSED', `Paused at ${offset}/${seed.sizeBytes}`));
        }
      }
      await part.flush();

      if (offset < seed.sizeBytes) {
        // A cleanly ended but short body (proxy cut) is resumable, not corrupt.
        attempts += 1;
        if (attempts >= maxAttempts) {
          // Not corruption: keep the .part so a later resume continues.
          return fail(new InfraError('R2_UNREACHABLE', `Short body at ${offset}/${seed.sizeBytes}`));
        }
        continue;
      }
      break;
    } catch (err) {
      attempts += 1;
      if (deps.signal?.aborted) return fail(abortError());
      if (err instanceof InfraError && ['RANGE_UNSUPPORTED', 'SEED_INTEGRITY', 'PAUSED', 'ABORTED'].includes(err.code)) {
        return fail(err);
      }
      if (attempts >= maxAttempts) {
        const message = err instanceof Error ? err.message : String(err);
        return fail(new Error(`${message} at ${offset}/${seed.sizeBytes}`));
      }
      // Network drop: keep the persisted .part offset and retry the range.
    }
  }

  if (offset !== seed.sizeBytes) {
    return fail(new InfraError('SEED_INTEGRITY', `Seed size mismatch: expected ${seed.sizeBytes}, got ${offset}`));
  }
  if (deps.signal?.aborted) return fail(abortError());
  const expectedMagic = deps.magic ?? GZIP_MAGIC;
  const magic = await part.read(0, expectedMagic.length);
  if (expectedMagic.some((byte, i) => magic[i] !== byte)) {
    return fail(
      new InfraError(
        'SEED_INTEGRITY',
        expectedMagic === GZIP_MAGIC || expectedMagic.join(',') === GZIP_MAGIC.join(',')
          ? 'Seed is not gzip-compressed (bad magic header)'
          : 'Asset has an unexpected magic header',
      ),
    );
  }
  const digest = hasher.digest();
  if (digest.toLowerCase() !== seed.sha256.toLowerCase()) {
    return fail(new InfraError('SEED_INTEGRITY', `Seed SHA-256 mismatch: expected ${seed.sha256}, got ${digest}`));
  }
  if (deps.signal?.aborted) return fail(abortError());

  await part.close();
  await deps.promote(partName, seed.filename);
  return { resumedFrom, bytes: offset };
}

// ---------------------------------------------------------------------------
// Dedicated-worker OPFS adapter (FileSystemSyncAccessHandle).
// ---------------------------------------------------------------------------

export const SEED_DIR = 'pokedex-seed';
export const META_DIR = 'pokedex-meta';
export const SEED_HASH_MARKER = 'pokedex.seed_hash';

interface SyncAccessHandleLike {
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  flush(): void;
  truncate(size: number): void;
  getSize(): number;
  close(): void;
}

interface FileHandleWithMove {
  move?(name: string): Promise<void>;
  createSyncAccessHandle(): Promise<SyncAccessHandleLike>;
  getFile(): Promise<File>;
}

async function directory(root: FileSystemDirectoryHandle, name: string, create = true): Promise<FileSystemDirectoryHandle> {
  return root.getDirectoryHandle(name, { create });
}

export function createSyncPartFile(handle: SyncAccessHandleLike): PartFile {
  return {
    size: async () => handle.getSize(),
    read: async (offset, length) => {
      const buffer = new Uint8Array(length);
      const read = handle.read(buffer, { at: offset });
      return buffer.subarray(0, read);
    },
    write: async (offset, bytes) => {
      const written = handle.write(bytes, { at: offset });
      if (written !== bytes.length) {
        throw new InfraError('SEED_INTEGRITY', `Short OPFS write: ${written}/${bytes.length} bytes at ${offset}`);
      }
    },
    flush: async () => handle.flush(),
    truncate: async (size) => handle.truncate(size),
    close: async () => handle.close(),
  };
}

/** Wires the OPFS directory handles into SeedStreamDeps inside the worker. */
export async function createOpfsSeedDeps(
  root: FileSystemDirectoryHandle,
  base: Omit<SeedStreamDeps, 'openPart' | 'promote' | 'remove'>,
): Promise<SeedStreamDeps> {
  const seedDir = await directory(root, SEED_DIR);

  return {
    ...base,
    async openPart(name) {
      const fileHandle = (await seedDir.getFileHandle(name, { create: true })) as unknown as FileHandleWithMove;
      const sync = await fileHandle.createSyncAccessHandle();
      return createSyncPartFile(sync);
    },
    async promote(partName, readyName) {
      const part = (await seedDir.getFileHandle(partName)) as unknown as FileHandleWithMove;
      if (typeof part.move === 'function') {
        await part.move(readyName);
        return;
      }
      const source = await part.createSyncAccessHandle();
      const targetHandle = (await seedDir.getFileHandle(readyName, { create: true })) as unknown as FileHandleWithMove;
      const target = await targetHandle.createSyncAccessHandle();
      const size = source.getSize();
      const chunk = new Uint8Array(64 * 1024);
      for (let at = 0; at < size; at += chunk.length) {
        const buffer = chunk.subarray(0, Math.min(chunk.length, size - at));
        const read = source.read(buffer, { at });
        target.write(buffer.subarray(0, read), { at });
      }
      target.flush();
      target.close();
      source.close();
      await seedDir.removeEntry(partName);
    },
    async remove(name) {
      await seedDir.removeEntry(name).catch(() => {});
    },
  };
}

/** Reads the persisted seed cache state for `seed_hash` invalidation and diagnostics. */
export interface SeedCacheState {
  partBytes: number;
  /** True when the active seed's `.part` exists, even at zero bytes (R2-B07a1-4). */
  partExists: boolean;
  ready: boolean;
  marker: string | null;
  orphans: number;
}

export async function readSeedCacheState(root: FileSystemDirectoryHandle, filename: string): Promise<SeedCacheState> {
  // Read-only: never create OPFS directories from a tab that may not hold the lock.
  let seedDir: FileSystemDirectoryHandle | null = null;
  let metaDir: FileSystemDirectoryHandle | null = null;
  try {
    seedDir = await directory(root, SEED_DIR, false);
  } catch {
    seedDir = null;
  }
  try {
    metaDir = await directory(root, META_DIR, false);
  } catch {
    metaDir = null;
  }

  let partBytes = 0;
  let partExists = false;
  let ready = false;
  let orphans = 0;
  if (seedDir) {
    for await (const [name, handle] of (seedDir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
      if (name === `${filename}.part` && handle.kind === 'file') {
        // Existence is the orphan signal: a zero-byte leftover `.part` still
        // means an interrupted stream, so it must not read as "no orphans".
        partExists = true;
        const file = await (handle as FileSystemFileHandle).getFile();
        partBytes = file.size;
      } else if (name === filename) {
        ready = true;
      } else if (name.endsWith('.part') && !/\.gguf(\.part)?$/.test(name)) {
        // R2-B07a2-14: GGUF model files share SEED_DIR with the seed; they are
        // not seed orphans (the Brain worker purges its own stale GGUFs).
        orphans += 1;
      }
    }
  }

  let marker: string | null = null;
  try {
    const markerHandle = await metaDir!.getFileHandle(SEED_HASH_MARKER);
    marker = (await (await markerHandle.getFile()).text()).trim();
  } catch {
    marker = null;
  }
  return { partBytes, partExists, ready, marker, orphans };
}

/** Removes GGUF model files from older manifest versions before streaming a new one. */
export async function purgeStaleGgufFiles(root: FileSystemDirectoryHandle, activeFilename: string): Promise<void> {
  try {
    // Collect first: removing entries while iterating the live directory can skip files.
    const stale: string[] = [];
    for await (const [name, handle] of root as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      const isGguf = /\.gguf(\.part)?$/.test(name);
      if (handle.kind === 'file' && isGguf && name !== activeFilename && name !== `${activeFilename}.part`) {
        stale.push(name);
      }
    }
    for (const name of stale) {
      await (root as unknown as { removeEntry(name: string): Promise<void> }).removeEntry(name).catch(() => {});
    }
  } catch {
    // No directory yet.
  }
}

/** Removes seed files from older manifest versions before streaming a new one. */
export async function purgeStaleSeedFiles(root: FileSystemDirectoryHandle, activeFilename: string): Promise<void> {
  try {
    const seedDir = await root.getDirectoryHandle(SEED_DIR, { create: false });
    for await (const [name, handle] of seedDir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      const isSeed = /^pokedex-seed-[a-f0-9]{12}\.json\.gz(\.part)?$/.test(name);
      if (handle.kind === 'file' && isSeed && name !== activeFilename && name !== `${activeFilename}.part`) {
        await seedDir.removeEntry(name).catch(() => {});
      }
    }
  } catch {
    // No seed directory yet.
  }
}

/** Reads the seed hash marker (written only after a committed hydration). */
export async function readSeedMarker(root: FileSystemDirectoryHandle): Promise<string | null> {
  try {
    const meta = await root.getDirectoryHandle(META_DIR, { create: false });
    const handle = await meta.getFileHandle(SEED_HASH_MARKER);
    return (await (await handle.getFile()).text()).trim();
  } catch {
    return null;
  }
}

export async function writeSeedMarker(root: FileSystemDirectoryHandle, seedHash12: string): Promise<void> {
  const meta = await directory(root, META_DIR);
  const handle = await meta.getFileHandle(SEED_HASH_MARKER, { create: true });
  const writable = await handle.createWritable();
  await writable.write(seedHash12);
  await writable.close();
}

export async function clearSeedMarker(root: FileSystemDirectoryHandle): Promise<void> {
  try {
    const meta = await root.getDirectoryHandle(META_DIR, { create: false });
    await meta.removeEntry(SEED_HASH_MARKER);
  } catch {
    // No marker.
  }
}

/** Clears seed files and the hash marker (the user-facing "Clear OPFS cache" path). */
export async function clearSeedCache(root: FileSystemDirectoryHandle): Promise<void> {
  for (const name of [SEED_DIR, META_DIR]) {
    await root.removeEntry(name, { recursive: true }).catch(() => {});
  }
}
