#!/usr/bin/env node
/**
 * Judge-facing model downloader: fetches the published R2 manifest.json and
 * downloads every declared Brain variant GGUF into `artifacts/models/`,
 * verifying size and sha256 before the file is adopted (partial `.part`
 * files are discarded on mismatch). Idempotent: an already-present file with
 * the manifest's sha256 is skipped, so re-running costs one HEAD-worth of
 * hashing and no bandwidth.
 *
 * The published manifests are the single source of truth for filenames,
 * sizes and hashes — this script never hardcodes them.
 *
 * Base URL resolution (first hit wins):
 *   1. `--base <url>` CLI flag
 *   2. `POKEBREEDER_R2_URL` env var
 *   3. `VITE_R2_PUBLIC_URL` from gitignored `.env.local`
 *   4. default `https://pokebreeder.r2.cremaschi.dev`
 *
 * Usage:
 *   npm run download-models
 *   node scripts/download-models.mjs --base https://pokebreeder.r2.cremaschi.dev
 *
 * Credentials: none — the R2 bucket objects are served publicly over HTTPS.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_BASE = 'https://pokebreeder.r2.cremaschi.dev';

/** Collects sha256 while the response streams to disk; returns the digest. */
async function downloadToFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`download failed: HTTP ${res.status} for ${url}`);
  }
  const hash = createHash('sha256');
  const partPath = `${destPath}.part`;
  const out = createWriteStream(partPath);
  for await (const chunk of res.body) {
    hash.update(chunk);
    if (!out.write(chunk)) {
      await new Promise((drain) => out.once('drain', drain));
    }
  }
  out.end();
  await new Promise((done, fail) => {
    out.on('error', fail);
    out.on('finish', done);
  });
  return { sha256: hash.digest('hex'), partPath };
}

function sha256Of(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

export function collectVariants(manifest) {
  const models = manifest?.models;
  if (typeof models !== 'object' || models === null) {
    throw new Error('manifest.json has no "models" section');
  }
  const out = [];
  for (const [role, model] of Object.entries(models)) {
    const variants = model?.variants ?? {};
    for (const [quant, variant] of Object.entries(variants)) {
      if (variant && typeof variant.url === 'string' && typeof variant.sha256 === 'string') {
        out.push({ role, quant, url: variant.url, filename: variant.filename, sizeBytes: variant.sizeBytes, sha256: variant.sha256 });
      }
    }
  }
  if (out.length === 0) {
    throw new Error('manifest.json declares no downloadable model variants');
  }
  return out;
}

export async function downloadModels({ baseUrl, modelsDir, log = () => {} }) {
  const base = String(baseUrl).replace(/\/+$/, '');
  mkdirSync(modelsDir, { recursive: true });
  const manifestRes = await fetch(`${base}/manifest.json`, { cache: 'no-cache' });
  if (!manifestRes.ok) {
    throw new Error(`manifest fetch failed: HTTP ${manifestRes.status} for ${base}/manifest.json`);
  }
  const manifest = await manifestRes.json();
  const variants = collectVariants(manifest);

  let downloaded = 0;
  let skipped = 0;
  for (const variant of variants) {
    const destPath = join(modelsDir, variant.filename);
    if (existsSync(destPath)) {
      const local = await sha256Of(destPath);
      if (local === variant.sha256) {
        log(`skip ${variant.filename} (already present, sha256 verified)`);
        skipped += 1;
        continue;
      }
      log(`mismatch on existing ${variant.filename}; re-downloading`);
      unlinkSync(destPath);
    }
    const probe = await fetch(variant.url, { method: 'HEAD' });
    if (!probe.ok) {
      throw new Error(`model object unavailable: HTTP ${probe.status} for ${variant.url}`);
    }
    log(`downloading ${variant.role}/${variant.quant} -> ${variant.filename} (${variant.sizeBytes} bytes)`);
    const { sha256, partPath } = await downloadToFile(variant.url, destPath);
    if (sha256 !== variant.sha256) {
      unlinkSync(partPath);
      throw new Error(`sha256 mismatch for ${variant.url}: got ${sha256}, manifest says ${variant.sha256}`);
    }
    const size = statSync(partPath).size;
    if (typeof variant.sizeBytes === 'number' && size !== variant.sizeBytes) {
      unlinkSync(partPath);
      throw new Error(`size mismatch for ${variant.url}: got ${size}, manifest says ${variant.sizeBytes}`);
    }
    renameSync(partPath, destPath);
    log(`verified ${variant.filename} (sha256 + size OK)`);
    downloaded += 1;
  }
  return { downloaded, skipped, total: variants.length };
}

function loadEnvLocalBase(rootDir) {
  const envPath = join(rootDir, '.env.local');
  if (!existsSync(envPath)) return null;
  const contents = readFileSync(envPath, 'utf8');
  const match = contents.match(/^VITE_R2_PUBLIC_URL=(.*)$/m);
  return match ? match[1].trim() : null;
}

async function main(argv) {
  const flagBase = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : null;
  const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
  let baseUrl = flagBase ?? process.env.POKEBREEDER_R2_URL ?? null;
  if (!baseUrl) {
    baseUrl = loadEnvLocalBase(repoRoot);
  }
  baseUrl = baseUrl || DEFAULT_BASE;
  console.log(`base: ${baseUrl}`);
  const result = await downloadModels({
    baseUrl,
    modelsDir: join(repoRoot, 'artifacts', 'models'),
    log: (line) => console.log(`[download-models] ${line}`),
  });
  console.log(`done: ${result.downloaded} downloaded, ${result.skipped} already verified, ${result.total} total`);
  console.log('BRAIN is ready: npm run cli -- ask "Which Pokemon can bridge Monster and Field?"');
  return 0;
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
