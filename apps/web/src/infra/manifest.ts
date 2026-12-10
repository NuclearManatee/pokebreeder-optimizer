import manifestValidator from './manifestValidator.generated.js';
import { InfraError } from './errors';

export interface ManifestSeed {
  url: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  compression: 'gzip';
  uncompressedSizeBytes: number;
  domainPerimeter: 'strict-gen9-scarlet-violet';
}

export interface ModelVariant {
  url: string;
  filename: string;
  quant: 'Q4_K_M' | 'Q4_K_S' | 'Q3_K_M';
  sizeBytes: number;
  sha256: string;
  recommendedMinRamMb: number;
  targetTier: 'desktop_default' | 'desktop_compact' | 'ios_experimental';
}

export interface ManifestAudioAsset {
  url: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  license: 'MIT' | 'Apache-2.0' | 'CC0-1.0' | 'CC-BY-4.0';
  notice_url: string;
}

export interface ManifestAudio {
  piper?: ManifestAudioAsset | null;
  moonshine?: ManifestAudioAsset | null;
}

export interface Manifest {
  schema_version: string;
  manifest_version: string;
  published_at: string;
  git_sha: string;
  contract_version: string;
  dsl_gbnf_sha256: string;
  attribution: {
    upstream_model: string;
    license: string;
    license_url: string;
    notice_url: string;
    modifications_url: string;
    data_attribution: string;
  };
  database: { seed: ManifestSeed };
  models: {
    silly_brain: { display_name: string; base_model: string; variants: { q4_k_m: ModelVariant } };
    brain_plus: {
      display_name: string;
      base_model: string;
      training_run_id: string;
      eval_id: string;
      variants: { q4_k_m: ModelVariant; q4_k_s: ModelVariant | null; q3_k_m: ModelVariant | null };
    };
  };
  audio?: ManifestAudio | null;
}

export interface BuildContract {
  contractVersion: string;
  dslGbnfSha256: string;
}

/** Contract values inlined from contracts/prompts.json by vite.config.ts. */
export function getBuildContract(): BuildContract {
  return {
    contractVersion: __BUILD_CONTRACT_VERSION__,
    dslGbnfSha256: __BUILD_DSL_GBNF_SHA256__,
  };
}

/**
 * C13d: the schema is precompiled at build/test time into
 * manifestValidator.generated.js (see manifestValidator.codegen.ts), so the
 * browser never runs Ajv's runtime compile (`new Function`) and the production
 * CSP does not need 'unsafe-eval'. The Ajv error contract (errors with
 * instancePath/message, schema inlined in the generated module) is unchanged.
 */
function validateWithSchema(value: unknown): value is Manifest {
  if (manifestValidator(value)) return true;
  const detail = manifestValidator.errors;
  const message = detail?.map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`.trim()).join('; ');
  throw new InfraError('MANIFEST_INVALID', `manifest.json does not match manifest.schema.json${message ? `: ${message}` : ''}`);
}

export function parseManifest(value: unknown): Manifest {
  if (typeof value !== 'object' || value === null) {
    throw new InfraError('MANIFEST_INVALID', 'manifest.json must be a JSON object');
  }
  validateWithSchema(value);
  const manifest = value as Manifest;
  // The content-addressed filename must carry the hash the runtime verifies,
  // otherwise a republished sha256 could silently hydrate the old bytes.
  const expected = `pokedex-seed-${manifest.database.seed.sha256.slice(0, 12)}.json.gz`;
  if (manifest.database.seed.filename !== expected) {
    throw new InfraError(
      'MANIFEST_INVALID',
      `database.seed.filename ${manifest.database.seed.filename} does not match sha256 prefix (${expected})`,
    );
  }
  return manifest;
}

/**
 * Verifies that the R2 manifest was published for the same DSL contract as
 * this bundle. A mismatch must block model activation, never run inference.
 */
export function assertContractParity(manifest: Manifest, build: BuildContract = getBuildContract()): void {
  if (manifest.contract_version !== build.contractVersion) {
    throw new InfraError(
      'CONTRACT_VERSION_MISMATCH',
      `manifest contract_version ${manifest.contract_version} != bundle ${build.contractVersion}`,
    );
  }
  if (manifest.dsl_gbnf_sha256 !== build.dslGbnfSha256) {
    throw new InfraError(
      'CONTRACT_VERSION_MISMATCH',
      `manifest dsl_gbnf_sha256 ${manifest.dsl_gbnf_sha256} != bundle ${build.dslGbnfSha256}`,
    );
  }
}

export interface FetchManifestOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Test seam: defaults to the values inlined from contracts/prompts.json. */
  buildContract?: BuildContract;
  /** `?q3_preview=1` reads the staging index for DiagHarness only, never as the default. */
  stagingManifestUrl?: string;
}

/** Fetches, validates and contract-checks the atomic R2 manifest. */
export async function loadManifest(baseUrl: string, options: FetchManifestOptions = {}): Promise<Manifest> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = options.stagingManifestUrl ?? `${baseUrl.replace(/\/+$/, '')}/manifest.json`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetchImpl(url, { cache: 'no-cache', signal: controller.signal });
    if (!response.ok) {
      throw new InfraError('R2_UNREACHABLE', `manifest fetch failed: HTTP ${response.status} ${url}`);
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (err) {
      throw new InfraError('MANIFEST_INVALID', 'manifest.json is not valid JSON', { cause: err });
    }
    const manifest = parseManifest(json);
    // The seed must come from the origin we trust for the manifest, never a
    // foreign origin injected into a manifest.
    const baseOrigin = new URL(baseUrl).origin;
    if (new URL(manifest.database.seed.url).origin !== baseOrigin) {
      throw new InfraError(
        'MANIFEST_INVALID',
        `database.seed.url origin ${new URL(manifest.database.seed.url).origin} != ${baseOrigin}`,
      );
    }
    // R2-B07a1-16: every binary asset URL (seed, model variants, audio) must
    // share the manifest origin so a tampered manifest cannot redirect the
    // download to a foreign host. The legal/attribution URLs are exempt.
    const pinned: Array<[field: string, url: string]> = [
      ['models.silly_brain.variants.q4_k_m.url', manifest.models.silly_brain.variants.q4_k_m.url],
      ['models.brain_plus.variants.q4_k_m.url', manifest.models.brain_plus.variants.q4_k_m.url],
    ];
    if (manifest.models.brain_plus.variants.q4_k_s) {
      pinned.push(['models.brain_plus.variants.q4_k_s.url', manifest.models.brain_plus.variants.q4_k_s.url]);
    }
    if (manifest.models.brain_plus.variants.q3_k_m) {
      pinned.push(['models.brain_plus.variants.q3_k_m.url', manifest.models.brain_plus.variants.q3_k_m.url]);
    }
    for (const key of ['piper', 'moonshine'] as const) {
      const asset = manifest.audio?.[key];
      if (asset) pinned.push([`audio.${key}.url`, asset.url]);
    }
    for (const [field, url] of pinned) {
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        throw new InfraError('MANIFEST_INVALID', `${field} is not a parseable URL: ${url}`);
      }
      if (origin !== baseOrigin) {
        throw new InfraError('MANIFEST_INVALID', `${field} origin ${origin} != manifest origin ${baseOrigin}`);
      }
    }
    assertContractParity(manifest, options.buildContract ?? getBuildContract());
    return manifest;
  } catch (err) {
    if (err instanceof InfraError) throw err;
    throw new InfraError('R2_UNREACHABLE', `manifest fetch failed: ${String(err)}`, { cause: err });
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

export function resolveSeed(manifest: Manifest): ManifestSeed {
  return manifest.database.seed;
}
