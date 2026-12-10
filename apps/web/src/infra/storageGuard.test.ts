import { describe, expect, it, vi } from 'vitest';

import {
  LOCK_RETRIES,
  acquireStorageLock,
  estimateStorage,
  probeOpfsWrite,
  type LockManagerLike,
  type StorageGuardDeps,
} from './storageGuard';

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

  it('is best-effort when the Web Locks API is missing', async () => {
    await expect(acquireStorageLock({ locks: undefined })).resolves.toMatchObject({ acquired: true });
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
