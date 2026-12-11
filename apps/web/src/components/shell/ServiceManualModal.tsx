import type { ReactNode } from 'react';

import { APP_META } from '../../config/app-meta';
import { BRANDING } from '../../config/branding';
import type { EyesRuntimeStatus } from '../../infra/create-web-engine';
import { resolveDeviceTier } from '../../infra/tiering';
import { useSession } from '../../state/sessionStore';
import { BrainActivationCard } from '../brain/BrainActivationCard';
import { Modal } from './Modal';

function readRuntimeStatus(engine: ReturnType<typeof useSession>['engine']): EyesRuntimeStatus | null {
  const withStatus = engine as Partial<{ getEyesRuntimeStatus?: () => EyesRuntimeStatus }>;
  return typeof withStatus.getEyesRuntimeStatus === 'function' ? withStatus.getEyesRuntimeStatus() : null;
}

/** The four seated modules of the Hardware Bay. */
export type HardwareSlotKey = 'mem-a' | 'cpu-b' | 'voice' | 'speech';

export const SLOT_META: Record<HardwareSlotKey, { code: string; label: string; underTheHood: string }> = {
  'mem-a': {
    code: 'MEMORY',
    label: 'Breeder ROM',
    underTheHood:
      'The offline breeding ROM runs a deterministic Gen 9 graph solver behind a read-only view-model. ' +
      'Guided Breeder and the Cypher Console talk to the same engine without any network call or language model.',
  },
  'cpu-b': {
    code: 'BRAIN',
    label: 'Wise-Core',
    underTheHood:
      'The optional local language core is strictly lazy. In this build it is not downloaded; ' +
      'all Eyes surfaces remain fully playable without it.',
  },
  voice: {
    code: 'VOICE',
    label: 'Synth-Out',
    underTheHood:
      'Optional speech output is reserved for a later phase. It is seated in the bay for layout parity but disabled in this build.',
  },
  speech: {
    code: 'SPEECH',
    label: 'Field Mic',
    underTheHood:
      'Optional push-to-talk speech input is reserved for a later phase. It is seated in the bay but disabled in this build.',
  },
};

export interface ServiceManualModalProps {
  open: boolean;
  slotKey: HardwareSlotKey;
  onClose: () => void;
  /** Boot-only MEMORY action (LOAD MEMORY); no sample query is attached. */
  onBootMemory: () => void;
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
 * (domain-ui-design-system §2.4 "Service Manual" pattern). Every manual has
 * exactly three sections, in order: Under the Hood, Live Preflight
 * Diagnostics, Options. Online runtime metrics are folded into the
 * diagnostics; slot-specific controls live under Options; the footer keeps
 * only the common actions.
 */
export function ServiceManualModal({
  open,
  slotKey,
  onClose,
  onBootMemory,
  bootMs,
  nodesVisited,
  contractVersion,
}: ServiceManualModalProps): ReactNode {
  const session = useSession();
  const meta = SLOT_META[slotKey];
  const memReady = session.memAReady;
  const isMemA = slotKey === 'mem-a';
  const isCpuB = slotKey === 'cpu-b';

  // R2-B08b-5: storage readouts reflect the engine's actual storage mode and
  // cache state, never the B08a hard-coded RAM claim.
  const runtimeStatus = readRuntimeStatus(session.engine);
  const storageMode = runtimeStatus?.storageMode ?? 'ram';
  const storageLabel =
    storageMode === 'opfs' ? BRANDING.storage.opfs : BRANDING.storage.ram;
  const backend = session.capabilities.hasWasmSimd ? 'RelateDB WASM · WASM SIMD' : 'RelateDB WASM';
  const artifact =
    memReady && isMemA
      ? storageMode === 'opfs'
        ? 'CACHED IN OPFS (0 MB)'
        : 'IN-MEMORY (no OPFS cache)'
      : isCpuB
        ? '533 MB (lazy)'
        : '~4.2 MB seed';
  const shownContractVersion =
    contractVersion ?? APP_META.contractVersion ?? BRANDING.diag.contractVersionUnavailable;

  const options: ReactNode = isMemA ? (
    memReady ? (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void session.clearAllCache()}
          className="min-h-12 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
        >
          [ CLEAR CACHE ]
        </button>
        <p className="font-mono text-[11px] text-ink-muted">
          Clearing the cache ejects the seeded memory; MEMORY returns to EJECTED until you load it again.
        </p>
      </div>
    ) : (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            onBootMemory();
            onClose();
          }}
          className="min-h-12 rounded-sm border-2 border-ink-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn hover:brightness-110"
        >
          [ LOAD MEMORY ]
        </button>
        <p className="font-mono text-[11px] text-ink-muted">
          The only action that loads the breeding seed. Queries stay blocked until MEMORY is loaded; no sample query is attached and Machine Settings stay untouched.
        </p>
      </div>
    )
  ) : null;

  const footer: ReactNode = (
    <button
      type="button"
      onClick={onClose}
      className="min-h-12 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
    >
      [ CLOSE ]
    </button>
  );

  return (
    <Modal
      open={open}
      titleId={TITLE_ID}
      onClose={onClose}
      footer={footer}
      // Mobile (< 768px): full-height, full-width dialog with a scrollable body
      // and a reachable footer; desktop keeps the centered max-w-2xl frame.
      className="max-md:h-dvh max-md:max-h-none max-md:max-w-none max-md:rounded-none"
    >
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
          <DiagnosticRow label="Storage mode" value={storageLabel} />
          <DiagnosticRow label="Backend" value={backend} />
          <DiagnosticRow label="Artifact" value={artifact} />
          {isMemA && memReady ? (
            <>
              {/* Online runtime metrics fold in here — there is no fourth section. */}
              <DiagnosticRow label="bootMs" value={String(bootMs ?? 0)} />
              <DiagnosticRow label="nodesVisited" value={String(nodesVisited ?? 0)} />
              <DiagnosticRow label="contract_version" value={shownContractVersion} />
            </>
          ) : null}
        </dl>
      </section>

      <section aria-labelledby="service-manual-options" className="mt-3">
        <h3 id="service-manual-options" className="font-display text-xs font-bold text-ink-light">
          Options
        </h3>
        <div className="mt-1 space-y-2 rounded-sm border-2 border-ink-border bg-chassis-bg p-3">
          {options}
          {isCpuB ? <BrainActivationCard /> : null}
          {isCpuB ? (
            <p className="font-mono text-xs text-status-warn">
              {resolveDeviceTier(session.capabilities) === 'SAFE_GUARD'
                ? 'SAFE_GUARD: this device is memory-limited. Stay in Guided Eyes mode; the 533 MB core is not downloaded in this build.'
                : 'BRAIN is ejected and lazy. No weight download starts without an explicit user action.'}
            </p>
          ) : null}
          {slotKey === 'voice' ? (
            <p className="font-mono text-xs text-status-warn">
              VOICE is disabled in this build. Speech output is not available.
            </p>
          ) : null}
          {slotKey === 'speech' ? (
            <p className="font-mono text-xs text-status-warn">
              SPEECH is disabled in this build. Microphone input is not available.
            </p>
          ) : null}
        </div>
      </section>
    </Modal>
  );
}
