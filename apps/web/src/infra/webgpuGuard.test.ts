import { describe, expect, it } from 'vitest';

import {
  blacklistGpu,
  clearGpuBlacklist,
  createWebGpuWatchdog,
  isGpuBlacklisted,
  isSoftwareAdapter,
  probeWebGpu,
} from './webgpuGuard';

describe('webgpuGuard', () => {
  it('detects SwiftShader and Microsoft Basic Render Driver as software', () => {
    expect(isSoftwareAdapter({ name: 'SwiftShader Device' })).toBe(true);
    expect(isSoftwareAdapter({ vendor: 'Microsoft', name: 'Basic Render Driver' })).toBe(true);
    expect(isSoftwareAdapter({ isFallbackAdapter: true })).toBe(true);
    expect(isSoftwareAdapter({ name: 'Apple GPU' })).toBe(false);
  });

  it('blacklist persists via storage', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    expect(isGpuBlacklisted(storage)).toBe(false);
    blacklistGpu(storage);
    expect(isGpuBlacklisted(storage)).toBe(true);
    clearGpuBlacklist(storage);
    expect(isGpuBlacklisted(storage)).toBe(false);
  });

  it('probeWebGpu returns blacklisted when storage flagged', async () => {
    const storage = { getItem: () => '1', setItem: () => {}, removeItem: () => {} };
    const res = await probeWebGpu({ localStorage: storage });
    expect(res.status).toBe('blacklisted');
  });

  it('probeWebGpu returns unavailable when no gpu', async () => {
    const res = await probeWebGpu({ gpu: null, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
    expect(res.status).toBe('unavailable');
  });

  it('probeWebGpu rejects software adapter', async () => {
    const gpu = {
      requestAdapter: async () => ({
        isFallbackAdapter: true,
        requestAdapterInfo: async () => ({ isFallbackAdapter: true, description: 'SwiftShader' }),
      }),
    };
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const res = await probeWebGpu({ gpu, localStorage: storage });
    expect(res.status).toBe('software-rejected');
  });

  it('probeWebGpu returns hardware for real adapter', async () => {
    const gpu = {
      requestAdapter: async () => ({
        isFallbackAdapter: false,
        requestAdapterInfo: async () => ({ isFallbackAdapter: false, description: 'Apple GPU', vendor: 'Apple' }),
      }),
    };
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const res = await probeWebGpu({ gpu, localStorage: storage });
    expect(res.status).toBe('hardware');
  });

  it('watchdog fires after timeout', () => {
    let fired = false;
    const wd = createWebGpuWatchdog({ timeoutMs: 10, onTimeout: () => { fired = true; }, setTimeoutFn: (cb, ms) => setTimeout(cb, ms), clearTimeoutFn: (id) => clearTimeout(id) });
    wd.start();
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(fired).toBe(true);
        expect(wd.fired).toBe(true);
        resolve();
      }, 50);
    });
  });

  it('watchdog cancel prevents fire', () => {
    let fired = false;
    const wd = createWebGpuWatchdog({ timeoutMs: 1000, onTimeout: () => { fired = true; }, setTimeoutFn: (cb, ms) => setTimeout(cb, ms), clearTimeoutFn: (id) => clearTimeout(id) });
    wd.start();
    wd.cancel();
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(fired).toBe(false);
        resolve();
      }, 50);
    });
  });

  it('can be re-armed after firing (watchdog recovery semantics, R2-B07a2-4)', () => {
    const fired: number[] = [];
    let scheduled: (() => void) | null = null;
    const timers = {
      setTimeoutFn: (cb: () => void) => {
        scheduled = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: () => {
        scheduled = null;
      },
    };
    const wd = createWebGpuWatchdog({ timeoutMs: 12_000, onTimeout: () => fired.push(1), ...timers });
    wd.start();
    scheduled!();
    expect(wd.fired).toBe(true);
    expect(fired).toHaveLength(1);

    // The worker recreates the watchdog for the CPU-WASM recovery attempt.
    wd.start();
    scheduled!();
    expect(fired).toHaveLength(2);
  });
});