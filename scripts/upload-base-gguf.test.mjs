import { describe, expect, it } from 'vitest';

import { planBaseGguf } from './upload-base-gguf.mjs';

const BASE = 'https://pokebreeder.r2.cremaschi.dev';
const SHA = 'e23f65fc343fc44cb6c00083102ca2688e754f3fb0fce739094962decfd04e27';

function manifest(overrides = {}) {
  return {
    models: {
      silly_brain: {
        variants: {
          q4_k_m: {
            url: `${BASE}/models/qwen3.5-0.8b-base.q4_k_m.gguf`,
            filename: 'qwen3.5-0.8b-base.q4_k_m.gguf',
            sizeBytes: 547308640,
            sha256: SHA,
            ...overrides,
          },
        },
      },
    },
  };
}

const local = { publicBase: BASE, localSize: 547308640, localSha256: SHA };

describe('planBaseGguf', () => {
  it('maps the manifest variant to models/<filename> and returns the verified plan', () => {
    expect(planBaseGguf({ manifest: manifest(), ...local })).toEqual({
      key: 'models/qwen3.5-0.8b-base.q4_k_m.gguf',
      url: `${BASE}/models/qwen3.5-0.8b-base.q4_k_m.gguf`,
      size: 547308640,
      sha256: SHA,
    });
  });

  it('refuses when the manifest url is not the models/<filename> key under the public base', () => {
    const m = manifest({ url: 'https://evil.example/models/qwen3.5-0.8b-base.q4_k_m.gguf' });
    expect(() => planBaseGguf({ manifest: m, ...local })).toThrow(/refusing to guess/);
  });

  it('refuses when the local size differs from the manifest', () => {
    expect(() => planBaseGguf({ manifest: manifest(), ...local, localSize: 1 })).toThrow(/sizeBytes/);
  });

  it('refuses when the local sha256 differs from the manifest', () => {
    expect(() => planBaseGguf({ manifest: manifest(), ...local, localSha256: 'f'.repeat(64) })).toThrow(/sha256/);
  });

  it('refuses a manifest without a silly_brain q4_k_m variant', () => {
    expect(() => planBaseGguf({ manifest: { models: {} }, ...local })).toThrow(/no models.silly_brain/);
  });
});
