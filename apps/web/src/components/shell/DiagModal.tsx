import { DEFAULT_SETTINGS, type ActiveQueryDraft } from '@pokebreeder/core';

import { APP_META } from '../../config/app-meta';
import { BRANDING } from '../../config/branding';
import type { EyesRuntimeStatus } from '../../infra/create-web-engine';
import { resolveDeviceTier } from '../../infra/tiering';
import { useSession } from '../../state/sessionStore';
import { Modal } from './Modal';

const TITLE_ID = 'diag-modal-title';

export interface DiagModalProps {
  open: boolean;
  onClose(): void;
  reducedMotion?: boolean;
  onToggleReducedMotion?: () => void;
}

function readRuntimeStatus(engine: ReturnType<typeof useSession>['engine']): EyesRuntimeStatus | null {
  const withStatus = engine as Partial<{ getEyesRuntimeStatus?: () => EyesRuntimeStatus }>;
  return typeof withStatus.getEyesRuntimeStatus === 'function' ? withStatus.getEyesRuntimeStatus() : null;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-2 border-b border-ink-border/60 py-1">
      <dt className="font-mono text-[11px] text-ink-muted">{label}</dt>
      <dd className="font-mono text-[11px] text-ink-light">{value}</dd>
    </div>
  );
}

/** `?diag=1` snapshot plus a tiny deterministic state lab for QA. */
export function DiagModal({ open, onClose, reducedMotion, onToggleReducedMotion }: DiagModalProps) {
  const session = useSession();
  const caps = session.capabilities;
  const tier = resolveDeviceTier(caps);
  // R2-B08b-5: read the engine's real storage mode, not the boot-time snapshot.
  const runtimeStatus = readRuntimeStatus(session.engine);
  const storageMode = runtimeStatus?.storageMode ?? caps.storageMode;
  const storageTooltip =
    storageMode === 'opfs' ? BRANDING.storage.opfsTooltip : BRANDING.storage.ramTooltip;
  const motionEnabled = reducedMotion ?? caps.reducedMotion;

  const baseDraft = (): ActiveQueryDraft => ({
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    subMode: 'target_plan',
    entities: {},
    constraints: { ...session.settings, excludedFamilies: [] },
    overrides: {},
  });

  const runScenario = (scenario: 'multi-hop' | 'empty' | 'abstain'): void => {
    if (scenario === 'abstain') {
      const draft: ActiveQueryDraft = {
        ...baseDraft(),
        intent: 'abstain',
        abstainReason: 'battle_stats',
      };
      session.replaceDraft(draft);
      void session.solve(draft);
    } else if (scenario === 'empty') {
      const draft: ActiveQueryDraft = {
        ...baseDraft(),
        entities: { targetPokemon: 'gengar', move: 'dragon-dance' },
      };
      session.replaceDraft(draft);
      void session.solve(draft);
    } else {
      const preset = session.engine.getPresets().find((entry) => entry.id === 'charmander-belly-drum');
      const ir = preset?.ir ?? baseDraft();
      session.replaceDraft(ir);
      void session.solve(ir);
    }
    onClose();
  };

  return (
    <Modal
      open={open}
      titleId={TITLE_ID}
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
        >
          [ CLOSE ]
        </button>
      }
    >
      <h2 id={TITLE_ID} className="mb-2 font-display text-base font-bold text-deck-cyan">
        {BRANDING.diag.title}
      </h2>
      <h3 className="mt-3 mb-1 font-display text-sm font-bold text-ink-light">System information</h3>
      <p className="mb-2 font-mono text-[11px] text-ink-muted">
        {storageTooltip}
      </p>
      <button
        type="button"
        aria-pressed={motionEnabled}
        onClick={onToggleReducedMotion}
        className="mb-3 min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text"
      >
        [ REDUCED MOTION: {motionEnabled ? 'ON' : 'OFF'} ]
      </button>
      <dl>
        <Row label="Build" value={APP_META.buildLabel} />
        <Row label="Engine" value={session.engine.constructor.name} />
        <Row label="Device tier" value={tier} />
        <Row label="Storage mode" value={storageMode} />
        <Row
          label="Preflight warnings"
          value={runtimeStatus?.preflightWarnings.join(', ') || 'none'}
        />
        <Row label="Cross-origin isolated" value={String(caps.crossOriginIsolated)} />
        <Row label="WebGPU" value={caps.webgpu} />
        <Row label="WASM SIMD" value={caps.wasmSimd} />
        <Row label="SAFE_GUARD" value={String(caps.safeGuard)} />
        <Row label="Reduced motion" value={String(motionEnabled)} />
        <Row label="Contract version" value={APP_META.contractVersion ?? BRANDING.diag.contractVersionUnavailable} />
        <Row label="Settings max hops" value={String(session.settings.maxHops)} />
        <Row
          label="Draft overrides"
          value={Object.keys(session.draft.overrides).join(', ') || 'none'}
        />
        <Row label="Settings defaults" value={`maxHops=${DEFAULT_SETTINGS.maxHops}`} />
      </dl>

      <h3 className="mt-4 mb-2 font-display text-sm font-bold text-scope-text">State Lab</h3>
      <p className="mb-2 font-mono text-[11px] text-ink-muted">
        Deterministic MockBreederEngine scenarios. These never write SessionSettings.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => runScenario('multi-hop')}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-scope-bg px-2 font-mono text-[11px] font-bold text-scope-text hover:brightness-110"
        >
          [ SOLVED MULTI-HOP ]
        </button>
        <button
          type="button"
          onClick={() => runScenario('empty')}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-scope-bg px-2 font-mono text-[11px] font-bold text-scope-text hover:brightness-110"
        >
          [ EMPTY [] ]
        </button>
        <button
          type="button"
          onClick={() => runScenario('abstain')}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-scope-bg px-2 font-mono text-[11px] font-bold text-scope-text hover:brightness-110"
        >
          [ ABSTAIN ]
        </button>
      </div>
    </Modal>
  );
}
