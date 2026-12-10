import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  LOCK_RETRIES,
  acquireStorageLock,
  estimateStorage,
  probeOpfsWrite,
  type LockManagerLike,
  type StorageGuardDeps,
} from './storageGuard';

afterEach(() => {
  vi.unstubAllGlobals();
});

interface FakeLockManager extends LockManagerLike {
  held: Set<string>;
  requests: number;
}

/** Minimal Web Locks fake: one holder per name, `ifAvailable` returns null on contention. */
function fakeLocks(): FakeLockManager {
  const held = new Set<string>();
  const manager: FakeLockManager = {
    held,
    requests: 0,
    async request(name, _options, callback) {
      manager.requests += 1;
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
  return manager;
}

function fakeStorage(options: { fail?: 'security' | 'missing'; size?: number } = {}) {
  const files = new Map<string, Uint8Array>();
  if (options.fail === 'missing') return undefined;

  const dir: Record<string, unknown> = {};
  dir.getDirectoryHandle = async () => dir;
  dir.getFileHandle = async (name: string) => ({
    createWritable: async () => ({
      write: async (bytes: Uint8Array) => files.set(name, new Uint8Array(bytes)),
      close: async () => {},
    }),
    getFile: async () => new File([(files.get(name) ?? new Uint8Array()) as unknown as BlobPart], name),
  });
  dir.removeEntry = async (name: string) => files.delete(name);

  return {
    getDirectory: async () => {
      if (options.fail === 'security') throw new DOMException('OPFS disabled', 'SecurityError');
      return dir;
    },
    estimate: async () => ({ quota: 1_000, usage: 100 }),
  } as unknown as StorageGuardDeps['storage'];
}

describe('acquireStorageLock', () => {
  it('acquires and holds the lock until release', async () => {
    const locks = fakeLocks();
    const handle = await acquireStorageLock({ locks });
    expect(handle.acquired).toBe(true);
    expect(locks.held.has('pokebreeder-storage')).toBe(true);

    const second = acquireStorageLock({ locks, retries: 1 });
    await expect(second).resolves.toMatchObject({ acquired: false });

    handle.release();
    await Promise.resolve();
    expect(locks.held.has('pokebreeder-storage')).toBe(false);
  });

  it('retries 3×300 ms on contention before degrading', async () => {
    const locks = fakeLocks();
    const first = await acquireStorageLock({ locks });
    const sleep = vi.fn(async () => {});
    const second = await acquireStorageLock({ locks, sleep });

    expect(second.acquired).toBe(false);
    expect(sleep).toHaveBeenCalledTimes(LOCK_RETRIES - 1);
    expect(sleep).toHaveBeenCalledWith(300);
    first.release();
  });

  it('refuses the OPFS write path when the Web Locks API is missing (R2-B07a1-11)', async () => {
    // Hermeticity: Node >= 21 (root `npm test` runs the `node` environment)
    // exposes a real `navigator.locks`, so the "unavailable" case must hide it
    // explicitly instead of relying on the runtime lacking the API.
    vi.stubGlobal('navigator', { ...navigator, locks: undefined });
    const handle = await acquireStorageLock({ locks: undefined });
    expect(handle.acquired).toBe(false);
  });
});

describe('probeOpfsWrite', () => {
  it('writes and reads back a 1 KB probe', async () => {
    await expect(probeOpfsWrite({ storage: fakeStorage() })).resolves.toEqual({ available: true });
  });

  it('reports SECURITY_ERROR in incognito/restricted storage', async () => {
    await expect(probeOpfsWrite({ storage: fakeStorage({ fail: 'security' }) })).resolves.toEqual({
      available: false,
      reason: 'SECURITY_ERROR',
    });
  });

  it('reports OPFS_UNAVAILABLE without a storage manager', async () => {
    await expect(probeOpfsWrite({ storage: undefined })).resolves.toEqual({
      available: false,
      reason: 'OPFS_UNAVAILABLE',
    });
  });

  it('removes the probe directory itself, not only the probe file (R2-B07a1-13)', async () => {
    const removedEntries: Array<{ name: string; recursive?: boolean }> = [];
    const dir: Record<string, unknown> = {};
    dir.getDirectoryHandle = async () => dir;
    dir.getFileHandle = async () => ({
      createWritable: async () => ({
        write: async () => {},
        close: async () => {},
      }),
      getFile: async () => new File([new Uint8Array(1024) as unknown as BlobPart], 'probe.bin'),
    });
    dir.removeEntry = async () => {};
    const root = {
      getDirectory: async () => rootHandle,
      estimate: async () => ({ quota: 1, usage: 0 }),
    } as unknown as StorageGuardDeps['storage'];
    const rootHandle = {
      getDirectoryHandle: dir.getDirectoryHandle as unknown,
      removeEntry: (name: string, options?: { recursive?: boolean }) => {
        removedEntries.push({ name, ...options });
        return Promise.resolve();
      },
    } as unknown as FileSystemDirectoryHandle;
    await expect(probeOpfsWrite({ storage: root })).resolves.toEqual({ available: true });
    expect(removedEntries).toContainEqual({ name: 'pokedex-probe', recursive: true });
  });

  it('removes the probe directory even when the probe write fails', async () => {
    const removedEntries: Array<{ name: string; recursive?: boolean }> = [];
    const dir: Record<string, unknown> = {};
    dir.getDirectoryHandle = async () => dir;
    dir.getFileHandle = async () => ({
      createWritable: async () => {
        throw new Error('write failed');
      },
      getFile: async () => new File([], 'probe.bin'),
    });
    dir.removeEntry = async () => {};
    const rootHandle = {
      getDirectoryHandle: dir.getDirectoryHandle as unknown,
      removeEntry: (name: string, options?: { recursive?: boolean }) => {
        removedEntries.push({ name, ...options });
        return Promise.resolve();
      },
    } as unknown as FileSystemDirectoryHandle;
    const root = {
      getDirectory: async () => rootHandle,
      estimate: async () => ({ quota: 1, usage: 0 }),
    } as unknown as StorageGuardDeps['storage'];
    await expect(probeOpfsWrite({ storage: root })).resolves.toMatchObject({ available: false });
    expect(removedEntries).toContainEqual({ name: 'pokedex-probe', recursive: true });
  });
});

describe('estimateStorage', () => {
  it('returns quota and usage', async () => {
    await expect(estimateStorage({ storage: fakeStorage() })).resolves.toEqual({ quotaBytes: 1_000, usageBytes: 100 });
  });

  it('degrades to nulls on failure', async () => {
    const storage = {
      getDirectory: async () => {
        throw new Error('nope');
      },
      estimate: async () => {
        throw new Error('nope');
      },
    } as unknown as StorageGuardDeps['storage'];
    await expect(estimateStorage({ storage })).resolves.toEqual({ quotaBytes: null, usageBytes: null });
  });
});
