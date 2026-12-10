import { describe, expect, it } from 'vitest';

import {
  BRAIN_BOOT_STATE_KEY,
  clearBootState,
  isPreviousCrash,
  markCrashed,
  markLoading,
  markReady,
  readBootState,
  resolveCrashSentinel,
} from './crashSentinel';

function makeStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
}

describe('crashSentinel', () => {
  it('reads null when unset', () => {
    expect(readBootState(makeStorage())).toBeNull();
  });

  it('markLoading writes loading', () => {
    const s = makeStorage();
    markLoading(s);
    expect(s.getItem(BRAIN_BOOT_STATE_KEY)).toBe('loading');
    expect(readBootState(s)).toBe('loading');
    expect(isPreviousCrash(s)).toBe(true);
  });

  it('resolveCrashSentinel transitions loading -> crashed', () => {
    const s = makeStorage();
    markLoading(s);
    const res = resolveCrashSentinel(s);
    expect(res.previousCrash).toBe(true);
    expect(res.state).toBe('crashed');
    expect(readBootState(s)).toBe('crashed');
  });

  it('resolveCrashSentinel reports no crash when ready', () => {
    const s = makeStorage();
    markReady(s);
    const res = resolveCrashSentinel(s);
    expect(res.previousCrash).toBe(false);
    expect(res.state).toBe('ready');
  });

  it('clearBootState removes key', () => {
    const s = makeStorage();
    markLoading(s);
    clearBootState(s);
    expect(readBootState(s)).toBeNull();
  });

  it('markCrashed persists crashed', () => {
    const s = makeStorage();
    markCrashed(s);
    expect(readBootState(s)).toBe('crashed');
    expect(isPreviousCrash(s)).toBe(false);
  });

  it('only a stale loading state counts as a crash; crashed/ready do not re-block (R2-B07a2-3)', () => {
    const s = makeStorage();
    markCrashed(s);
    expect(resolveCrashSentinel(s)).toEqual({ previousCrash: false, state: 'crashed' });
    markReady(s);
    expect(resolveCrashSentinel(s)).toEqual({ previousCrash: false, state: 'ready' });
  });

  it('main-thread write discipline: loading is written around a real load and cleared by ready/crashed (R2-B07a2-3)', () => {
    const s = makeStorage();
    // Main thread marks loading before spawning the worker for a real load.
    markLoading(s);
    // Worker ready message → main thread transitions to ready; a later boot
    // must not report a previous crash.
    markReady(s);
    expect(isPreviousCrash(s)).toBe(false);
    // Worker crashed message → blocked on the next boot until opt-in.
    markCrashed(s);
    expect(isPreviousCrash(s)).toBe(false);
    expect(readBootState(s)).toBe('crashed');
  });
});