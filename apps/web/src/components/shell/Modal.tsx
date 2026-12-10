import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';

/**
 * Shared focus-trapped dialog primitive (domain-ui-design-system §3.4).
 *
 * Contract:
 * - `role="dialog" aria-modal="true" aria-labelledby={titleId}`
 * - backdrop + Escape dismissal
 * - full Tab / Shift+Tab focus trapping with focus restoration to the invoker
 * - unmounts completely while `open === false`
 * - optional `footer` slot; callers own all interactive controls (no nesting here)
 */
export interface ModalProps {
  open: boolean;
  /** `id` of an element rendered inside `children` that names the dialog. */
  titleId: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function Modal({ open, titleId, onClose, children, footer, className }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;

    const focusableElements = (): HTMLElement[] =>
      Array.from(dialog?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []).filter(
        (element) => element.getAttribute('aria-hidden') !== 'true' && element.getAttribute('tabindex') !== '-1'
      );

    const initialTarget = focusableElements()[0] ?? dialog;
    initialTarget?.focus();

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;

      // A closed/unmounted dialog must never swallow Tab navigation; the trap
      // only applies while this modal is actually rendered and connected.
      if (!dialog?.isConnected) return;

      // Own Tab entirely so userEvent/browser focus movement cannot escape the trap.
      event.preventDefault();
      const items = focusableElements();
      const active = document.activeElement;

      if (items.length === 0) {
        dialog?.focus();
        return;
      }

      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) {
        dialog?.focus();
        return;
      }

      if (event.shiftKey) {
        if (!dialog?.contains(active) || active === first || active === dialog) {
          last.focus();
          return;
        }
        const index = items.indexOf(active as HTMLElement);
        (items[index > 0 ? index - 1 : 0] ?? first).focus();
        return;
      }

      if (!dialog?.contains(active) || active === last) {
        first.focus();
        return;
      }
      const index = items.indexOf(active as HTMLElement);
      (items[index >= 0 && index < items.length - 1 ? index + 1 : 0] ?? first).focus();
    }

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      previouslyFocused?.focus();
    };
  }, [open]);

  function handleBackdropClick(event: MouseEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget) onCloseRef.current();
  }

  if (!open) return null;

  return (
    <div
      data-testid="modal-backdrop"
      onClick={handleBackdropClick}
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-chassis-bg/85 p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`cel-frame flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden bg-chassis-surface ${className ?? ''}`}
      >
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer !== undefined ? (
          <div className="flex flex-wrap justify-end gap-2 border-t-2 border-ink-border bg-chassis-bg p-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
