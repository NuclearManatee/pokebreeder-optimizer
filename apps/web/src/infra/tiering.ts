import type { BootCapabilities, DeviceTier } from './types';

/**
 * Device tier matrix (domain-infra-wasm-r2 §3.1).
 *
 * The macOS/Firefox `deviceMemory === undefined` rule is deliberately explicit:
 * desktop OSes must never fail closed to SAFE_GUARD just because the API is
 * missing. iOS, in-app WebViews and Android without memory info stay guarded.
 */
export function resolveDeviceTier(caps: BootCapabilities & { safeGuard?: boolean }): DeviceTier {
  // Mock SAFE_GUARD profile override (?safeguard=1) is honored before device heuristics.
  if (caps.safeGuard || caps.isIOS || caps.isInAppWebView) return 'SAFE_GUARD';

  if (caps.isAndroid) {
    if (caps.deviceMemoryGB == null) return 'SAFE_GUARD';
    if (caps.deviceMemoryGB <= 4) return 'SAFE_GUARD';
    return 'CONSERVATIVE';
  }

  // Desktop (Windows / macOS / Linux) and anything not recognised as mobile.
  if (!caps.crossOriginIsolated || caps.hardwareConcurrency < 4) return 'CONSERVATIVE';
  if (caps.deviceMemoryGB != null && caps.deviceMemoryGB < 8) return 'CONSERVATIVE';
  return 'FULL';
}

/**
 * Worker thread budget. Never more than 1 thread without cross-origin
 * isolation (SharedArrayBuffer unavailable); iOS and guarded tiers stay at 2.
 */
export function resolveThreadCount(caps: BootCapabilities, tier: DeviceTier = resolveDeviceTier(caps)): number {
  if (!caps.crossOriginIsolated || !caps.hasSharedArrayBuffer) return 1;
  if (caps.isIOS || tier !== 'FULL') return 2;
  return Math.min(6, Math.max(2, caps.hardwareConcurrency));
}

/** Clamp helper matching the domain's `clamp(cores || 2, 1, 8)` rule. */
export function clampHardwareConcurrency(value: number | undefined): number {
  const n = Number.isFinite(value) && value ? Math.floor(value as number) : 2;
  return Math.min(8, Math.max(1, n));
}
