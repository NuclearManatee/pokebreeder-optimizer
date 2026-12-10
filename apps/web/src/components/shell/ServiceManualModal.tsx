import type { ReactNode } from 'react';

import { APP_META } from '../../config/app-meta';
import { BRANDING } from '../../config/branding';
import { resolveDeviceTier } from '../../infra/tiering';
import { useSession } from '../../state/sessionStore';
import { BrainActivationCard } from '../brain/BrainActivationCard';
import { Modal } from './Modal';

/** The four seated modules of the Hardware Bay. */
export type HardwareSlotKey = 'mem-a' | 'cpu-b' | 'out-c' | 'in-d';

export const SLOT_META: Record<HardwareSlotKey, { code: string; label: string; underTheHood: string }> = {
  'mem-a': {
    code: 'MEM-A',
    label: 'Breeder ROM',
    underTheHood:
      'The offline breeding ROM runs a deterministic Gen 9 graph solver behind a read-only view-model. ' +
      'Guided Breeder and the Cypher Console talk to the same engine without any network call or language model.',
  },
  'cpu-b': {
    code: 'CPU-B',
    label: 'Wise-Core',
    underTheHood:
      'The optional local language core is strictly lazy. In this build it is not downloaded; ' +
      'all Eyes surfaces remain fully playable without it.',
  },
  'out-c': {
    code: 'OUT-C',
    label: 'Synth-Out',
    underTheHood:
      'Optional speech output is reserved for a later phase. It is seated in the bay for layout parity but disabled in this build.',
  },
  'in-d': {
    code: 'IN-D',
    label: 'Field Mic',
    underTheHood:
      'Optional push-to-talk speech input is reserved for a later phase. It is seated in the bay but disabled in this build.',
  },
};

export interface ServiceManualModalProps {
  open: boolean;
  slotKey: HardwareSlotKey;
  onClose: () => void;
  onBootEyes: () => void;
  /** Optional live diagnostics supplied by the integrating shell. */
  bootMs?: number;
  nodesVisited?: number;
  contractVersion?: string | null;
}

const TITLE_ID = 'service-manual-title';

function DiagnosticRow({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <div className="flex flex-wrap justify-between gap-2 border-b border-ink-border/60 py-1">
      <dt className="font-mono text-[11px] text-ink-muted">{label}</dt>
      <dd className="font-mono text-[11px] text-ink-light">{value}</dd>
    </div>
  );
}

/**
 * Standardized technical inspector for every Hardware Bay slot
 * (domain-ui-design-system §2.4 "Service Manual" pattern).
 */
export function ServiceManualModal({
  open,
  slotKey,
  onClose,
  onBootEyes,
  bootMs,
  nodesVisited,
  contractVersion,
}: ServiceManualModalProps) {
  const session = useSession();
  const meta = SLOT_META[slotKey];
  const tier = resolveDeviceTier(session.capabilities);
  const eyesOnline = session.turn !== null;
  const isOnline = slotKey === 'mem-a' && eyesOnline;
  const isPhase3 = slotKey === 'out-c' || slotKey === 'in-d';

  const storageMode = BRANDING.storage.ram; // B08a is RAM-only; OPFS hydration lands in B08b.
  const backend = session.capabilities.hasWasmSimd ? 'RelateDB WASM · WASM SIMD' : 'RelateDB WASM';
  const artifact = isOnline ? 'CACHED IN OPFS (0 MB)' : slotKey === 'cpu-b' ? '533 MB (lazy)' : '~4.2 MB seed';
  const shownContractVersion =
    contractVersion ?? APP_META.contractVersion ?? BRANDING.diag.contractVersionUnavailable;

  const footer: ReactNode = (
    <>
      {slotKey === 'mem-a' ? (
        isOnline ? (
          <>
            <button
              type="button"
              onClick={() => void session.clearAllCache()}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
            >
              [ CLEAR CACHE ]
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
            >
              [ CLOSE ]
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                onBootEyes();
                onClose();
              }}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn hover:brightness-110"
            >
              [ INSERT &amp; BOOT MODULE ]
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
            >
              [ CLOSE ]
            </button>
          </>
        )
      ) : null}

      {slotKey === 'cpu-b' ? (
        <>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn hover:brightness-110"
          >
            [ STAY IN GUIDED EYES MODE ]
          </button>
          <button
            type="button"
            onClick={() => void session.clearAllCache()}
            className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
          >
            [ CLEAR CACHE ]
          </button>
        </>
      ) : null}

      {isPhase3 ? (
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
        >
          [ CLOSE ]
        </button>
      ) : null}
    </>
  );

  return (
    <Modal open={open} titleId={TITLE_ID} onClose={onClose} footer={footer}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={TITLE_ID} className="font-display text-base font-bold tracking-[0.12em] text-deck-cyan uppercase">
          Service Manual · {meta.code} {meta.label}
        </h2>
        <span className="font-mono text-[11px] text-ink-muted">LIVE INSPECTOR · B08a</span>
      </div>

      <section aria-labelledby="service-manual-hood" className="mt-3 rounded-sm border-2 border-ink-border bg-chassis-bg p-3">
        <h3 id="service-manual-hood" className="font-display text-xs font-bold text-ink-light">
          Under the Hood
        </h3>
        <p className="mt-1 font-mono text-xs text-ink-muted">{meta.underTheHood}</p>
      </section>

      <section aria-labelledby="service-manual-diagnostics" className="mt-3">
        <h3 id="service-manual-diagnostics" className="font-display text-xs font-bold text-ink-light">
          Live Preflight Diagnostics
        </h3>
        <dl className="mt-1 rounded-sm border-2 border-ink-border bg-chassis-bg p-3">
          <DiagnosticRow label="Tier" value={tier} />
          <DiagnosticRow label="Storage mode" value={storageMode} />
          <DiagnosticRow label="Backend" value={backend} />
          <DiagnosticRow label="Artifact" value={artifact} />
        </dl>
      </section>

      {isOnline ? (
        <section aria-labelledby="service-manual-metrics" className="mt-3">
          <h3 id="service-manual-metrics" className="font-display text-xs font-bold text-ink-light">
            Live Runtime Metrics
          </h3>
          <dl className="mt-1 rounded-sm border-2 border-ink-border bg-chassis-bg p-3">
            <DiagnosticRow label="bootMs" value={String(bootMs ?? 0)} />
            <DiagnosticRow label="nodesVisited" value={String(nodesVisited ?? 0)} />
            <DiagnosticRow label="contract_version" value={shownContractVersion} />
          </dl>
        </section>
      ) : null}

      {slotKey === 'cpu-b' ? (
        <div className="mt-3">
          <BrainActivationCard />
        </div>
      ) : null}

      {slotKey === 'cpu-b' ? (
        <p className="mt-3 font-mono text-xs text-status-warn">
          {tier === 'SAFE_GUARD'
            ? 'SAFE_GUARD: this device is memory-limited. Stay in Guided Eyes mode; the 533 MB core is not downloaded in this build.'
            : 'CPU-B is ejected and lazy. No weight download starts without an explicit user action.'}
        </p>
      ) : null}

      {isPhase3 ? (
        <p className="mt-3 font-mono text-xs text-status-warn">
          OPTIONAL HARDWARE · STANDBY — {meta.code} is disabled in this phase-3 build. The Eyes workbench needs neither speech output nor microphone input.
        </p>
      ) : null}
    </Modal>
  );
}
