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
  pressed: boolean;
  led: 'online' | 'off' | 'warn';
}

const LED_CLASS: Record<SlotDescriptor['led'], string> = {
  online: 'bg-status-online',
  off: 'bg-status-off',
  warn: 'bg-status-warn',
};

/**
 * Four large module slots. The single slot button opens the Service Manual;
 * boot/activation actions live inside that modal.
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
      pressed: eyesOnline,
      led: eyesOnline ? 'online' : 'off',
    },
    {
      key: 'cpu-b',
      pressed: false,
      led: safeGuard ? 'warn' : 'off',
    },
    {
      key: 'out-c',
      pressed: false,
      led: 'off',
    },
    {
      key: 'in-d',
      pressed: false,
      led: 'off',
    },
  ];

  function openManual(slot: SlotDescriptor): void {
    setManualSlot(slot.key);
  }

  return (
    <section aria-labelledby="hardware-bay-title" className="rounded-sm border-2 border-ink-border bg-chassis-surface p-3 shadow-cel-md">
      <h2 id="hardware-bay-title" className="font-display text-xs font-bold tracking-[0.12em] text-deck-cyan uppercase">
        Active Modules
      </h2>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {slots.map((slot) => {
          const meta = SLOT_META[slot.key];
          const titleId = `title-${slot.key}`;
          return (
            <div
              key={slot.key}
              role="group"
              aria-labelledby={titleId}
              className="min-w-0 rounded-sm border-2 border-ink-border bg-chassis-bg p-1.5"
            >
              <button
                type="button"
                aria-label={`Open Service Manual for ${meta.code} ${meta.label}`}
                aria-haspopup="dialog"
                aria-pressed={slot.key === 'mem-a' ? slot.pressed : undefined}
                onClick={() => openManual(slot)}
                className="flex min-h-14 w-full items-center justify-center rounded-sm border-2 border-ink-border bg-deck-cyan-deep px-2 py-2 text-ink-light shadow-cel-sm hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text"
              >
                <span id={titleId} className="flex items-center gap-2 font-display text-xs font-bold tracking-[0.1em]">
                  <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${LED_CLASS[slot.led]}`} />
                  {meta.code}
                </span>
              </button>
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
