import { useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_SETTINGS, type SessionSettings } from '@pokebreeder/core';

import { APP_META } from '../../config/app-meta';
import { BRANDING } from '../../config/branding';
import type { EyesRuntimeStatus } from '../../infra/create-web-engine';
import { useSession } from '../../state/sessionStore';
import { Modal } from './Modal';

/** R2-B08b-5: the storage readout reflects the engine's real storage mode. */
function readRuntimeStorageLabel(engine: ReturnType<typeof useSession>['engine']): string {
  const withStatus = engine as Partial<{ getEyesRuntimeStatus?: () => EyesRuntimeStatus }>;
  const status =
    typeof withStatus.getEyesRuntimeStatus === 'function' ? withStatus.getEyesRuntimeStatus() : null;
  if (!status) return BRANDING.storage.ram;
  if (status.storageMode === 'opfs') return BRANDING.storage.opfs;
  if (status.storageMode === 'in-memory') return `${BRANDING.storage.ram} (EPHEMERAL)`;
  return BRANDING.storage.ram;
}

export interface MachineSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

const TITLE_ID = 'machine-settings-title';

interface ToggleProps {
  label: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}

function Toggle({ label, description, checked, onToggle }: ToggleProps): ReactNode {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-border/60 py-2">
      <div className="min-w-0">
        <p className="font-mono text-xs font-bold text-ink-light">{label}</p>
        <p className="font-mono text-[11px] text-ink-muted">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        onClick={onToggle}
        className="min-h-11 min-w-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 font-mono text-xs font-bold text-ink-light hover:brightness-110"
      >
        {checked ? 'ON' : 'OFF'}
      </button>
    </div>
  );
}

/**
 * The ONLY UI surface permitted to write `SessionSettings`, exclusively via
 * `useSession().saveSettings` (domain-ui-decoupling §3.1).
 */
