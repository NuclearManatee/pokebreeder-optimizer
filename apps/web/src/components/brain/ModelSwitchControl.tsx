import type { ReactNode } from 'react';

import type { BrainStatus, BrainTier } from '../../state/brainStore';

export interface ModelSwitchControlProps {
  /** Locally selected tier; changing it never downloads, purges or switches. */
  selectedTier: BrainTier;
  status: BrainStatus;
  notice?: string | null;
  onSelect(tier: BrainTier): void;
}

/**
 * Single-choice tier selector inside the BRAIN manual (UX spec items 5/8). The
 * user-visible label for the internal `plus` tier is "Smart Brain"; the tier id
 * and the manifest `brain_plus` entry stay unchanged. Buttons only select: the
 * commit happens in [ INSERT AND BOOT ].
 */
const TIERS: ReadonlyArray<{ id: BrainTier; label: string }> = [
  { id: 'silly', label: 'Silly Brain' },
  { id: 'plus', label: 'Smart Brain' },
];

const EXPLANATION = 'Silly Brain uses a generic model. Smart Brain uses a fine-tuned model.';

const REPLACEMENT_COPY =
  'Changing models stops the current inference and removes the current model before downloading the selected model. Only one model is kept to avoid doubling storage use.';

export function ModelSwitchControl({ selectedTier, status, notice, onSelect }: ModelSwitchControlProps): ReactNode {
  const busy = status === 'downloading' || status === 'warming' || status === 'preflight' || status === 'safe-guard';
  // Explanation is owed whenever a model is currently loaded: committing a
  // different tier replaces it (single-slot OPFS storage).
  const modelLoaded = status === 'online' || status === 'resumable';

  return (
    <div className="space-y-2" data-testid="brain-model-selection">
      <div role="group" aria-label="Brain model tier" className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap">
        {TIERS.map((entry) => {
          const selected = entry.id === selectedTier;
          return (
            <button
              key={entry.id}
              type="button"
              data-testid={`brain-switch-${entry.id}`}
              aria-pressed={selected}
              disabled={busy}
              onClick={() => onSelect(entry.id)}
              className={`flex min-h-11 items-center rounded-sm border-2 border-ink-border px-3 py-1 font-mono text-xs font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text disabled:cursor-not-allowed disabled:opacity-50 ${
                selected ? 'bg-status-warn text-ink-on-warn' : 'bg-chassis-surface text-ink-light'
              }`}
            >
              [ {entry.label} ]
            </button>
          );
        })}
      </div>
      <p data-testid="brain-model-explanation" className="font-mono text-[11px] text-ink-muted">
        {EXPLANATION}
      </p>
      {modelLoaded ? (
        <p data-testid="brain-switch-replacement" className="font-mono text-[11px] text-ink-muted">
          {REPLACEMENT_COPY}
        </p>
      ) : null}
      {notice ? (
        <p data-testid="brain-purge-notice" role="status" aria-live="polite" className="font-mono text-[11px] text-status-warn">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
