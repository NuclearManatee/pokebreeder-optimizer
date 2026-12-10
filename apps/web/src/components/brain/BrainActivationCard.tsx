import type { ReactNode } from 'react';

import { brainStore, useBrainStore, type BrainState, type BrainStore } from '../../state/brainStore';
import { MobileGuardPanel } from './MobileGuardPanel';
import { ModelSwitchControl } from './ModelSwitchControl';

export interface BrainActivationCardProps {
  store?: BrainStore;
}

const STATUS_LABEL: Record<BrainState['status'], string> = {
  ejected: 'EJECTED',
  preflight: 'PREFLIGHT',
  downloading: 'DOWNLOADING',
  resumable: 'RESUMABLE',
  warming: 'WARMING',
  online: 'ONLINE',
  'safe-guard': 'SAFE_GUARD',
  error: 'ERROR',
};

function formatMb(bytes: number): string {
  return (bytes / 1_000_000).toFixed(0);
}

function openGuided(): void {
  window.dispatchEvent(new CustomEvent('eyes:open-tab', { detail: 'guided' }));
}

/**
 * CPU-B activation card (D1): lazy boot, 533 MB resumable progress,
 * SAFE_GUARD / Crash-Sentinel guard, typed recovery cards and tier switch.
 */
export function BrainActivationCard({ store = brainStore }: BrainActivationCardProps): ReactNode {
  const state = useBrainStore(store);
  const { status, progress, profile, error, notice } = state;

  const progressPercent =
    progress && progress.bytesTotal > 0
      ? Math.min(100, Math.round((progress.bytesLoaded / progress.bytesTotal) * 100))
      : 0;

  return (
    <section
      data-testid="brain-activation"
      aria-labelledby="brain-activation-title"
      className="rounded-sm border-2 border-ink-border bg-chassis-surface p-3 shadow-cel-md"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="brain-activation-title" className="font-display text-xs font-bold tracking-[0.12em] text-deck-cyan uppercase">
          CPU-B · Wise-Core · {state.tier === 'silly' ? 'Silly Brain' : 'Brain Plus'}
        </h2>
        <span
          data-testid="brain-status"
          className={`rounded-sm border-2 border-ink-border px-2 py-0.5 font-mono text-[10px] font-bold ${
            status === 'online'
              ? 'bg-status-online text-ink-on-cyan'
              : status === 'safe-guard' || status === 'error'
                ? 'bg-status-warn text-ink-on-warn'
                : 'bg-chassis-bg text-ink-light'
          }`}
        >
          {STATUS_LABEL[status]}
        </span>
      </header>

      {status === 'safe-guard' ? (
        <div className="mt-2">
          <MobileGuardPanel
            profile={profile}
            previousCrash={state.previousCrash}
            onStayGuided={() => store.stayGuided()}
            onBootAnyway={() => void store.bootAnyway()}
          />
        </div>
      ) : null}

      {status === 'ejected' ? (
        <div className="mt-2 space-y-2">
          <p className="font-mono text-[11px] text-ink-muted">
            No weights are fetched on page load. Enabling the Brain downloads the local GGUF once into OPFS.
          </p>
          <button
            type="button"
            data-testid="brain-boot"
            onClick={() => void store.activate()}
            className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn hover:brightness-110"
          >
            [ INSERT &amp; BOOT MODULE ]
          </button>
        </div>
      ) : null}

      {status === 'preflight' || status === 'warming' ? (
        <p role="status" aria-live="polite" className="mt-2 font-mono text-[11px] text-ink-muted">
          {status === 'preflight' ? 'Checking hardware, quota and contract…' : 'Warming up the local core…'}
        </p>
      ) : null}

      {status === 'downloading' && progress ? (
        <div className="mt-2 space-y-1">
          <div
            role="progressbar"
            data-testid="brain-progress"
            aria-label="Brain model download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
            className="h-3 w-full overflow-hidden rounded-sm border-2 border-ink-border bg-chassis-bg"
          >
            <div className="h-full bg-status-warn" style={{ width: `${progressPercent}%` }} />
          </div>
          <p className="font-mono text-[11px] text-ink-muted">
            {formatMb(progress.bytesLoaded)} MB / {formatMb(progress.bytesTotal)} MB ·{' '}
            {progress.bytesPerSecond ? `${formatMb(progress.bytesPerSecond)} MB/s` : '… MB/s'} ·{' '}
            {progress.etaSeconds !== null ? `ETA ${progress.etaSeconds}s` : 'ETA …'} · {progress.phase ?? 'streaming'}
          </p>
          <button
            type="button"
            data-testid="brain-abort"
            onClick={() => store.pauseDownload()}
            className="min-h-11 rounded-sm border-2 border-status-error bg-status-error/20 px-3 font-mono text-xs font-bold text-ink-light"
          >
            [ ABORT ]
          </button>
        </div>
      ) : null}

      {status === 'resumable' ? (
        <div className="mt-2 space-y-1">
          <button
            type="button"
            data-testid="brain-resume"
            onClick={() => void store.resume()}
            className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-3 font-mono text-xs font-bold text-ink-on-warn"
          >
            [ RESUME ({progress ? `${formatMb(progress.bytesLoaded)} / ${formatMb(progress.bytesTotal)} MB` : 'saved offset'}) ]
          </button>
          {notice ? <p className="font-mono text-[11px] text-ink-muted">{notice}</p> : null}
        </div>
      ) : null}

      {status === 'online' ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-status-online">Local core ready · inference stays on-device.</span>
          <button
            type="button"
            data-testid="brain-clear-cache"
            onClick={() => void store.clearCache()}
            className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 font-mono text-[11px] font-bold text-ink-light"
          >
            [ CLEAR CACHE ]
          </button>
        </div>
      ) : null}

      {status === 'error' && error ? (
        <div role="alert" data-testid="brain-error-card" className="mt-2 space-y-1 rounded-sm border-2 border-status-error bg-chassis-bg p-2">
          <p className="font-display text-[11px] font-bold text-status-error">{error.code}</p>
          <p className="font-mono text-[11px] text-ink-light">{error.message}</p>
          {error.code === 'CONTRACT_VERSION_MISMATCH' ? (
            <p className="font-mono text-[11px] text-ink-muted">Cached bundle out of date with app contract.</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="brain-retry"
              onClick={() => void store.activate()}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-status-warn px-2 font-mono text-[11px] font-bold text-ink-on-warn"
            >
              [ RETRY ]
            </button>
            <button
              type="button"
              onClick={openGuided}
              className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-2 font-mono text-[11px] font-bold text-ink-light"
            >
              [ OPEN GUIDED BREEDER ]
            </button>
          </div>
        </div>
      ) : null}

      <div className="mt-3 border-t-2 border-ink-border pt-2">
        <ModelSwitchControl
          tier={state.tier}
          status={status}
          notice={notice}
          onSwitch={(tier) => void store.switchTier(tier)}
        />
      </div>
    </section>
  );
}
