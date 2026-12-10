import { describe, expect, it, vi } from 'vitest';

import { assertContractParity, loadManifest, parseManifest, type Manifest } from './manifest';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

export function validManifest(overrides: Partial<Manifest> = {}): Manifest {
  const variant = {
    url: 'https://r2.test/poke-breeder-test/models/x.gguf',
    filename: 'x.gguf',
    quant: 'Q4_K_M' as const,
    sizeBytes: 100_000_000,
    sha256: SHA_A,
    recommendedMinRamMb: 4096,
    targetTier: 'desktop_default' as const,
  };
  return {
    schema_version: '1.0.0',
    manifest_version: 'rel-20261208T100000Z-76ffbc1',
    published_at: '2026-12-08T10:00:00Z',
    git_sha: '7'.repeat(40),
    contract_version: 'dsl-v1-0123456789ab',
    dsl_gbnf_sha256: SHA_A,
    attribution: {
      upstream_model: 'Qwen/Qwen3.5-0.8B',
      license: 'Apache-2.0',
      license_url: 'https://r2.test/legal/LICENSE-APACHE-2.0.txt',
      notice_url: 'https://r2.test/legal/THIRD_PARTY_NOTICES.md',
      modifications_url: 'https://r2.test/legal/MODIFICATIONS.md',
      data_attribution: 'PokeAPI/api-data (BSD-3-Clause)',
    },
    database: {
      seed: {
        url: 'https://r2.test/poke-breeder-test/db/pokedex-seed-bbbbbbbbbbbb.json.gz',
        filename: 'pokedex-seed-bbbbbbbbbbbb.json.gz',
        sizeBytes: 375_268,
        sha256: SHA_B,
        compression: 'gzip',
        uncompressedSizeBytes: 10_420_082,
        domainPerimeter: 'strict-gen9-scarlet-violet',
      },
    },
    models: {
      silly_brain: { display_name: 'Silly', base_model: 'Qwen/Qwen3.5-0.8B', variants: { q4_k_m: variant } },
      brain_plus: {
        display_name: 'Plus',
        base_model: 'Qwen/Qwen3.5-0.8B',
        training_run_id: 'train-20261208T100000Z-lab',
        eval_id: 'eval-20261208T100000Z-lab',
        variants: { q4_k_m: variant, q4_k_s: null, q3_k_m: null },
      },
    },
    ...overrides,
  };
}

const BUILD = { contractVersion: 'dsl-v1-0123456789ab', dslGbnfSha256: SHA_A };

describe('parseManifest', () => {
  it('accepts a schema-valid manifest', () => {
    expect(parseManifest(validManifest()).contract_version).toBe('dsl-v1-0123456789ab');
  });

  it('rejects a non-object', () => {
    expect(() => parseManifest(null)).toThrowError(/MANIFEST|JSON object/);
  });

  it('rejects schema-invalid training_run_id (the LOCAL-TEST-LAB seeder bug)', () => {
    const manifest = validManifest();
    manifest.models.brain_plus.training_run_id = 'local-test-lab-seed';
    expect(() => parseManifest(manifest)).toThrowError(/manifest.schema.json/);
  });

  it('rejects a seed filename that does not carry the sha256 prefix', () => {
    const manifest = validManifest();
    manifest.database.seed.filename = 'pokedex-seed-0123456789ab.json.gz';
    expect(() => parseManifest(manifest)).toThrowError(/does not match sha256 prefix/);
  });

  it('rejects a seed below the 10 KB minimum', () => {
    const manifest = validManifest();
    manifest.database.seed.sizeBytes = 1024;
    expect(() => parseManifest(manifest)).toThrowError(/database\/seed/);
  });
});

describe('assertContractParity', () => {
  it('passes when contract_version and dsl hash match', () => {
    expect(() => assertContractParity(validManifest(), BUILD)).not.toThrow();
  });

  it('throws CONTRACT_VERSION_MISMATCH on a version mismatch', () => {
    expect(() => assertContractParity(validManifest({ contract_version: 'dsl-v1-ffffffffffff' }), BUILD)).toThrowError(
      /CONTRACT_VERSION_MISMATCH|contract_version/,
    );
  });

  it('throws CONTRACT_VERSION_MISMATCH on a grammar hash mismatch', () => {
    expect(() => assertContractParity(validManifest({ dsl_gbnf_sha256: SHA_B }), BUILD)).toThrowError(/dsl_gbnf_sha256/);
  });
});

describe('loadManifest', () => {
  it('fetches, validates and contract-checks', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(validManifest()), { status: 200 }));
    const manifest = await loadManifest('https://r2.test/bucket/', {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      buildContract: BUILD,
    });
    expect(manifest.manifest_version).toBe('rel-20261208T100000Z-76ffbc1');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://r2.test/bucket/manifest.json',
      expect.objectContaining({ cache: 'no-cache' }),
    );
  });

  it('rejects a seed URL pointing at a foreign origin', async () => {
    const manifest = validManifest();
    manifest.database.seed.url = 'https://evil.example/db/pokedex-seed-bbbbbbbbbbbb.json.gz';
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
  });

  it('rejects a model variant URL pointing at a foreign origin (R2-B07a1-16)', async () => {
    const manifest = validManifest();
    manifest.models.silly_brain.variants.q4_k_m.url = 'https://evil.example/models/x.gguf';
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
  });

  it('rejects an optional brain_plus variant URL pointing at a foreign origin (R2-B07a1-16)', async () => {
    const manifest = validManifest();
    manifest.models.brain_plus.variants.q3_k_m = {
      ...validManifest().models.silly_brain.variants.q4_k_m,
      quant: 'Q3_K_M' as const,
      url: 'https://mirror.example/models/brain-plus-q3.gguf',
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
  });

  it('rejects an audio asset URL pointing at a foreign origin (R2-B07a1-16)', async () => {
    const manifest = validManifest();
    manifest.audio = {
      piper: {
        url: 'https://cdn.example/audio/piper.onnx',
        filename: 'piper.onnx',
        sizeBytes: 1,
        sha256: SHA_A,
        license: 'MIT',
        notice_url: 'https://r2.test/legal/piper-NOTICE.txt',
      },
      moonshine: null,
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
  });

  it('keeps attribution URLs exempt from origin pinning (R2-B07a1-16)', async () => {
    const manifest = validManifest();
    manifest.attribution.notice_url = 'https://legal.example/THIRD_PARTY_NOTICES.md';
    manifest.attribution.license_url = 'https://legal.example/LICENSE-APACHE-2.0.txt';
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).resolves.toBeDefined();
  });

  it('maps invalid JSON to MANIFEST_INVALID, not R2_UNREACHABLE', async () => {
    const fetchImpl = vi.fn(async () => new Response('{not json', { status: 200 }));
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
  });

  it('maps HTTP failures to R2_UNREACHABLE', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 502 }));
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
  });

  it('maps network failures to R2_UNREACHABLE', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      loadManifest('https://r2.test/bucket', { fetchImpl: fetchImpl as unknown as typeof fetch, buildContract: BUILD }),
    ).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
  });
});
