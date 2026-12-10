import { BRANDING } from '../../config/branding';

export interface HeaderBarProps {
  onOpenDiag(): void;
}

/** Compact nameplate with secondary system controls inside the information dialog. */
export function HeaderBar({ onOpenDiag }: HeaderBarProps) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-ink-border bg-chassis-surface px-4 py-3">
      <div>
        <h1 className="font-display text-xl font-bold leading-tight text-ink-light">{BRANDING.title}</h1>
        <p className="font-mono text-[11px] text-ink-muted">{BRANDING.subtitle}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onOpenDiag}
          aria-label="Information and diagnostics"
          aria-haspopup="dialog"
          title="Information and diagnostics"
          className="min-h-11 min-w-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 font-mono text-sm font-bold text-ink-light shadow-cel-sm hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text"
        >
          [i]
        </button>
      </div>
    </header>
  );
}
