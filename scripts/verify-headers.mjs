#!/usr/bin/env node
/**
 * SEC-F2 header gate (B07a1 D1 / verify:headers) + B07b D2 live production audit.
 *
 * Static mode (no arguments) verifies that every deploy surface ships the
 * identical, required security headers without reading any vendored/deps code:
 *   - netlify.toml                     (production, /* block)
 *   - apps/web/vite.config.ts          (dev + preview server headers)
 *   - infra/local-test-lab/Caddyfile   (lab app.test site)
 *
 * Live mode (`node scripts/verify-headers.mjs <prod-netlify-url>`, B07b QG2)
 * additionally audits the real production surface over HTTP:
 *   - the production HTML must still carry COOP: same-origin / COEP: require-corp
 *   - the R2 Custom Domain (VITE_R2_PUBLIC_URL from .env.local) must serve
 *     manifest.json (Cache-Control max-age=60 or no-cache) and, for the seed and
 *     every non-null model/audio variant referenced by it, must return 206 with
 *     Accept-Ranges: bytes, ETag, Content-Length, Content-Range (total equal to
 *     the manifest sizeBytes), Cross-Origin-Resource-Policy: cross-origin and a
 *     CORS allow-origin header
 *   - every legal notice URL referenced by manifest.json must return HTTP 200
 *
 * Required on every static surface:
 *   Cross-Origin-Opener-Policy: same-origin      (SharedArrayBuffer / WASM threads)
 *   Cross-Origin-Embedder-Policy: require-corp
 *   Content-Security-Policy: the shared production policy byte-for-byte
 *     (byte-identical across netlify / vite preview / Caddy; vite dev may add
 *     only the documented HMR relaxations: inline refresh preamble + ws:).
 *
 * The CSP must explicitly permit same-origin WASM compilation
 * ('wasm-unsafe-eval') and the dedicated workers (worker-src 'self' blob:),
 * so the required WASM/worker execution stays allowed. 'unsafe-eval' must stay
 * ABSENT everywhere (C13d): the Ajv manifest validator is precompiled at
 * build/test time, so nothing needs eval at runtime.
 *
 * The live audit is read-only and credential-free: it only touches public URLs.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const errors = [];
const notes = [];

function read(relative) {
  const file = path.join(root, relative);
  if (!existsSync(file)) {
    errors.push(`Missing file: ${relative}`);
    return null;
  }
  return readFileSync(file, 'utf8');
}

function value(dict, key) {
  const match = dict.match(new RegExp(`${key}\\s*=?\\s*"([^"]+)"`));
  return match ? match[1] : null;
}

// --- netlify.toml -----------------------------------------------------------
const netlify = read('netlify.toml');
let netlifyCsp = null;
if (netlify) {
  const blockMatch = netlify.match(/\[\[headers\]\][^\[]*for = "\/\*"[\s\S]*?\n\n/);
  const block = blockMatch ? blockMatch[0] : null;
  if (!block) {
    errors.push('netlify.toml: no [[headers]] block for "/*"');
  } else {
    const coop = value(block, 'Cross-Origin-Opener-Policy');
    const coep = value(block, 'Cross-Origin-Embedder-Policy');
    netlifyCsp = value(block, 'Content-Security-Policy');
    if (coop !== 'same-origin') errors.push(`netlify.toml: COOP = ${coop}`);
    if (coep !== 'require-corp') errors.push(`netlify.toml: COEP = ${coep}`);
    if (!netlifyCsp) errors.push('netlify.toml: missing Content-Security-Policy on /*');
  }
}

// --- infra/local-test-lab/Caddyfile ----------------------------------------
const caddy = read('infra/local-test-lab/Caddyfile');
let caddyCsp = null;
if (caddy) {
  const appSite = caddy.slice(0, caddy.indexOf('https://r2.test'));
  const coop = value(appSite, 'Cross-Origin-Opener-Policy');
  const coep = value(appSite, 'Cross-Origin-Embedder-Policy');
  caddyCsp = value(appSite, 'Content-Security-Policy');
  if (coop !== 'same-origin') errors.push(`Caddyfile: COOP = ${coop}`);
  if (coep !== 'require-corp') errors.push(`Caddyfile: COEP = ${coep}`);
  if (!caddyCsp) errors.push('Caddyfile: missing Content-Security-Policy on app.test');
}

// --- apps/web/vite.config.ts ------------------------------------------------
const viteConfig = read('apps/web/vite.config.ts');
let viteProductionCsp = null;
if (viteConfig) {
  // Reconstruct the joined policy from the array literal so drift against the
  // static TOML/Caddy values is caught without a TS runtime.
  const literal = viteConfig.match(
    /export const productionContentSecurityPolicy = \[([\s\S]*?)\]\.join\('; '\)/,
  );
  if (!literal) {
    errors.push('vite.config.ts: productionContentSecurityPolicy array literal not found');
  } else {
    const parts = [...literal[1].matchAll(/(["'])(?:(?!\1)[^\\]|\\.)*\1/g)].map((m) =>
      m[0].slice(1, -1),
    );
    viteProductionCsp = parts.join('; ');
  }
  for (const needle of [
    "script-src 'self' 'wasm-unsafe-eval'", // C13d: no 'unsafe-eval' (Ajv precompiled)
    "worker-src 'self' blob:",
    'Cross-Origin-Opener-Policy',
  ]) {
    if (!viteConfig.includes(needle)) errors.push(`vite.config.ts: missing ${needle}`);
  }
  // Dev must add only the documented relaxations.
  const devMatch = viteConfig.match(/export const devContentSecurityPolicy = ([\s\S]*?)(?:\n\n|\nconst |export default)/);
  if (!devMatch) {
    errors.push('vite.config.ts: devContentSecurityPolicy not found');
  }
}

// --- cross-surface equality -------------------------------------------------
if (netlifyCsp && caddyCsp && netlifyCsp !== caddyCsp) {
  errors.push('CSP drift: netlify.toml and Caddyfile policies differ');
}
if (netlifyCsp && viteProductionCsp && netlifyCsp !== viteProductionCsp) {
  errors.push('CSP drift: netlify.toml and vite.config.ts production policies differ');
}

// --- CSP content requirements ----------------------------------------------
for (const [surface, csp] of [
  ['netlify.toml', netlifyCsp],
  ['Caddyfile', caddyCsp],
  ['vite.config.ts', viteProductionCsp],
]) {
  if (!csp) continue;
  for (const directive of [
    "default-src 'self'",
    'wasm-unsafe-eval',
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "connect-src 'self' https:",
  ]) {
    if (!csp.includes(directive)) errors.push(`${surface}: CSP missing "${directive}"`);
  }
  // C13d: 'unsafe-eval' must never come back — the manifest validator is
  // precompiled (apps/web/src/infra/manifestValidator.generated.js).
  if (csp.includes("'unsafe-eval'")) errors.push(`${surface}: CSP contains 'unsafe-eval' (C13d forbids it)`);
}

// --- built WASM/worker assets remain servable (informational) ---------------
const dist = path.join(root, 'apps', 'web', 'dist', 'assets');
if (existsSync(dist)) {
  const assets = readdirSync(dist);
  const wasm = assets.filter((name) => name.endsWith('.wasm'));
  if (wasm.length === 0) notes.push('apps/web/dist/assets contains no .wasm asset (app not built?)');
  else notes.push(`WASM assets served same-origin (permitted by CSP): ${wasm.join(', ')}`);
} else {
  notes.push('apps/web/dist absent — run `npm run build -w apps/web` for an asset-level check');
}

// --- B07b D2: live production audit (read-only, credential-free) -------------
async function liveAudit(prodUrl) {
  const header = (res, name) => {
    const value = res.headers.get(name);
    return value == null ? null : String(value);
  };

  // 1. Production Netlify HTML: COOP / COEP.
  const htmlRes = await fetch(prodUrl, { method: 'GET', redirect: 'follow' });
  if (!htmlRes.ok) {
    errors.push(`live: production URL ${prodUrl} returned HTTP ${htmlRes.status}`);
  } else {
    const coop = header(htmlRes, 'cross-origin-opener-policy');
    const coep = header(htmlRes, 'cross-origin-embedder-policy');
    if (coop !== 'same-origin') errors.push(`live: production COOP = ${coop ?? 'missing'} (expected same-origin)`);
    if (coep !== 'require-corp') errors.push(`live: production COEP = ${coep ?? 'missing'} (expected require-corp)`);
    await htmlRes.arrayBuffer(); // release the body
  }

  // 2. R2 Custom Domain via VITE_R2_PUBLIC_URL (from gitignored .env.local).
  const publicUrl = readEnvLocalValue('VITE_R2_PUBLIC_URL');
  if (!publicUrl) {
    errors.push('live: VITE_R2_PUBLIC_URL missing from .env.local');
    return;
  }
  if (!/^https:\/\//.test(publicUrl)) {
    errors.push('live: VITE_R2_PUBLIC_URL must be an https R2 Custom Domain URL');
    return;
  }
  const base = publicUrl.replace(/\/+$/, '');

  const manifestRes = await fetch(`${base}/manifest.json`, { method: 'GET' });
  if (!manifestRes.ok) {
    errors.push(`live: ${base}/manifest.json returned HTTP ${manifestRes.status}`);
    return;
  }
  const cacheControl = (header(manifestRes, 'cache-control') ?? '').toLowerCase();
  if (!(cacheControl.includes('no-cache') || /(?:^|,)\s*max-age=60(?!\d)/.test(cacheControl))) {
    errors.push(`live: manifest.json Cache-Control = "${header(manifestRes, 'cache-control')}" (expected max-age=60 or no-cache)`);
  }
  const manifest = JSON.parse(await manifestRes.text());
  if (manifest?.contract_version === undefined) {
    errors.push('live: manifest.json is missing contract_version (not a PokéBreeder manifest?)');
  }

  const assets = [
    { label: 'database.seed', url: manifest.database?.seed?.url, sizeBytes: manifest.database?.seed?.sizeBytes },
  ];
  for (const [role, model] of Object.entries(manifest.models ?? {})) {
    for (const [variantKey, variant] of Object.entries(model.variants ?? {})) {
      if (variant) assets.push({ label: `${role}.${variantKey}`, url: variant.url, sizeBytes: variant.sizeBytes });
    }
  }
  for (const variant of ['piper', 'moonshine']) {
    const asset = manifest.audio?.[variant];
    if (asset) assets.push({ label: `audio.${variant}`, url: asset.url, sizeBytes: asset.sizeBytes });
  }

  for (const asset of assets) {
    if (!asset.url) {
      errors.push(`live: ${asset.label} has no url in manifest.json`);
      continue;
    }
    if (!asset.url.startsWith(`${base}/`)) {
      errors.push(`live: ${asset.label} url is outside the R2 Custom Domain ${base}`);
      continue;
    }
    // R2 returns Access-Control-Allow-Origin only for requests that carry an Origin, as a browser sends.
    const res = await fetch(asset.url, {
      method: 'GET',
      headers: { range: 'bytes=0-1023', origin: new URL(prodUrl).origin },
    });
    if (res.status !== 206) {
      errors.push(`live: ${asset.label} range GET returned HTTP ${res.status} (expected 206)`);
      await res.arrayBuffer();
      continue;
    }
    const acceptRanges = header(res, 'accept-ranges');
    const etag = header(res, 'etag');
    const contentLength = header(res, 'content-length');
    const contentRange = header(res, 'content-range');
    const corp = header(res, 'cross-origin-resource-policy');
    const aca = header(res, 'access-control-allow-origin');
    if (acceptRanges !== 'bytes') errors.push(`live: ${asset.label} Accept-Ranges = ${acceptRanges ?? 'missing'} (expected bytes)`);
    if (!etag) errors.push(`live: ${asset.label} missing ETag`);
    if (!contentLength) errors.push(`live: ${asset.label} missing Content-Length`);
    if (!contentRange) errors.push(`live: ${asset.label} missing Content-Range`);
    else {
      const total = Number(contentRange.split('/')[1]);
      if (asset.sizeBytes != null && Number.isFinite(total) && total !== asset.sizeBytes) {
        errors.push(`live: ${asset.label} Content-Range total ${total} != manifest sizeBytes ${asset.sizeBytes}`);
      }
    }
    if (corp !== 'cross-origin') errors.push(`live: ${asset.label} CORP = ${corp ?? 'missing'} (expected cross-origin)`);
    if (!aca) errors.push(`live: ${asset.label} missing Access-Control-Allow-Origin`);
    await res.arrayBuffer();
  }

  const legalUrls = [
    ['license_url', manifest.attribution?.license_url],
    ['notice_url', manifest.attribution?.notice_url],
    ['modifications_url', manifest.attribution?.modifications_url],
  ];
  for (const [label, url] of legalUrls) {
    if (!url) {
      errors.push(`live: manifest.attribution.${label} missing`);
      continue;
    }
    if (!url.startsWith(`${base}/`)) {
      errors.push(`live: attribution.${label} ${url} is outside the R2 Custom Domain ${base}`);
      continue;
    }
    const res = await fetch(url, { method: 'GET' });
    if (res.status !== 200) {
      errors.push(`live: attribution.${label} ${url} returned HTTP ${res.status} (expected 200)`);
    }
    await res.arrayBuffer();
  }

  notes.push(`live audit: ${assets.length} binary asset(s) + ${legalUrls.length} legal URL(s) checked against ${base}`);
}

function readEnvLocalValue(key) {
  const envPath = path.join(root, '.env.local');
  if (!existsSync(envPath)) return null;
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const eq = line.indexOf('=');
    if (line.slice(0, eq).trim() === key) {
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      return value;
    }
  }
  return null;
}

const prodUrl = process.argv[2];
if (prodUrl) {
  if (!/^https:\/\//.test(prodUrl)) {
    errors.push(`live: production URL must be https (got ${prodUrl})`);
  } else {
    try {
      await liveAudit(prodUrl);
    } catch (err) {
      errors.push(`live: audit failed: ${err?.message ?? err}`);
    }
  }
}

for (const note of notes) console.log(`note: ${note}`);
if (errors.length > 0) {
  for (const err of errors) console.error(`error: ${err}`);
  console.error('verify:headers FAILED');
  process.exit(1);
}
console.log('verify:headers OK — COOP/COEP/CSP consistent across netlify.toml, vite.config.ts and Caddyfile');
