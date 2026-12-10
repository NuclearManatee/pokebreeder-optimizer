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

SUITE=""
if [ -f /workspace/apps/web/src/infra/workers/wllama.worker.ts ] && [ -f /workspace/apps/web/src/diag/DiagHarness.tsx ] && [ -f /workspace/apps/web/dist/index.html ]; then
  SUITE="tests/e2e/infra-chaos.spec.ts"
  echo "[run-e2e] DiagHarness + Brain worker detected — running full Playwright chaos suite..."
elif [ -f /workspace/apps/web/src/diag/DiagHarness.tsx ] && [ -f /workspace/apps/web/dist/index.html ]; then
  SUITE="tests/e2e/infra-chaos.eyes.spec.ts"
  echo "[run-e2e] DiagHarness detected (B07a1 Eyes) — running Eyes Playwright chaos suite..."
else
  # Fail closed (R2-B07a1-1): dist/ is gitignored, so a clean checkout has no
  # apps/web/dist/index.html. Never let `playwright test --list` stand in for
  # the suite — registration-only self-test runs solely behind an explicit
  # LAB_SELFTEST=1 opt-in and executes zero tests.
  if [ "${LAB_SELFTEST:-0}" != "1" ]; then
    echo "[run-e2e] ERROR: apps/web/dist/index.html is missing — the lab serves the built app via Caddy and cannot execute the chaos suite without it." >&2
    echo "[run-e2e] Fail closed: build the web app first (npm run build -w apps/web; dist/ is gitignored), then rerun lab:test." >&2
    echo "[run-e2e] Spec-registration self-test (--list) is opt-in only: LAB_SELFTEST=1 npm run lab:test. It executes ZERO tests and does NOT count as an Eyes/QG2-E or QG3 pass." >&2
    exit 1
  fi
  echo "[run-e2e] B06 SELF-TEST mode (explicit LAB_SELFTEST=1; DiagHarness.tsx / apps/web/dist not built) — verifying spec registration only..."
  echo "[run-e2e] WARNING: ZERO tests are executed in this mode; this run must NOT be reported as an Eyes/QG2-E or QG3 pass."
  node /workspace/node_modules/@playwright/test/cli.js test --list tests/e2e/infra-chaos.spec.ts
  node /workspace/node_modules/@playwright/test/cli.js test --list tests/e2e/eyes-wasm-e2e.spec.ts
  echo "[run-e2e] SELF-TEST complete: spec registration OK, 0 tests executed."
  exit 0
fi

# ---------------------------------------------------------------------------
# B08b QG3/D3 lane: the real-seed Eyes WASM E2E must actually execute.
# (R2-B08b-1) It is wired into the same lab run and fails closed:
#   - missing build  -> the missing-dist error above already aborts the run;
#   - missing seed   -> abort: donor parity (gold_022) can never hold against
#     the dummy seed, so the QG3 gate cannot be claimed without the real
#     artifacts/db/pokedex-seed-<hash>.json.gz (B01 deliverable).
# Only an explicit SEED_MODE=dummy lab opts out, loudly.
# ---------------------------------------------------------------------------
WASM_SPEC="tests/e2e/eyes-wasm-e2e.spec.ts"
REAL_SEED=""
for candidate in /workspace/artifacts/db/pokedex-seed-*.json.gz; do
  [ -f "${candidate}" ] && REAL_SEED="${candidate}"
done
if [ -n "${REAL_SEED}" ]; then
  if [ -n "${SUITE}" ]; then
    SUITE="${SUITE} ${WASM_SPEC}"
    echo "[run-e2e] Real seed detected ($(basename "${REAL_SEED}")) — adding B08b QG3 wasm E2E lane..."
  fi
elif [ "${SEED_MODE:-}" = "dummy" ]; then
  echo "[run-e2e] WARNING: SEED_MODE=dummy — the B08b QG3 eyes-wasm E2E is NOT executed." >&2
  echo "[run-e2e] WARNING: a dummy-seed run must NEVER be reported as a QG3/D3 pass (donor parity is unprovable)." >&2
else
  echo "[run-e2e] ERROR: no real seed asset found (artifacts/db/pokedex-seed-<hash>.json.gz) and SEED_MODE is not 'dummy'." >&2
  echo "[run-e2e] Fail closed: the QG3/D3 gate (donor parity + OPFS reload reuse) cannot run without the real seed." >&2
  echo "[run-e2e] Produce the seed artifact (B01: npm run etl:build) or run an explicit dummy-seed lab (SEED_MODE=dummy) for chaos-only testing." >&2
  exit 1
fi

# The lab serves the app through Caddy: never let Playwright start a local Vite webServer.
export LAB_APP_URL="${LAB_APP_URL:-https://app.test}"

PW_CLI="/workspace/node_modules/@playwright/test/cli.js"
PW_LOG="/tmp/e2e-output.log"

# Capture the run so the executed-test count can be asserted afterwards; a bare
# pipe would lose Playwright's exit status under POSIX sh (no pipefail).
# SUITE is deliberately UNQUOTED: it is a space-separated spec list (chaos lane
# + B08b QG3 wasm lane) that must expand into separate argv entries — quoting
# it would turn both specs into one filter containing a space, which matches
# no test file and aborts the whole run (batch5-diff #1).
set +e
node "${PW_CLI}" test ${SUITE} ${E2E_GREP:+--grep "$E2E_GREP"} >"${PW_LOG}" 2>&1
PW_EXIT=$?
set -e
cat "${PW_LOG}"

if [ "${PW_EXIT}" -ne 0 ]; then
  echo "[run-e2e] ERROR: Playwright suite exited ${PW_EXIT}." >&2
  exit "${PW_EXIT}"
fi

# Fail closed (R2-B07a1-1): an exit 0 with zero executed tests must never
# satisfy QG2-E. Assert the reported passed-test count is strictly positive.
PASSED=$(sed -n 's/.*[^0-9]\([0-9][0-9]*\) passed.*/\1/p' "${PW_LOG}" | tail -n 1)
if [ -z "${PASSED}" ] || [ "${PASSED}" -eq 0 ]; then
  echo "[run-e2e] ERROR: Playwright reported 0 passed tests — refusing to treat this run as an Eyes pass (QG2-E requires executed tests)." >&2
  exit 1
fi
echo "[run-e2e] ${PASSED} test(s) executed and passed."
