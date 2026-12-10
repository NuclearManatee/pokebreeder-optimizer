import type { ReactNode } from 'react';

import type { BrainExecutionProfile } from '../../infra/types';
import { MobileGuard } from '../guards/MobileGuard';

export interface MobileGuardPanelProps {
  profile: BrainExecutionProfile | null;
  previousCrash: boolean;
  onStayGuided(): void;
  onBootAnyway(): void;
}

/**
 * CPU-B Mobile Guard / Crash-Sentinel surface (domain-ui-design-system §3.3):
 * primary stays in Eyes, secondary is an explicit experimental boot.
 */
export function MobileGuardPanel({
  profile,
  previousCrash,
  onStayGuided,
  onBootAnyway,
}: MobileGuardPanelProps): ReactNode {
  const fallbackProfile: BrainExecutionProfile = profile ?? {
    tier: 'SAFE_GUARD',
    canRunLocally: false,
    requiresUserOptIn: true,
    optInReasons: ['mobile-guard'],
    r2Reachable: false,
    supportsRangeResume: false,
    cacheState: 'none',
    resumeOffsetBytes: 0,
    hasEnoughQuota: false,
    modelVariant: 'q4_k_m',
    backend: 'wasm-simd',
    webgpuStatus: 'unavailable',
    wllamaConfig: {
      n_ctx: 768,
      n_batch: 128,
      n_threads: 1,
      kvCacheType: 'q8_0',
      disablePromptCache: true,
      enableThinking: false,
    },
    pauseGraphDuringInference: true,
  };

  return (
    <div
      role="alert"
      data-testid="brain-mobile-guard"
      className="rounded-sm border-2 border-status-warn bg-status-warn/15 p-2"
    >
      <p className="font-display text-[11px] font-bold tracking-[0.12em] text-status-warn uppercase">
        Top System Banner · Brain Guard
      </p>
      <MobileGuard
        profile={fallbackProfile}
        previousCrash={previousCrash}
        onStayGuided={onStayGuided}
        onBootAnyway={onBootAnyway}
      />
      <p className="font-mono text-[11px] text-ink-muted">
        Eyes, Guided Breeder and Cypher Console stay 100% playable without the local model.
      </p>
    </div>
  );
}
