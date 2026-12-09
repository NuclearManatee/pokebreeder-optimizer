// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { REDUCED_MOTION_STORAGE_KEY } from '../state/session-contract';
import { REDUCED_MOTION_QUERY } from './use-media-query';
import { useReducedMotion } from './use-reduced-motion';

function setStored(value: string | null): void {
  if (value === null) localStorage.removeItem(REDUCED_MOTION_STORAGE_KEY);
  else localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, value);
}

function mockSystemPreference(matches: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({ matches: query === REDUCED_MOTION_QUERY && matches, media: query }) as unknown as MediaQueryList
  );
}

beforeEach(() => {
  document.documentElement.dataset.reducedMotion = 'unset';
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useReducedMotion', () => {
  it('reads a stored 1/0 preference and mirrors it onto <html>', () => {
    setStored('1');
    const on = renderHook(() => useReducedMotion());
    expect(on.result.current.reducedMotion).toBe(true);
    expect(document.documentElement.dataset.reducedMotion).toBe('true');
    on.unmount();

    setStored('0');
    const off = renderHook(() => useReducedMotion());
    expect(off.result.current.reducedMotion).toBe(false);
    expect(document.documentElement.dataset.reducedMotion).toBe('false');
  });

  it('accepts the legacy true/false literals too', () => {
    setStored('true');
    expect(renderHook(() => useReducedMotion()).result.current.reducedMotion).toBe(true);
  });

  it('toggles the preference and persists 1/0 on every change', () => {
    setStored('0');
    const { result } = renderHook(() => useReducedMotion());

    act(() => result.current.toggleReducedMotion());
    expect(result.current.reducedMotion).toBe(true);
    expect(localStorage.getItem(REDUCED_MOTION_STORAGE_KEY)).toBe('1');
    expect(document.documentElement.dataset.reducedMotion).toBe('true');

    act(() => result.current.toggleReducedMotion());
    expect(result.current.reducedMotion).toBe(false);
    expect(localStorage.getItem(REDUCED_MOTION_STORAGE_KEY)).toBe('0');
    expect(document.documentElement.dataset.reducedMotion).toBe('false');
  });

  it('falls back to the OS preference when storage has no usable value', () => {
    mockSystemPreference(true);
    setStored('junk');
    expect(renderHook(() => useReducedMotion()).result.current.reducedMotion).toBe(true);
    expect(document.documentElement.dataset.reducedMotion).toBe('true');
  });
});
