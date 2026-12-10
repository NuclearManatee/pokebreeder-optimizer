// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRafCoalescer, useRafText, type RafScheduler } from './use-raf-stream';

function manualScheduler() {
  let next = 1;
  const queued = new Map<number, () => void>();
  const scheduler: RafScheduler = {
    request(callback) {
      const id = next++;
      queued.set(id, callback);
      return id;
    },
    cancel(id) {
      queued.delete(id);
    },
  };
  return {
    scheduler,
    runFrames() {
      const callbacks = [...queued.values()];
      queued.clear();
      for (const callback of callbacks) callback();
    },
    get pending() {
      return queued.size;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('B09a · rAF streaming throttle', () => {
  it('coalesces many token pushes into a single flush per frame', () => {
    const frames = manualScheduler();
    const flushed: string[] = [];
    const coalescer = createRafCoalescer((text) => flushed.push(text), frames.scheduler);

    coalescer.push('Hel');
    coalescer.push('lo ');
    coalescer.push('world');
    expect(flushed).toEqual([]);
    expect(frames.pending).toBe(1);

    frames.runFrames();
    expect(flushed).toEqual(['Hello world']);
  });

  it('flush() drains immediately and cancel() discards pending text', () => {
    const frames = manualScheduler();
    const flushed: string[] = [];
    const coalescer = createRafCoalescer((text) => flushed.push(text), frames.scheduler);

    coalescer.push('keep');
    coalescer.flush();
    expect(flushed).toEqual(['keep']);

    coalescer.push('drop');
    coalescer.cancel();
    frames.runFrames();
    expect(flushed).toEqual(['keep']);
  });

  it('useRafText throttles rapid text updates to one render per frame', () => {
    const frames = manualScheduler();
    vi.stubGlobal('requestAnimationFrame', frames.scheduler.request);
    vi.stubGlobal('cancelAnimationFrame', frames.scheduler.cancel);

    const { result, rerender } = renderHook(({ text }) => useRafText(text), {
      initialProps: { text: 'a' },
    });
    act(() => frames.runFrames());
    expect(result.current).toBe('a');

    rerender({ text: 'ab' });
    rerender({ text: 'abc' });
    expect(result.current).toBe('a');

    act(() => frames.runFrames());
    expect(result.current).toBe('abc');
  });
});
