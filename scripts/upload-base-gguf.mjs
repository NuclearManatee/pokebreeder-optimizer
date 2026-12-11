#!/usr/bin/env node
/**
 * B07b hotfix · Upload the Silly Brain base GGUF to the R2 path the live manifest expects.
 *
 * The live manifest.json points models.silly_brain.variants.q4_k_m at
 * <VITE_R2_PUBLIC_URL>/models/<filename>, but the object was never uploaded (404).
 * This script uploads the local base GGUF to exactly that key, after proving the
 * local bytes match the manifest's sizeBytes and sha256.
 *
 * Usage:
 *   node scripts/upload-base-gguf.mjs            # dry run: validates, zero writes
 *   node scripts/upload-base-gguf.mjs --execute  # uploads, then HEAD-verifies
 *
 * Credentials are read from gitignored .env.local (R2_ENDPOINT, R2_BUCKET,
 * R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, VITE_R2_PUBLIC_URL). Nothing is printed.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { headObject, putFile } from './finetune/r2.mjs';

const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
const LOCAL_GGUF = 'artifacts/models/qwen3.5-0.8b-base.q4_k_m.gguf';

export function planBaseGguf({ manifest, publicBase, localSize, localSha256 }) {
  const variant = manifest?.models?.silly_brain?.variants?.q4_k_m;
  if (!variant) throw new Error('manifest has no models.silly_brain.variants.q4_k_m');
  const base = String(publicBase).replace(/\/+$/, '');
  const key = `models/${variant.filename}`;
  if (variant.url !== `${base}/${key}`) {
    throw new Error(`manifest url ${variant.url} does not equal ${base}/${key}; refusing to guess the R2 key`);
  }
  if (localSize !== variant.sizeBytes) {
    throw new Error(`local size ${localSize} != manifest sizeBytes ${variant.sizeBytes}`);
  }
  if (localSha256 !== variant.sha256) {
    throw new Error(`local sha256 ${localSha256} != manifest sha256 ${variant.sha256}`);
  }
  return { key, url: variant.url, size: variant.sizeBytes, sha256: variant.sha256 };
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function loadEnvLocal(rootDir) {
  const envPath = join(rootDir, '.env.local');
  if (!existsSync(envPath)) return {};
  const env = {};
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const eq = line.indexOf('=');
    env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return env;
}

async function main(argv) {
  const execute = argv.includes('--execute');
  const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const env = { ...loadEnvLocal(repoRoot), ...process.env };
  for (const key of ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'VITE_R2_PUBLIC_URL']) {
    if (!env[key]) throw new Error(`Missing ${key} in .env.local`);
  }
  const publicBase = env.VITE_R2_PUBLIC_URL.replace(/\/+$/, '');

  const manifestRes = await fetch(`${publicBase}/manifest.json`, { cache: 'no-cache' });
  if (!manifestRes.ok) throw new Error(`live manifest fetch failed: HTTP ${manifestRes.status}`);
  const manifest = await manifestRes.json();

  const localPath = join(repoRoot, LOCAL_GGUF);
  if (!existsSync(localPath)) throw new Error(`local base GGUF missing: ${LOCAL_GGUF}`);
  const plan = planBaseGguf({
    manifest,
    publicBase,
    localSize: statSync(localPath).size,
    localSha256: sha256File(localPath),
  });
  console.log(`plan: ${localPath} -> ${plan.url} (${plan.size} bytes, sha256 ${plan.sha256})`);

  const before = await headObject(env, plan.key);
  if (before.ok && before.size === plan.size && before.sha256 === plan.sha256) {
    console.log('remote object already present with matching size and sha256; nothing to upload');
    return 0;
  }
  if (before.ok) {
    throw new Error(`remote ${plan.key} exists with different size/sha256; refusing to overwrite`);
  }
  if (!execute) {
    console.log('dry run: no writes. Re-run with --execute to upload.');
    return 0;
  }

  await putFile(env, plan.key, localPath, {
    sha256: plan.sha256,
    size: plan.size,
    cacheControl: CACHE_IMMUTABLE,
  });
  console.log(`uploaded ${plan.key}`);

  const after = await headObject(env, plan.key);
  if (!after.ok || after.size !== plan.size || after.sha256 !== plan.sha256) {
    throw new Error(`HEAD verification failed for ${plan.key}`);
  }
  console.log('HEAD verified (size and sha256 metadata). Next: npm run verify:headers -- <prod-url>');
  return 0;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
