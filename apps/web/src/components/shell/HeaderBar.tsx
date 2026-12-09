import { BRANDING } from '../../config/branding';
import type { StorageMode } from '../../infra/boot-capabilities';

export interface HeaderBarProps {
  storageMode: StorageMode;
  reducedMotion: boolean;
  onToggleReducedMotion(): void;
  onOpenDiag(): void;
}

/** Rich header rail: unit nameplate, storage badge, reduced-motion toggle and Diag link. */
export function HeaderBar({ storageMode, reducedMotion, onToggleReducedMotion, onOpenDiag }: HeaderBarProps) {
  const storageLabel = storageMode === 'opfs' ? BRANDING.storage.opfs : BRANDING.storage.ram;
  const storageTooltip = storageMode === 'opfs' ? BRANDING.storage.opfsTooltip : BRANDING.storage.ramTooltip;

  return (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-ink-border bg-chassis-surface px-4 py-3">
      <div>
        <p className="font-display text-[11px] font-bold tracking-[0.22em] text-deck-cyan">{BRANDING.unitName}</p>
        <h1 className="font-display text-xl font-bold leading-tight text-ink-light">{BRANDING.title}</h1>
        <p className="font-mono text-[11px] text-ink-muted">{BRANDING.subtitle}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onOpenDiag}
          title={storageTooltip}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 font-mono text-[11px] font-bold text-scope-text shadow-cel-sm hover:brightness-110"
        >
          {storageLabel}
        </button>
        <button
          type="button"
          aria-pressed={reducedMotion}
          onClick={onToggleReducedMotion}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 font-mono text-[11px] font-bold text-ink-light shadow-cel-sm hover:brightness-110"
        >
          [ REDUCED MOTION: {reducedMotion ? 'ON' : 'OFF'} ]
        </button>
        <button
          type="button"
          onClick={onOpenDiag}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-2 font-mono text-[11px] font-bold text-ink-on-warn shadow-cel-sm hover:brightness-110"
        >
          [ DIAG ]
        </button>
      </div>
    </header>
  );
}
