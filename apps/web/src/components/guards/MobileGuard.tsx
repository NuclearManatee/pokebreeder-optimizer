import type { BrainExecutionProfile } from '../../infra/types';

export interface MobileGuardProps {
  profile: BrainExecutionProfile;
  previousCrash: boolean;
  onStayGuided: () => void;
  onBootAnyway: () => void;
}

/**
 * SAFE_GUARD Mobile Guard panel (domain-infra-wasm-r2 §3.1). Shown instead of
 * auto-downloading weights on iOS / low-memory Android.
 */
export function MobileGuard({ profile, previousCrash, onStayGuided, onBootAnyway }: MobileGuardProps) {
  return (
    <div className="my-3 border border-amber-500 p-3 text-xs" data-testid="mobile-guard">
      <p className="font-bold">SAFE_GUARD · MOBILE GUARD</p>
      <p className="mt-1">
        Tier: {profile.tier} · n_ctx: {profile.wllamaConfig.n_ctx} · backend: {profile.backend}
      </p>
      {previousCrash && (
        <p className="mt-2 text-red-400" data-testid="crash-sentinel-block">
          Previous Brain load crashed (Jetsam/LMK). Auto-load blocked.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onStayGuided} data-testid="mobile-guard-stay">
          STAY IN GUIDED EYES MODE
        </button>
        <button type="button" onClick={onBootAnyway} data-testid="mobile-guard-boot">
          BOOT ANYWAY (EXPERIMENTAL)
        </button>
      </div>
    </div>
  );
}