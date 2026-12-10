// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { BootCapabilities } from '../infra/types';
import { parseManifest } from '../infra/manifest';
import { preflightBrain } from '../infra/preflight';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PILOT_MANIFEST = `${REPO_ROOT}infra/local-test-lab/fixtures/manifest.pilot.json`;
const PROMPTS = `${REPO_ROOT}contracts/prompts.json`;

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function caps(overrides: Partial<BootCapabilities> = {}): BootCapabilities {
  return {
    isIOS: false,
    isAndroid: false,
    isSafariDesktop: false,
    isFirefox: false,
    isBrave: false,
    isInAppWebView: false,
    isIframe: false,
    crossOriginIsolated: true,
    hasSharedArrayBuffer: true,
    hasWasmSimd: true,
    deviceMemoryGB: 8,
    hardwareConcurrency: 8,
    connectionHint: { effectiveType: '4g', downlinkMbps: 10, saveData: false },
    previousBrainCrash: false,
    gpuBlacklisted: false,
    hasAudioContext: true,
    hasSpeechSynthesis: true,
    hasSpeechRecognition: false,
    ...overrides,
  };
}

describe('LOCAL-TEST-LAB pilot manifest (D6)', () => {
  it('validates against manifest.schema.json and pins the bundle contract', () => {
    const manifest = parseManifest(readJson(PILOT_MANIFEST));
    const prompts = readJson<{ contract_version: string; dsl_gbnf_sha256: string }>(PROMPTS);

    expect(manifest.contract_version).toBe(prompts.contract_version);
    expect(manifest.dsl_gbnf_sha256).toBe(prompts.dsl_gbnf_sha256);
  });

  it('maps BOTH silly_brain and brain_plus to the same pilot GGUF', () => {
    const manifest = parseManifest(readJson(PILOT_MANIFEST));
    const silly = manifest.models.silly_brain.variants.q4_k_m;
    const plus = manifest.models.brain_plus.variants.q4_k_m;

    expect(silly.filename).toBe('pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf');
    expect(plus.filename).toBe(silly.filename);
    expect(plus.sha256).toBe(silly.sha256);
    expect(plus.sizeBytes).toBe(silly.sizeBytes);
    expect(manifest.models.brain_plus.variants.q4_k_s).toBeNull();
    expect(manifest.models.brain_plus.variants.q3_k_m).toBeNull();
  });

  it('is accepted by preflightBrain on a FULL desktop profile', async () => {
    const manifest = parseManifest(readJson(PILOT_MANIFEST));
    const variant = manifest.models.brain_plus.variants.q4_k_m;

    const profile = await preflightBrain({
      caps: caps(),
      modelMeta: variant,
      estimate: async () => ({ quotaBytes: 8_000_000_000, usageBytes: 0 }),
    });

    expect(profile.tier).toBe('FULL');
    expect(profile.hasEnoughQuota).toBe(true);
    expect(profile.modelVariant).toBe('q4_k_m');
    expect(profile.wllamaConfig.disablePromptCache).toBe(true);
    expect(profile.wllamaConfig.enableThinking).toBe(false);
  });

  it('still resolves SAFE_GUARD on iOS (Mobile Guard, no auto-download)', async () => {
    const manifest = parseManifest(readJson(PILOT_MANIFEST));
    const variant = manifest.models.silly_brain.variants.q4_k_m;

    const profile = await preflightBrain({
      caps: caps({ isIOS: true }),
      modelMeta: variant,
      estimate: async () => ({ quotaBytes: 8_000_000_000, usageBytes: 0 }),
    });

    expect(profile.tier).toBe('SAFE_GUARD');
    expect(profile.requiresUserOptIn).toBe(true);
    expect(profile.wllamaConfig.n_ctx).toBe(768);
  });
});
