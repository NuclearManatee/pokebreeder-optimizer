import type { ReactNode } from 'react';

import type { BrainStatus, BrainTier } from '../../state/brainStore';

export interface ModelSwitchControlProps {
  tier: BrainTier;
  status: BrainStatus;
  notice?: string | null;
  onSwitch(tier: BrainTier): void;
}

const TIERS: ReadonlyArray<{ id: BrainTier; label: string }> = [
  { id: 'silly', label: 'SILLY BRAIN' },
  { id: 'plus', label: 'BRAIN PLUS' },
];

/** Silly <-> Plus selector; switching purges the stale OPFS model hash first. */
export function ModelSwitchControl({ tier, status, notice, onSwitch }: ModelSwitchControlProps): ReactNode {
  const busy = status === 'downloading' || status === 'warming' || status === 'preflight';

  return (
    <div className="space-y-1">
      <div role="group" aria-label="Brain model tier" className="flex flex-wrap gap-1.5">
        {TIERS.map((entry) => {
          const active = entry.id === tier;
          return (
            <button
              key={entry.id}
              type="button"
              data-testid={`brain-switch-${entry.id}`}
              aria-pressed={active}
              disabled={busy}
              onClick={() => onSwitch(entry.id)}
              className={`min-h-11 rounded-sm border-2 border-ink-border px-2 font-mono text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-50 ${
                active ? 'bg-status-warn text-ink-on-warn' : 'bg-chassis-surface text-ink-light'
              }`}
            >
              [ {entry.label} ]
            </button>
          );
        })}
      </div>
      {notice ? (
        <p data-testid="brain-purge-notice" role="status" aria-live="polite" className="font-mono text-[11px] text-status-warn">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
