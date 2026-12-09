// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useHotkeys, type HotkeyHandlers } from './use-hotkeys';

function dispatchKey(init: KeyboardEventInit, target: EventTarget = document.body): boolean {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function makeHandlers(): Required<HotkeyHandlers> {
  return { onFocusPrompt: vi.fn(), onRun: vi.fn(), onEscape: vi.fn() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useHotkeys', () => {
  it('focuses the prompt on "/" outside text inputs and consumes the event', () => {
    const handlers = makeHandlers();
    renderHook(() => useHotkeys(handlers));

    expect(dispatchKey({ key: '/' })).toBe(true);
    expect(handlers.onFocusPrompt).toHaveBeenCalledTimes(1);
    expect(handlers.onRun).not.toHaveBeenCalled();
    expect(handlers.onEscape).not.toHaveBeenCalled();
  });

  it('ignores "/" while typing or with a modifier', () => {
    const handlers = makeHandlers();
    renderHook(() => useHotkeys(handlers));

    for (const tag of ['input', 'textarea', 'select'] as const) {
      const target = document.createElement(tag);
      document.body.append(target);
      expect(dispatchKey({ key: '/' }, target)).toBe(false);
      target.remove();
    }
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    // jsdom does not implement HTMLElement.isContentEditable; browsers do.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    document.body.append(editable);
    expect(dispatchKey({ key: '/' }, editable)).toBe(false);
    editable.remove();

    for (const modifier of ['ctrlKey', 'metaKey', 'altKey'] as const) {
      expect(dispatchKey({ key: '/', [modifier]: true })).toBe(false);
    }
    expect(handlers.onFocusPrompt).not.toHaveBeenCalled();
  });

  it('runs the editor on Ctrl+Enter and Cmd+Enter, and closes on Escape', () => {
    const handlers = makeHandlers();
    renderHook(() => useHotkeys(handlers));

    dispatchKey({ key: 'Enter', ctrlKey: true });
    dispatchKey({ key: 'Enter', metaKey: true });
    expect(handlers.onRun).toHaveBeenCalledTimes(2);

    dispatchKey({ key: 'Escape' });
    expect(handlers.onEscape).toHaveBeenCalledTimes(1);
    expect(handlers.onFocusPrompt).not.toHaveBeenCalled();
  });

  it('does not throw when a handler is absent', () => {
    renderHook(() => useHotkeys({}));
    expect(() => {
      dispatchKey({ key: '/' });
      dispatchKey({ key: 'Enter', ctrlKey: true });
      dispatchKey({ key: 'Escape' });
    }).not.toThrow();
  });

  it('ignores events another listener already default-prevented', () => {
    const handlers = makeHandlers();
    renderHook(() => useHotkeys(handlers));
    const preventFirst = (event: KeyboardEvent): void => event.preventDefault();
    document.addEventListener('keydown', preventFirst, true);
    try {
      dispatchKey({ key: '/' });
      dispatchKey({ key: 'Enter', ctrlKey: true });
      dispatchKey({ key: 'Escape' });
    } finally {
      document.removeEventListener('keydown', preventFirst, true);
    }

    expect(handlers.onFocusPrompt).not.toHaveBeenCalled();
    expect(handlers.onRun).not.toHaveBeenCalled();
    expect(handlers.onEscape).not.toHaveBeenCalled();
  });

  it('removes its listener on unmount', () => {
    const handlers = makeHandlers();
    const { unmount } = renderHook(() => useHotkeys(handlers));
    unmount();

    dispatchKey({ key: '/' });
    dispatchKey({ key: 'Escape' });
    expect(handlers.onFocusPrompt).not.toHaveBeenCalled();
    expect(handlers.onEscape).not.toHaveBeenCalled();
  });
});
