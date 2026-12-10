// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@pokebreeder/core';
import { createWebEngine } from './create-web-engine';
import { probeBootCapabilities } from './boot-capabilities';
import { REDUCED_MOTION_STORAGE_KEY, SESSION_SETTINGS_STORAGE_KEY } from '../state/session-contract';

describe('apps/web/src/infra · createWebEngine & boot capabilities', () => {
  it('clears only app cache keys from localStorage and sessionStorage', async () => {
    const savedSettings = JSON.stringify({ ...DEFAULT_SETTINGS, allowDitto: false });
    localStorage.setItem(SESSION_SETTINGS_STORAGE_KEY, savedSettings);
    localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, '1');
    localStorage.setItem('pokebreeder_cache_seed', 'stale');
    localStorage.setItem('unrelated-key', 'keep');
    sessionStorage.setItem('pokebreeder_cache_opfs', 'stale');
    sessionStorage.setItem('brain_boot_state', 'loading');

    await createWebEngine().clearAllCache();

    expect(localStorage.getItem(SESSION_SETTINGS_STORAGE_KEY)).toBe(savedSettings);
    expect(localStorage.getItem(REDUCED_MOTION_STORAGE_KEY)).toBe('1');
    expect(localStorage.getItem('pokebreeder_cache_seed')).toBeNull();
    expect(localStorage.getItem('unrelated-key')).toBe('keep');
    expect(sessionStorage.getItem('pokebreeder_cache_opfs')).toBeNull();
    expect(sessionStorage.getItem('brain_boot_state')).toBe('loading');
  });

  it('reports honest RAM mock capabilities, including the safeguard URL flag', () => {
    window.history.pushState({}, '', '/?safeguard=1');
    const caps = probeBootCapabilities();
    window.history.pushState({}, '', '/');

    expect(caps.storageMode).toBe('ram');
    expect(caps.safeGuard).toBe(true);
    expect(caps.webgpu).toBe('unknown');
    expect(caps.wasmSimd).toBe('unknown');
    expect(caps.isInAppWebView).toBe(false);
    expect(caps.voice.enabled).toBe(false);
    expect(caps.ears.enabled).toBe(false);
  });

  it('honours the reduced-motion localStorage flag and defaults safeguard off', () => {
    localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, '1');
    const caps = probeBootCapabilities();
    expect(caps.reducedMotion).toBe(true);
    expect(caps.safeGuard).toBe(false);
  });

  it('wraps MockBreederEngine for real solves and exposes a brain-disabled profile', async () => {
    const engine = createWebEngine();
    const preset = engine.getPresets()[0]!;
    const result = await engine.solveStructured(preset.ir, DEFAULT_SETTINGS);

    expect(result.kind).toBe('solved');
    expect(engine.getCapabilities().storageMode).toBe('ram');
    expect(engine.getBrainProfile().canRunLocally).toBe(false);
  });

  it('bootMemory resolves immediately for the in-memory mock without any solve', async () => {
    const engine = createWebEngine();
    await expect(engine.bootMemory()).resolves.toBeUndefined();
    // Boot-only: no turn was produced by the boot action itself.
    expect(engine.getEyesRuntimeStatus?.()?.state).toBe('ready');
  });

  it('propagates the safeGuard option to capabilities and the brain profile', () => {
    const engine = createWebEngine({ safeGuard: true });
    expect(engine.getCapabilities().safeGuard).toBe(true);
    expect(engine.getBrainProfile().tier).toBe('SAFE_GUARD');
  });
});
