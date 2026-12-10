import { useState, type ReactNode } from 'react';
import type { EngineTurnResult } from '@pokebreeder/core';

import { useSession } from '../../state/sessionStore';
import { MachineSettingsModal } from './MachineSettingsModal';

function hasActiveOverrides(turn: EngineTurnResult | null): boolean {
  if (!turn || turn.kind === 'error' || !turn.trace) return false;
  return turn.trace.activeOverrides.length > 0;
}

interface PillProps {
  label: string;
  value: string;
  warning?: boolean;
  onEdit(): void;
}

/**
 * Read-only summary pill. Tapping it opens the Machine Settings modal instead
 * of writing settings inline: `domain-ui-decoupling` §3.1 makes the modal the
 * only surface allowed to mutate persisted SessionSettings.
 */
function Pill({ label, value, warning = false, onEdit }: PillProps): ReactNode {
  return (
    <button
      type="button"
      onClick={onEdit}
      aria-label={`${label}: ${value}. Edit in Machine Settings`}
      className={`min-h-11 rounded-sm border-2 border-ink-border px-2 py-1 font-mono text-[11px] hover:brightness-110 ${
        warning ? 'bg-status-warn text-ink-on-warn' : 'bg-chassis-bg text-ink-light'
      }`}
    >
      {label}: {value}
    </button>
  );
}

/** Read-only machine settings summary plus the modal entry point. */
export function SettingsStrip() {
  const session = useSession();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const { settings, draft } = session;
  const constraints = draft.constraints;
  const draftDiffers =
    constraints.allowMirrorHerb !== settings.allowMirrorHerb ||
    constraints.allowDitto !== settings.allowDitto ||
    constraints.forbidTrade !== settings.forbidTrade ||
    constraints.forbidEvoItems !== settings.forbidEvoItems ||
    constraints.maxHops !== settings.maxHops;
  const showReset = draftDiffers || hasActiveOverrides(session.turn);
  const openSettings = (): void => setSettingsOpen(true);

  return (
    <section aria-labelledby="settings-strip-title" className="rounded-sm border-2 border-ink-border bg-chassis-surface p-3 shadow-cel-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="settings-strip-title" className="font-display text-xs font-bold tracking-[0.12em] text-deck-cyan uppercase">
          Machine Settings
        </h2>
        <div className="flex flex-wrap gap-2">
          {showReset ? (
            <button
              type="button"
              onClick={() => session.resetDraftToSettings()}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-2 font-mono text-[11px] font-bold text-ink-on-warn hover:brightness-110"
            >
              [ RESET TO SETTINGS ]
            </button>
          ) : null}
          <button
            type="button"
            onClick={openSettings}
            className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 font-mono text-[11px] font-bold text-ink-light hover:brightness-110"
          >
            [ CONFIGURE SETTINGS ]
          </button>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap gap-2" aria-label="Effective constraint summary">
        <Pill label="Max Hops" value={String(settings.maxHops)} onEdit={openSettings} />
        <Pill
          label="Mirror Herb"
          value={settings.allowMirrorHerb ? 'ON' : 'OFF'}
          warning={constraints.allowMirrorHerb !== settings.allowMirrorHerb}
          onEdit={openSettings}
        />
        <Pill
          label="Ditto"
          value={settings.allowDitto ? 'ON' : 'OFF'}
          warning={constraints.allowDitto !== settings.allowDitto}
          onEdit={openSettings}
        />
        <Pill
          label="Trade"
          value={settings.forbidTrade ? 'FORBID' : 'OK'}
          warning={constraints.forbidTrade !== settings.forbidTrade}
          onEdit={openSettings}
        />
        <Pill
          label="Evo Items"
          value={settings.forbidEvoItems ? 'FORBID' : 'OK'}
          warning={constraints.forbidEvoItems !== settings.forbidEvoItems}
          onEdit={openSettings}
        />
      </div>

      <MachineSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </section>
  );
}
