#!/usr/bin/env sh
set -eu

CA_SRC="/caddy-pki/authorities/local/root.crt"
TOXIPROXY_API="${TOXIPROXY_API:-http://toxiproxy:8474}"
R2_BUCKET="${R2_BUCKET:-poke-breeder-test}"

echo "[run-e2e] Waiting for Caddy internal CA at ${CA_SRC}..."
i=0
while [ ! -s "${CA_SRC}" ]; do
  i=$((i + 1))
  if [ "$i" -ge 30 ]; then
    echo "[run-e2e] ERROR: Caddy CA certificate not found after 30s." >&2
    exit 1
  fi
  sleep 1
done

# OS-level trust (curl, Node fallbacks). Chromium itself ignores this on Linux.
cp "${CA_SRC}" /usr/local/share/ca-certificates/caddy-local.crt
update-ca-certificates >/dev/null 2>&1

# Chromium (Playwright's browser) honors neither NODE_EXTRA_CA_CERTS nor
# /etc/ssl/certs: its locally-managed trust store on Linux is the NSS DB at
# $HOME/.pki/nssdb. certutil comes from libnss3-tools, installed by
# infra/local-test-lab/Dockerfile.playwright (the stock Playwright image lacks
# it). Without this import every HTTPS page load fails with
# net::ERR_CERT_AUTHORITY_INVALID, so a missing or failed import must abort.
if ! command -v certutil >/dev/null 2>&1; then
  echo "[run-e2e] ERROR: certutil not found - build the playwright service from infra/local-test-lab/Dockerfile.playwright (installs libnss3-tools)." >&2
  exit 1
fi
NSS_DB_DIR="${HOME:-/root}/.pki/nssdb"
mkdir -p "${NSS_DB_DIR}"
if [ ! -f "${NSS_DB_DIR}/cert9.db" ]; then
  certutil -d "sql:${NSS_DB_DIR}" -N --empty-password
fi
if ! certutil -d "sql:${NSS_DB_DIR}" -A -t "C,," -n "caddy-local" -i "${CA_SRC}"; then
  echo "[run-e2e] ERROR: certutil failed to import ${CA_SRC} into sql:${NSS_DB_DIR}." >&2
  exit 1
fi
echo "[run-e2e] Caddy root CA imported into Chromium NSS trust DB (sql:${NSS_DB_DIR})."

echo "[run-e2e] Ensuring Toxiproxy 'r2' proxy (0.0.0.0:19000 -> rustfs:9000)..."
curl -fsS -X POST "${TOXIPROXY_API}/proxies" \
  -H "Content-Type: application/json" \
  -d '{"name":"r2","listen":"0.0.0.0:19000","upstream":"rustfs:9000","enabled":true}' >/dev/null 2>&1 || true

# Verify Toxiproxy proxy is active
curl -fsS "${TOXIPROXY_API}/proxies/r2" >/dev/null

echo "[run-e2e] Probing Caddy TLS origins (app.test, r2.test, embedder.test)..."
node --input-type=module - <<'EOF'
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const toxiproxyApi = process.env.TOXIPROXY_API || 'http://toxiproxy:8474';
const bucket = process.env.R2_BUCKET || 'poke-breeder-test';

// 1. app.test COOP/COEP
const appRes = await fetch('https://app.test/');
assert.equal(appRes.status, 200, `Expected 200 from app.test, got ${appRes.status}`);
assert.equal(appRes.headers.get('cross-origin-opener-policy'), 'same-origin');
assert.equal(appRes.headers.get('cross-origin-embedder-policy'), 'require-corp');

// 2. embedder.test
const embRes = await fetch('https://embedder.test/');
assert.equal(embRes.status, 200, `Expected 200 from embedder.test, got ${embRes.status}`);

// 3. r2.test manifest + HEAD + Range 206 + CORP
const manRes = await fetch(`https://r2.test/${bucket}/manifest.json`);
assert.equal(manRes.status, 200, `Expected 200 from manifest.json, got ${manRes.status}`);
assert.equal(manRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
const manifest = await manRes.json();
const ggufUrl = manifest.models.brain_plus.variants.q4_k_m.url;
const expectedSha = manifest.models.brain_plus.variants.q4_k_m.sha256;
const expectedBytes = manifest.models.brain_plus.variants.q4_k_m.sizeBytes;

const headRes = await fetch(ggufUrl, { method: 'HEAD' });
assert.equal(headRes.status, 200);
assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
assert.equal(headRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
const etag = headRes.headers.get('etag');
assert.ok(etag, 'ETag header must be present');

const rangeProbe = await fetch(ggufUrl, { headers: { Range: 'bytes=0-1023' } });
assert.equal(rangeProbe.status, 206);
assert.ok(rangeProbe.headers.get('content-range')?.startsWith('bytes 0-1023/'));

// 4. Toxiproxy limit_data toxic + Range 206 If-Range resume probe
const toxicRes = await fetch(`${toxiproxyApi}/proxies/r2/toxics`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    name: 'mid_drop_test',
    type: 'limit_data',
    stream: 'downstream',
    toxicity: 1.0,
    attributes: { bytes: 3000000 },
  }),
});
assert.ok(toxicRes.ok, `Failed adding limit_data toxic: ${toxicRes.status}`);

