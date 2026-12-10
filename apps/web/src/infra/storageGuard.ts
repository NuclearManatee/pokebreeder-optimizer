/**
 * Single-writer storage discipline (domain-infra-wasm-r2 §3.3).
 *
 * Only the tab holding the `pokebreeder-storage` Web Lock may touch writable
 * OPFS sync access handles. Every other tab degrades to in-memory storage and
 * surfaces the multi-tab banner instead of throwing NoModificationAllowedError.
 */

export const STORAGE_LOCK_NAME = 'pokebreeder-storage';
export const LOCK_RETRIES = 3;
export const LOCK_RETRY_DELAY_MS = 300;

/** Minimal structural view of the Web Locks API so tests can inject a fake. */
export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

export interface StorageGuardDeps {
  locks?: LockManagerLike | undefined;
  storage?: Pick<StorageManager, 'getDirectory' | 'estimate'> | undefined;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  retryDelayMs?: number;
}

export interface StorageLockHandle {
  acquired: boolean;
  release(): void;
}

let heldLock: StorageLockHandle | null = null;

/** Releases the tab-lifetime storage lock (SPA route unmount / tests). */
export function releaseStorageLock(): void {
  heldLock?.release();
  heldLock = null;
}

export function isWebLocksAvailable(deps: StorageGuardDeps = {}): boolean {
  return Boolean(deps.locks ?? browserLocks());
}

const noopRelease = (): void => {};

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function browserLocks(): LockManagerLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return navigator.locks as unknown as LockManagerLike | undefined;
}

function browserStorage(): StorageGuardDeps['storage'] {
  if (typeof navigator === 'undefined') return undefined;
  return navigator.storage;
}

/**
 * Acquires (and holds) the exclusive storage lock for the lifetime of the tab.
 * Retries 3 × 300 ms by default, then reports `acquired: false`.
 */
export async function acquireStorageLock(deps: StorageGuardDeps = {}): Promise<StorageLockHandle> {
  const locks = deps.locks ?? browserLocks();
  const sleep = deps.sleep ?? defaultSleep;
  const retries = deps.retries ?? LOCK_RETRIES;
  const retryDelayMs = deps.retryDelayMs ?? LOCK_RETRY_DELAY_MS;

  if (!locks) {
    // R2-B07a1-11: without the Web Locks API there is no single-writer
    // guarantee, so the tab must never open writable OPFS sync handles.
    // Report the lock as not acquired — every caller degrades to in-memory
    // and `preflightEyes` adds the LOCKS_UNAVAILABLE warning.
    return { acquired: false, release: noopRelease };
  }

  for (let attempt = 0; attempt < retries; attempt += 1) {
    let releaseHold: (() => void) | undefined;
    let settleAcquired: (value: boolean) => void = () => {};
    const acquired = new Promise<boolean>((resolve) => {
      settleAcquired = resolve;
    });

    const held = locks.request(STORAGE_LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) {
        settleAcquired(false);
        return undefined;
      }
      settleAcquired(true);
      return new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
    });
    // The request promise only settles when the lock is released; never leave
    // a rejection unhandled.
    void Promise.resolve(held).catch(() => {});

    if (await acquired) {
      const wrapped: StorageLockHandle = {
        acquired: true,
        release: () => {
          releaseHold?.();
          if (heldLock === wrapped) heldLock = null;
        },
      };
      heldLock = wrapped;
      return wrapped;
    }
    if (attempt < retries - 1) await sleep(retryDelayMs);
  }

  return { acquired: false, release: noopRelease };
}

export type OpfsProbeReason = 'OPFS_UNAVAILABLE' | 'SECURITY_ERROR' | 'QUOTA_EXCEEDED' | 'UNKNOWN';

export interface OpfsProbeResult {
  available: boolean;
  reason?: OpfsProbeReason;
}

const PROBE_DIR = 'pokedex-probe';
const PROBE_FILE = 'probe.bin';
const PROBE_BYTES = 1024;

/**
 * 1 KB read/write probe on the page thread. The domain's `createSyncAccessHandle`
 * probe runs in the dedicated worker during `RelateDb.open('opfs://…')`; a sync
 * handle is not available on the page thread, so this probes async writability
 * and the worker's open is the authoritative sync-handle check.
 */
export async function probeOpfsWrite(deps: StorageGuardDeps = {}): Promise<OpfsProbeResult> {
  const storage = deps.storage ?? browserStorage();
  if (!storage?.getDirectory) return { available: false, reason: 'OPFS_UNAVAILABLE' };

  let dir: FileSystemDirectoryHandle | undefined;
  let writable: FileSystemWritableFileStream | undefined;
  try {
    const root = await storage.getDirectory();
    dir = await root.getDirectoryHandle(PROBE_DIR, { create: true });
    const fileHandle = await dir.getFileHandle(PROBE_FILE, { create: true });
    writable = await fileHandle.createWritable();
    await writable.write(new Uint8Array(PROBE_BYTES));
    await writable.close();
    writable = undefined;
    const file = await fileHandle.getFile();
    if (file.size !== PROBE_BYTES) return { available: false, reason: 'OPFS_UNAVAILABLE' };
    return { available: true };
  } catch (err) {
    await writable?.abort().catch(() => {});
    const name =
      typeof err === 'object' && err !== null && 'name' in err ? String((err as { name: unknown }).name) : '';
    if (name === 'SecurityError') return { available: false, reason: 'SECURITY_ERROR' };
    if (name === 'QuotaExceededError') return { available: false, reason: 'QUOTA_EXCEEDED' };
    return { available: false, reason: 'UNKNOWN' };
  } finally {
    await dir?.removeEntry(PROBE_FILE).catch(() => {});
    // R2-B07a1-13: take the whole probe directory with it so repeated boots
    // never litter the OPFS root, and the "Clear OPFS cache" path stays clean.
    try {
      const root = await storage.getDirectory();
      await root.removeEntry(PROBE_DIR, { recursive: true });
    } catch {
      // Root already gone / restricted: nothing more to clean.
    }
  }
}

export interface StorageEstimate {
  quotaBytes: number | null;
  usageBytes: number | null;
}

export async function estimateStorage(deps: StorageGuardDeps = {}): Promise<StorageEstimate> {
  const storage = deps.storage ?? browserStorage();
  if (!storage?.estimate) return { quotaBytes: null, usageBytes: null };
  try {
    const { quota, usage } = await storage.estimate();
    return { quotaBytes: quota ?? null, usageBytes: usage ?? null };
  } catch {
    return { quotaBytes: null, usageBytes: null };
  }
}
