// @vitest-environment node
/**
 * C13d (SEC-F2 follow-up): the manifest schema is precompiled with Ajv
 * standalone code generation at build/test time into
 * manifestValidator.generated.js — a plain ESM module. The browser never runs
 * Ajv's runtime compile (`new Function`), so the production CSP drops
 * 'unsafe-eval' (see csp.test.ts). These tests pin three properties:
 *   1. the checked-in generated module is fresh (matches the generator),
 *   2. the generated code is self-contained pure ESM (no require/eval),
 *   3. the generated validator keeps the Ajv behavior contract
 *      (accept/reject, error list, format validation).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import manifestValidator from './manifestValidator.generated.js';
import { GENERATED_MODULE_URL, generateManifestValidatorModule } from './manifestValidator.codegen';

const generatedModulePath = fileURLToPath(GENERATED_MODULE_URL);

const VALID_MANIFEST = {
  schema_version: '1.0.0',
  manifest_version: 'rel-20261208T100000Z-76ffbc1',
  published_at: '2026-12-08T10:00:00Z',
  git_sha: '7'.repeat(40),
  contract_version: 'dsl-v1-0123456789ab',
  dsl_gbnf_sha256: 'a'.repeat(64),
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
      sha256: 'b'.repeat(64),
      compression: 'gzip',
      uncompressedSizeBytes: 10_420_082,
      domainPerimeter: 'strict-gen9-scarlet-violet',
    },
  },
  models: {
    silly_brain: {
      display_name: 'Silly',
      base_model: 'Qwen/Qwen3.5-0.8B',
      variants: {
        q4_k_m: {
          url: 'https://r2.test/poke-breeder-test/models/x.gguf',
          filename: 'x.gguf',
          quant: 'Q4_K_M',
          sizeBytes: 100_000_000,
          sha256: 'a'.repeat(64),
          recommendedMinRamMb: 4096,
          targetTier: 'desktop_default',
        },
      },
    },
    brain_plus: {
      display_name: 'Plus',
      base_model: 'Qwen/Qwen3.5-0.8B',
      training_run_id: 'train-20261208T100000Z-lab',
      eval_id: 'eval-20261208T100000Z-lab',
      variants: { q4_k_m: VALID_VARIANT(), q4_k_s: null, q3_k_m: null },
    },
  },
};

function VALID_VARIANT() {
  return {
    url: 'https://r2.test/poke-breeder-test/models/x.gguf',
    filename: 'x.gguf',
    quant: 'Q4_K_M',
    sizeBytes: 100_000_000,
    sha256: 'a'.repeat(64),
    recommendedMinRamMb: 4096,
    targetTier: 'desktop_default',
  };
}

describe('C13d: manifest validator is precompiled (no runtime Ajv eval)', () => {
  it('generated module on disk is fresh (regenerate via manifestValidator.codegen.ts)', () => {
    expect(readFileSync(generatedModulePath, 'utf8')).toBe(generateManifestValidatorModule());
  });

  it('generated code is self-contained pure ESM without eval', () => {
    const code = readFileSync(generatedModulePath, 'utf8');
    expect(code).not.toMatch(/\brequire\(/);
    expect(code).not.toMatch(/\bnew Function\b/);
    expect(code).not.toMatch(/\beval\(/);
  });

  it('accepts a schema-valid manifest', () => {
    expect(manifestValidator(VALID_MANIFEST)).toBe(true);
  });

  it('rejects a schema-invalid manifest and populates the Ajv error contract', () => {
    const invalid = {
      ...VALID_MANIFEST,
      models: {
        ...VALID_MANIFEST.models,
        brain_plus: { ...VALID_MANIFEST.models.brain_plus, training_run_id: 'local-test-lab-seed' },
      },
    };
    expect(manifestValidator(invalid)).toBe(false);
    expect(manifestValidator.errors).not.toBeNull();
    const paths = (manifestValidator.errors ?? []).map((e) => e.instancePath);
    expect(paths).toContain('/models/brain_plus/training_run_id');
  });

  it('rejects a non-RFC3339 published_at (date-time format validation preserved)', () => {
    const invalid = { ...VALID_MANIFEST, published_at: 'yesterday' };
    expect(manifestValidator(invalid)).toBe(false);
    expect(manifestValidator.errors?.[0]?.message).toContain('format');
  });

  it('rejects a non-URI license_url (uri format validation preserved)', () => {
    const invalid = {
      ...VALID_MANIFEST,
      attribution: { ...VALID_MANIFEST.attribution, license_url: 'not a uri' },
    };
    expect(manifestValidator(invalid)).toBe(false);
    expect(manifestValidator.errors?.[0]?.message).toContain('format');
  });
});
