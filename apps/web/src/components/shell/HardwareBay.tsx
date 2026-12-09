import { useState } from 'react';

import { resolveDeviceTier } from '../../infra/tiering';
import { useSession } from '../../state/sessionStore';
import { ServiceManualModal, SLOT_META, type HardwareSlotKey } from './ServiceManualModal';

export interface HardwareBayProps {
  /** Hero callback: boots the Eyes ROM and runs the sample chain (MEM-A only). */
  onBootEyes: () => void;
  bootMs?: number;
  nodesVisited?: number;
  contractVersion?: string | null;
}

interface SlotDescriptor {
  key: HardwareSlotKey;
  status: string;
  pressed: boolean;
  disabled: boolean;
  led: 'online' | 'off' | 'warn';
  infoLabel: string;
}

const LED_CLASS: Record<SlotDescriptor['led'], string> = {
  online: 'bg-status-online',
  off: 'bg-status-off',
  warn: 'bg-status-warn',
};

/**
 * Slim 4-slot Hardware Bay. Each slot is a `role="group"` with exactly two
 * SIBLING buttons (main activation + [i] manual trigger) - never nested
 * (domain-ui-design-system §3.4, §4).
 */
export function HardwareBay({ onBootEyes, bootMs, nodesVisited, contractVersion }: HardwareBayProps) {
  const session = useSession();
  const [manualSlot, setManualSlot] = useState<HardwareSlotKey | null>(null);

  const tier = resolveDeviceTier(session.capabilities);
  const eyesOnline = session.turn !== null;
  const safeGuard = tier === 'SAFE_GUARD';

  const slots: SlotDescriptor[] = [
    {
      key: 'mem-a',
      status: eyesOnline ? 'ONLINE (RAM)' : 'EJECTED',
      pressed: eyesOnline,
      disabled: false,
      led: eyesOnline ? 'online' : 'off',
      infoLabel: 'Technical Service Manual for MEM-A Breeder ROM',
    },
    {
      key: 'cpu-b',
      status: safeGuard ? 'SAFE_GUARD' : 'EJECTED (533 MB)',
      pressed: false,
      disabled: false,
      led: safeGuard ? 'warn' : 'off',
      infoLabel: 'Technical Service Manual for CPU-B Wise-Core',
    },
    {
      key: 'out-c',
      status: 'OPTIONAL HARDWARE · STANDBY',
      pressed: false,
      disabled: true,
      led: 'off',
      infoLabel: 'Technical Service Manual for OUT-C Synth-Out (optional hardware, disabled in this build)',
    },
    {
      key: 'in-d',
      status: 'OPTIONAL HARDWARE · STANDBY',
      pressed: false,
      disabled: true,
      led: 'off',
      infoLabel: 'Technical Service Manual for IN-D Field Mic (optional hardware, disabled in this build)',
    },
  ];

  function activate(slot: SlotDescriptor): void {
    if (slot.disabled) return;
    if (slot.key === 'mem-a' && !eyesOnline) {
      onBootEyes();
      return;
    }
    setManualSlot(slot.key);
  }

  return (
    <section aria-labelledby="hardware-bay-title" className="rounded-sm border-2 border-ink-border bg-chassis-surface p-3 shadow-cel-md">
      <h2 id="hardware-bay-title" className="font-display text-xs font-bold tracking-[0.12em] text-deck-cyan uppercase">
        Hardware Module Bay · Click to Engage · [i] for Service Manual
      </h2>
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {slots.map((slot) => {
          const meta = SLOT_META[slot.key];
          const titleId = `title-${slot.key}`;
          const statusId = `desc-${slot.key}`;
          return (
            <div
              key={slot.key}
              role="group"
              aria-labelledby={titleId}
              className="flex min-w-0 flex-col gap-1 rounded-sm border-2 border-ink-border bg-chassis-bg p-2"
            >
              <div className="flex min-w-0 items-stretch gap-2">
                <button
                  type="button"
                  aria-pressed={slot.pressed}
                  aria-describedby={statusId}
                  disabled={slot.disabled}
                  aria-disabled={slot.disabled || undefined}
                  onClick={() => activate(slot)}
                  className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-sm border-2 border-ink-border bg-deck-cyan-deep px-2 py-1 text-left text-ink-light hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span id={titleId} className="flex items-center gap-2 font-display text-xs font-bold tracking-[0.08em]">
                    <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${LED_CLASS[slot.led]}`} />
                    {meta.code}
                  </span>
                  <span className="truncate font-mono text-[11px] text-ink-muted">{meta.label}</span>
                </button>
                <button
                  type="button"
                  aria-label={slot.infoLabel}
                  onClick={() => setManualSlot(slot.key)}
                  className="min-h-11 min-w-11 shrink-0 rounded-sm border-2 border-ink-border bg-chassis-surface px-2 font-mono text-xs font-bold text-ink-light hover:brightness-110"
                >
                  [i]
                </button>
              </div>
              <p id={statusId} aria-live="polite" className="font-mono text-[11px] text-ink-muted">
                {slot.status}
              </p>
            </div>
          );
        })}
      </div>

      <ServiceManualModal
        open={manualSlot !== null}
        slotKey={manualSlot ?? 'mem-a'}
        onClose={() => setManualSlot(null)}
        onBootEyes={onBootEyes}
        bootMs={bootMs}
        nodesVisited={nodesVisited}
        contractVersion={contractVersion}
      />
    </section>
  );
}
