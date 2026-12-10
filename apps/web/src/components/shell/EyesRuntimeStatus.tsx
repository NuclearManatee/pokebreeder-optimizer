import { useEffect, useState, type ReactNode } from 'react';

import type { EyesRuntimeStatus } from '../../infra/create-web-engine';
import { useSession } from '../../state/sessionStore';

/**
 * Live Eyes runtime identity + storage readout (R2-B08b-2/-4).
 *
 * `in-memory` degradation is a hard invariant surface: the multi-tab banner
 * MUST be visible whenever the engine boots in RAM mode (domain-infra-wasm-r2
 * §3.3), so this strip subscribes to the ProgressBus and re-reads the engine's
 * runtime status on every event instead of trusting the boot-time snapshot.
 */
export function EyesRuntimeStatus(): ReactNode | null {
  const session = useSession();
  const engine = session.engine;
  const [status, setStatus] = useState<EyesRuntimeStatus | null>(() => readStatus(engine));

  useEffect(() => {
    setStatus(readStatus(engine));
    const withStatus = engine as Partial<{ getEyesRuntimeStatus?: () => EyesRuntimeStatus }>;
    if (typeof withStatus.getEyesRuntimeStatus !== 'function') return;
    const unsubscribe = engine.subscribeProgress(() => {
      setStatus(readStatus(engine));
    });
    return unsubscribe;
  }, [engine]);

  if (!status) return null; // Engine without runtime status (legacy test fakes).

  const degraded = status.storageMode === 'in-memory' && status.state !== 'idle' && status.state !== 'booting';

  return (
    <div
      data-testid="eyes-runtime-status"
      data-engine={status.engineKind}
      data-storage-mode={status.storageMode}
      data-cache-hit={status.cacheHit === null ? 'unknown' : String(status.cacheHit)}
      data-state={status.state}
      data-warnings={status.preflightWarnings.join('|')}
      role={degraded ? 'alert' : undefined}
      className={`border-b-2 px-4 py-1 font-mono text-[10px] font-bold tracking-[0.08em] ${
        degraded
          ? 'border-status-warn bg-status-warn text-ink-on-warn'
          : 'border-ink-border bg-chassis-surface text-ink-muted'
      }`}
    >
      {degraded ? (
        <p>
          TERMINAL ALREADY ACTIVE IN ANOTHER TAB · EPHEMERAL RAM STORE
          {status.preflightWarnings.length > 0 ? ` · ${status.preflightWarnings.join(' · ')}` : ''}
        </p>
      ) : (
        <p>
          EYES RUNTIME · {status.engineKind === 'worker' ? 'RELATE WORKER (WASM)' : 'MOCK ENGINE'} ·{' '}
          {status.storageMode === 'opfs' ? 'LOCAL-ONLY · OPFS' : `STORAGE: ${status.storageMode.toUpperCase()}`}
          {status.cacheHit === true ? ' · CACHE HIT (0 MB)' : ''}
        </p>
      )}
    </div>
  );
}

function readStatus(engine: ReturnType<typeof useSession>['engine']): EyesRuntimeStatus | null {
  const withStatus = engine as Partial<{ getEyesRuntimeStatus?: () => EyesRuntimeStatus }>;
  if (typeof withStatus.getEyesRuntimeStatus !== 'function') return null;
  return withStatus.getEyesRuntimeStatus();
}