export function MachineSettingsModal({ open, onClose }: MachineSettingsModalProps) {
  const session = useSession();
  const [draft, setDraft] = useState<SessionSettings>(() => ({ ...session.settings }));

  useEffect(() => {
    if (!open) return;
    setDraft({ ...session.settings });
  }, [
    open,
    session.settings.maxHops,
    session.settings.allowMirrorHerb,
    session.settings.allowDitto,
    session.settings.forbidTrade,
    session.settings.forbidEvoItems,
  ]);

  function patch(next: Partial<SessionSettings>): void {
    setDraft((current) => ({ ...current, ...next }));
  }

  function apply(): void {
    session.saveSettings({ ...draft });
    onClose();
  }

  function resetDefaults(): void {
    setDraft({ ...DEFAULT_SETTINGS });
  }

  const footer: ReactNode = (
    <>
      <button
        type="button"
        onClick={resetDefaults}
        className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
      >
        [ RESET DEFAULTS ]
      </button>
      <button
        type="button"
        onClick={onClose}
        className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
      >
        [ CANCEL ]
      </button>
      <button
        type="button"
        onClick={apply}
        className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn hover:brightness-110"
      >
        [ APPLY SETTINGS ]
      </button>
    </>
  );

  return (
    <Modal open={open} titleId={TITLE_ID} onClose={onClose} footer={footer}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={TITLE_ID} className="font-display text-base font-bold tracking-[0.12em] text-deck-cyan uppercase">
          Machine Settings · Session Defaults
        </h2>
        <span className="font-mono text-[11px] text-ink-muted">LOCALSTORAGE · PERSISTED</span>
      </div>

      <details className="mt-3 rounded-sm border-2 border-ink-border bg-chassis-bg p-3">
        <summary className="cursor-pointer font-display text-xs font-bold text-ink-light">Local-Only &amp; Storage</summary>
        <p className="mt-1 font-mono text-[11px] text-ink-muted">{BRANDING.localStorageNotice}</p>
      </details>

      <section aria-labelledby="machine-settings-diagnostics" className="mt-3">
        <h3 id="machine-settings-diagnostics" className="font-display text-xs font-bold text-ink-light">
          Diagnostic Snapshot
        </h3>
        <dl className="mt-1 rounded-sm border-2 border-ink-border bg-chassis-bg p-3 font-mono text-[11px]">
          <div className="flex flex-wrap justify-between gap-2 border-b border-ink-border/60 py-1">
            <dt className="text-ink-muted">build label</dt>
            <dd className="text-ink-light">{APP_META.buildLabel}</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-2 border-b border-ink-border/60 py-1">
            <dt className="text-ink-muted">storage mode</dt>
            <dd className="text-ink-light">
              {readRuntimeStorageLabel(session.engine)}
            </dd>
          </div>
          <div className="flex flex-wrap justify-between gap-2 py-1">
            <dt className="text-ink-muted">contract_version</dt>
            <dd className="text-ink-light">
              {APP_META.contractVersion ?? BRANDING.diag.contractVersionUnavailable}
            </dd>
          </div>
        </dl>
        <button
          type="button"
          onClick={() => void session.clearAllCache()}
          className="mt-2 min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
        >
          [ CLEAR LOCAL CACHE ]
        </button>
      </section>

      <section aria-labelledby="machine-settings-constraints" className="mt-3">
        <h3 id="machine-settings-constraints" className="font-display text-xs font-bold text-ink-light">
          Persistent Constraint Defaults
        </h3>
        <div className="mt-1 rounded-sm border-2 border-ink-border bg-chassis-bg p-3">
          <label htmlFor="machine-settings-max-hops" className="font-mono text-xs font-bold text-ink-light">
            Max Hops (1–3 · Settings-only):
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Decrease max hops"
              onClick={() => patch({ maxHops: Math.max(1, draft.maxHops - 1) as SessionSettings['maxHops'] })}
              className="min-h-11 min-w-11 rounded-sm border-2 border-ink-border bg-chassis-surface font-mono text-xs font-bold text-ink-light hover:brightness-110"
            >
              [ - ]
            </button>
            <input
              id="machine-settings-max-hops"
              type="range"
              min={1}
              max={3}
              step={1}
              value={draft.maxHops}
              onChange={(event) => patch({ maxHops: Number(event.target.value) as SessionSettings['maxHops'] })}
              className="min-h-11 flex-1"
            />
            <button
              type="button"
              aria-label="Increase max hops"
              onClick={() => patch({ maxHops: Math.min(3, draft.maxHops + 1) as SessionSettings['maxHops'] })}
              className="min-h-11 min-w-11 rounded-sm border-2 border-ink-border bg-chassis-surface font-mono text-xs font-bold text-ink-light hover:brightness-110"
            >
              [ + ]
            </button>
            <output htmlFor="machine-settings-max-hops" className="min-w-6 font-mono text-sm font-bold text-status-warn">
              {draft.maxHops}
            </output>
          </div>

          <Toggle
            label="Allow Mirror Herb"
            description="Picnic 0-hop default. Off keeps multi-hop Egg Group chains visible."
            checked={draft.allowMirrorHerb}
            onToggle={() => patch({ allowMirrorHerb: !draft.allowMirrorHerb })}
          />
          <Toggle
            label="Allow Ditto"
            description="Ditto as a universal breeding partner (Ditto + Ditto stays blocked)."
            checked={draft.allowDitto}
            onToggle={() => patch({ allowDitto: !draft.allowDitto })}
          />
          <Toggle
            label="Forbid Trade"
            description="Blocks trade-evolution routes by default."
            checked={draft.forbidTrade}
            onToggle={() => patch({ forbidTrade: !draft.forbidTrade })}
          />
          <Toggle
            label="Forbid Evo Items"
            description="Blocks item/stone evolution routes by default."
            checked={draft.forbidEvoItems}
            onToggle={() => patch({ forbidEvoItems: !draft.forbidEvoItems })}
          />
        </div>
      </section>
    </Modal>
  );
}