const chunks = [];
try {
  const dropRes = await fetch(ggufUrl);
  for await (const c of dropRes.body) {
    chunks.push(Buffer.from(c));
  }
} catch {
  // Expected mid-stream connection drop
}
const firstChunk = Buffer.concat(chunks);
assert.ok(firstChunk.length > 0 && firstChunk.length < expectedBytes, `Expected partial download < ${expectedBytes}, got ${firstChunk.length}`);

// Remove toxic and resume via Range: 206 + If-Range: ETag
const delRes = await fetch(`${toxiproxyApi}/proxies/r2/toxics/mid_drop_test`, { method: 'DELETE' });
assert.ok(delRes.ok, 'Failed deleting limit_data toxic');

const resumeRes = await fetch(ggufUrl, {
  headers: {
    Range: `bytes=${firstChunk.length}-`,
    'If-Range': etag,
  },
});
assert.equal(resumeRes.status, 206, `Expected 206 on Range resume, got ${resumeRes.status}`);
const restBuf = Buffer.from(await resumeRes.arrayBuffer());
const fullBuf = Buffer.concat([firstChunk, restBuf]);
assert.equal(fullBuf.length, expectedBytes, 'Resumed buffer length must match manifest sizeBytes');
assert.equal(createHash('sha256').update(fullBuf).digest('hex'), expectedSha, 'Resumed SHA-256 must match manifest');

// 5. Rate-limit 429 (first 2 requests) -> 200 recovery probe
await fetch('https://r2.test/rate-limited/reset');
const rl1 = await fetch('https://r2.test/rate-limited/probe.gguf');
assert.equal(rl1.status, 429);
assert.equal(rl1.headers.get('retry-after'), '1');
const rl2 = await fetch('https://r2.test/rate-limited/probe.gguf');
assert.equal(rl2.status, 429);
const rl3 = await fetch('https://r2.test/rate-limited/probe.gguf');
assert.equal(rl3.status, 200);

console.log('[run-e2e] Origin, COOP/COEP, CORP, Toxiproxy limit_data, Range 206 resume & 429 probes PASSED.');
EOF

# Hard gate: a REAL Chromium page load over https://app.test must succeed with
# ignoreHTTPSErrors=false (mirrors playwright.config.ts). A Node fetch passing
# is not sufficient evidence — Chromium uses the NSS trust DB, not Node's CA
# bundle. If this fails, the full suite would only fail on TLS, so abort loudly.
echo "[run-e2e] Asserting browser TLS trust: Chromium page load of https://app.test/ (ignoreHTTPSErrors=false)..."
node --input-type=module - <<'EOF'
import { chromium } from '@playwright/test';

const browser = await chromium.launch();
let trustOk = false;
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: false });
  const page = await context.newPage();
  const response = await page.goto('https://app.test/', { timeout: 30000 });
  if (response && response.status() === 200) {
    trustOk = true;
    console.log(`[run-e2e] Browser TLS trust OK: Chromium loaded https://app.test/ -> HTTP ${response.status()}.`);
  } else {
    console.error(`[run-e2e] ERROR: Chromium page load of https://app.test/ returned ${response ? `HTTP ${response.status()}` : 'no response'}.`);
  }
} catch (err) {
  console.error(`[run-e2e] ERROR: Chromium cannot load https://app.test/: ${String(err).split('\n')[0]}`);
  console.error('[run-e2e] The Caddy internal root CA is not trusted by the browser (NSS DB import failed, or the playwright image was not built from Dockerfile.playwright).');
} finally {
  await browser.close();
}
if (!trustOk) process.exit(1);
EOF

if [ -f /workspace/apps/web/src/infra/workers/wllama.worker.ts ] && [ -f /workspace/apps/web/src/diag/DiagHarness.tsx ] && [ -f /workspace/apps/web/dist/index.html ]; then
  echo "[run-e2e] DiagHarness + Brain worker detected — running full Playwright chaos suite..."
  export LAB_APP_URL="${LAB_APP_URL:-https://app.test}"
  exec node /workspace/node_modules/@playwright/test/cli.js test tests/e2e/infra-chaos.spec.ts
elif [ -f /workspace/apps/web/src/diag/DiagHarness.tsx ] && [ -f /workspace/apps/web/dist/index.html ]; then
  # The lab serves the app through Caddy: never let Playwright start a local Vite webServer.
  export LAB_APP_URL="${LAB_APP_URL:-https://app.test}"
  echo "[run-e2e] DiagHarness detected (B07a1 Eyes) — running Eyes Playwright chaos suite..."
  exec node /workspace/node_modules/@playwright/test/cli.js test tests/e2e/infra-chaos.eyes.spec.ts ${E2E_GREP:+--grep "$E2E_GREP"}
else
  echo "[run-e2e] B06 self-test mode (DiagHarness.tsx / apps/web/dist not yet built) — verifying Playwright spec registration..."
  node /workspace/node_modules/@playwright/test/cli.js test --list tests/e2e/infra-chaos.spec.ts
fi
