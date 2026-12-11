import { useState, type ReactNode } from 'react';

import { resolveDeviceTier } from '../../infra/tiering';
import { useBrainStore } from '../../state/brainStore';
import { useSession } from '../../state/sessionStore';
import { ServiceManualModal, SLOT_META, type HardwareSlotKey } from './ServiceManualModal';

export interface HardwareBayProps {
  /** Boot-only MEMORY action (LOAD MEMORY in the Service Manual): no sample query, no settings change. */
  onBootMemory: () => void;
  bootMs?: number;
  nodesVisited?: number;
  contractVersion?: string | null;
}

interface SlotDescriptor {
  key: HardwareSlotKey;
  pressed: boolean;
  led: 'online' | 'off' | 'warn';
  /** Hard LED blink (reduced-motion aware); never the only readiness signal. */
  blink: boolean;
  /** Readiness is part of the accessible name — never color/animation alone. */
  statusLabel: string;
}

const LED_CLASS: Record<SlotDescriptor['led'], string> = {
  online: 'bg-status-online',
  off: 'bg-status-off',
  warn: 'bg-status-warn',
};

/**
 * Four large module slots. The single slot button opens the Service Manual;
 * boot/activation actions live inside that modal. MEMORY blinks until its
 * memory is loaded; BRAIN blinks only while MEMORY is ready, the Brain is
 * `ejected` and SAFE_GUARD is not active.
 */
export function HardwareBay({ onBootMemory, bootMs, nodesVisited, contractVersion }: HardwareBayProps): ReactNode {
  const session = useSession();
  const brain = useBrainStore();
  const [manualSlot, setManualSlot] = useState<HardwareSlotKey | null>(null);

  const tier = resolveDeviceTier(session.capabilities);
  const memReady = session.memAReady;
  const safeGuard = tier === 'SAFE_GUARD';
  const cpuBlink = memReady && brain.status === 'ejected' && !safeGuard;

  const slots: SlotDescriptor[] = [
    {
      key: 'mem-a',
      pressed: memReady,
      led: memReady ? 'online' : 'warn',
      blink: !memReady,
      statusLabel: memReady ? 'ONLINE' : 'EJECTED',
    },
    {
      key: 'cpu-b',
      pressed: false,
      led: safeGuard ? 'warn' : brain.status === 'online' ? 'online' : 'off',
      blink: cpuBlink,
      statusLabel: safeGuard ? 'SAFE_GUARD' : brain.status.toUpperCase(),
    },
    {
      key: 'voice',
      pressed: false,
      led: 'off',
      blink: false,
      statusLabel: 'DISABLED',
    },
    {
      key: 'speech',
      pressed: false,
      led: 'off',
      blink: false,
      statusLabel: 'DISABLED',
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
      <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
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
                aria-label={`Open Service Manual for ${meta.code} ${meta.label} · ${slot.statusLabel}`}
                aria-haspopup="dialog"
                onClick={() => openManual(slot)}
                className="flex min-h-14 w-full items-center justify-center rounded-sm border-2 border-ink-border bg-deck-cyan-deep px-2 py-2 text-ink-light shadow-cel-sm hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text"
              >
                <span id={titleId} className="flex items-center gap-2 font-display text-xs font-bold tracking-[0.1em]">
                  <span
                    aria-hidden="true"
                    className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${LED_CLASS[slot.led]} ${slot.blink ? 'cel-blink' : ''}`}
                  />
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
        onBootMemory={onBootMemory}
        bootMs={bootMs}
        nodesVisited={nodesVisited}
        contractVersion={contractVersion}
      />
    </section>
  );
}
