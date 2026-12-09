import { useEffect } from 'react';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target.isContentEditable ||
    target.getAttribute('contenteditable') === 'true'
  );
}

export interface HotkeyHandlers {
  /** Focuses the single-shot prompt (`/` outside text inputs). */
  onFocusPrompt?: () => void;
  /** Runs the active editor (`Ctrl/Cmd+Enter`). */
  onRun?: () => void;
  /** Closes the topmost overlay; only fires when no overlay consumed the event. */
  onEscape?: () => void;
}

/** Global keyboard shortcuts from domain-ui-design-system §3.4. */
export function useHotkeys(handlers: HotkeyHandlers): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      if (event.key === '/' && !isTypingTarget(event.target) && !event.ctrlKey && !event.metaKey && !event.altKey) {
        handlers.onFocusPrompt?.();
        event.preventDefault();
        return;
      }

      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && handlers.onRun) {
        handlers.onRun();
        return;
      }

      if (event.key === 'Escape' && handlers.onEscape) {
        handlers.onEscape();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [handlers]);
}
