import { useEffect, useRef, useState } from 'react';

export interface RafScheduler {
  request(callback: () => void): number;
  cancel(id: number): void;
}

const defaultScheduler: RafScheduler = {
  request: (callback) =>
    typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(callback) : (setTimeout(callback, 16) as unknown as number),
  cancel: (id) =>
    typeof cancelAnimationFrame !== 'undefined' ? cancelAnimationFrame(id) : clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
};

export interface RafCoalescer {
  push(chunk: string): void;
  flush(): void;
  cancel(): void;
}

/**
 * Coalesces many token chunks into one flush per animation frame
 * (domain-ui-decoupling §3.2 keeps streaming off the React render path).
 */
export function createRafCoalescer(
  onFlush: (text: string) => void,
  scheduler: RafScheduler = defaultScheduler
): RafCoalescer {
  let buffer = '';
  let frame: number | null = null;

  const runFlush = (): void => {
    frame = null;
    if (buffer.length === 0) return;
    const text = buffer;
    buffer = '';
    onFlush(text);
  };

  return {
    push(chunk) {
      buffer += chunk;
      if (frame === null) frame = scheduler.request(runFlush);
    },
    flush() {
      if (frame !== null) {
        scheduler.cancel(frame);
        frame = null;
      }
      runFlush();
    },
    cancel() {
      if (frame !== null) scheduler.cancel(frame);
      frame = null;
      buffer = '';
    },
  };
}

/** Throttles a fast-changing accumulated string to at most one state update per frame. */
export function useRafText(text: string): string {
  const [rendered, setRendered] = useState(text);
  const latest = useRef(text);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    latest.current = text;
    if (typeof requestAnimationFrame === 'undefined') {
      setRendered(text);
      return;
    }
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setRendered(latest.current);
    });
  }, [text]);

  useEffect(
    () => () => {
      if (frame.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(frame.current);
      }
      frame.current = null;
    },
    []
  );

  return rendered;
}
