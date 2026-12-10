/**
 * Crash-Sentinel (domain-infra-wasm-r2 §3.3): persists `brain_boot_state`
 * transitions so a Jetsam/LMK kill mid-load blocks auto-retry on next boot.
 *
 * Write discipline: `'loading'` is written only around a real load; a prior
 * `'loading'` state is treated as a crash and transitions to `'crashed'`.
 */

export type BrainBootState = 'loading' | 'ready' | 'crashed' | null;

export const BRAIN_BOOT_STATE_KEY = 'brain_boot_state';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined;

function storageOf(s?: StorageLike): StorageLike {
  return s ?? null;
}

export function readBootState(storage?: StorageLike): BrainBootState {
  const s = storageOf(storage);
  const value = s?.getItem?.(BRAIN_BOOT_STATE_KEY) ?? null;
  if (value === 'loading' || value === 'ready' || value === 'crashed') return value;
  return null;
}

export function isPreviousCrash(storage?: StorageLike): boolean {
  return readBootState(storage) === 'loading';
}

export function markLoading(storage?: StorageLike): void {
  storageOf(storage)?.setItem?.(BRAIN_BOOT_STATE_KEY, 'loading');
}

export function markReady(storage?: StorageLike): void {
  storageOf(storage)?.setItem?.(BRAIN_BOOT_STATE_KEY, 'ready');
}

export function markCrashed(storage?: StorageLike): void {
  storageOf(storage)?.setItem?.(BRAIN_BOOT_STATE_KEY, 'crashed');
}

export function clearBootState(storage?: StorageLike): void {
  storageOf(storage)?.removeItem?.(BRAIN_BOOT_STATE_KEY);
}

export interface CrashSentinelResolution {
  previousCrash: boolean;
  state: BrainBootState;
}

/**
 * Resolves the sentinel on boot. A prior `'loading'` state is a crash: it is
 * transitioned to `'crashed'` and reported so auto-load is blocked.
 */
export function resolveCrashSentinel(storage?: StorageLike): CrashSentinelResolution {
  const state = readBootState(storage);
  if (state === 'loading') {
    markCrashed(storage);
    return { previousCrash: true, state: 'crashed' };
  }
  return { previousCrash: false, state };
}