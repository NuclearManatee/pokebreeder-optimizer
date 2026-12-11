---
id: "step-b06-local-test-lab"
title: "B06 · Dockerized Local Test Lab & Chaos E2E Harness"
kind: "step"
viewer_visibility: "primary"
done: true
okf:
  version: "1.0"
  depends_on:
    - "step-b00-repo-compliance"
  references_domains:
    - "domain-infra-wasm-r2"
  produces_for:
    - "step-b07a1-infra-eyes"
elevator_pitch: >
  Builds PokéBreeder's Dockerized Local Test Lab (infra/local-test-lab/) and Playwright chaos E2E
  suite to validate browser WASM infrastructure deterministically before cloud deployment. By
  orchestrating RustFS S3 object storage, Toxiproxy fault injection, local netlify serve, and Caddy
  internal TLS across distinct app.test, r2.test, and embedder.test origins, B06 reproduces
  COOP/COEP cross-origin isolation, HTTP Range 206 resumable OPFS downloads, multi-tab locks,
  Crash-Sentinel reload guards, and WebGPU-to-WASM fallbacks locally with zero Python or cloud
  dependencies.
---

# B06 · Dockerized Local Test Lab & Chaos E2E Harness

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Browser WASM infra, R2 headers & `LOCAL-TEST-LAB` spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§1–4) | Read §§1–4; confirm 3 Caddy TLS origins, RustFS Range/CORP headers, and chaos scenarios. |
| `I2` | Monorepo scaffold & root `lab:test` / `lab:down` scripts | `Artifact` | `step-b00-repo-compliance` (`package.json`, `apps/web`, `scripts/`, `infra/local-test-lab/`, `tests/e2e/`) | Verify `npm ci` and `npm run typecheck` pass cleanly on scaffold. |
| `I3` | Local Docker & Docker Compose runtime | `Env/Tool` | Host Docker Engine (`docker compose version`) | Verify Docker daemon is running with Compose v2 available and zero port collisions. |

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Implementing `infra/local-test-lab/docker-compose.test.yml`, `infra/local-test-lab/Caddyfile`, `infra/local-test-lab/run-e2e.sh`, `scripts/docker-seed-r2.mjs`, and `tests/e2e/infra-chaos.spec.ts` wired to `npm run lab:test` and `npm run lab:down`.
- **Out of Scope (Non-Goals):** Implementing production browser runtime modules (`apps/web/src/infra/*`), `?diag=1` UI (`DiagHarness.tsx`), `netlify.toml` (`B07a1`/`B07a2`), or live Cloudflare R2 publishing (`B07b`); running physical cross-device QA against production URLs (`B12`).
- **Hard Invariants:**
  - **Zero Python & Zero Cloud Dependency (`domain-infra-wasm-r2` §3.4):** Entire stack runs in Docker + Node/TypeScript using RustFS, Toxiproxy, `netlify serve`, Caddy (`tls internal`), and Playwright—zero cloud R2 credits or external internet access required during test execution.
  - **Exact Production Origin & Header Parity:** Replicate cross-origin split across three local HTTPS domains (`app.test` -> `netlify serve` with `COOP: same-origin` & `COEP: require-corp`; `r2.test` -> Toxiproxy -> RustFS with `CORP: cross-origin`, `Accept-Ranges: bytes`, `ETag`, and CORS; `embedder.test` -> cross-origin framing probe).
  - **Fast Dummy Assets in `B06` vs. Real Assets in `B12`:** Seed RustFS with deterministic ~100 MB dummy GGUF (and small dummy seed) artifacts (and valid `manifest.json`) for fast CI chaos runs while supporting real `B01`/`B04b` artifacts when mounted.
  - **Deterministic Cleanup (`npm run lab:down`):** Every test run tears down containers, ephemeral volumes, and Toxiproxy toxics cleanly (`docker compose -f infra/local-test-lab/docker-compose.test.yml down -v --remove-orphans`).
  - **No Floating Image Tags:** `docker-compose.test.yml` pins explicit version tags or digests (never `:latest`) for RustFS, Toxiproxy, Caddy, and Playwright; versions are re-checked and pinned at execution time.

### 2.2 Architecture, Data Flow & Integration Notes

`B06` mirrors production Netlify + Cloudflare R2 network topology inside an isolated Docker network (`I1..I3 -> D1..D5`):

1. **Container Topology (`D1` — `infra/local-test-lab/docker-compose.test.yml`):**
   - Wires six services on `wasm-lab` (including one-shot `r2-seed`): **RustFS** (`:9000` S3 / `:9001` console; healthcheck `curl -fsS http://localhost:9000/health || exit 1`, `3s`/`3s`/10 retries), **`r2-seed`**, **Toxiproxy** (`:19000` proxy -> `rustfs:9000`, `:8474` REST API; healthcheck `["CMD", "/toxiproxy-cli", "-h", "http://localhost:8474", "list"]` — the scratch image ships no shell/curl, so the image's own CLI performs the live `GET /proxies` API probe, `3s`/`3s`/10 retries), **`netlify serve`** (`:8888`; healthcheck `node -e "fetch('http://127.0.0.1:8888').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`, `3s`/`3s`/15 retries), **Caddy** (`:443` `tls internal` aliases `app.test`, `r2.test`, `embedder.test`), and **Playwright** per `domain-infra-wasm-r2` §3.4.
2. **Multi-Origin TLS & Header Routing (`D2` — `infra/local-test-lab/Caddyfile`):**
   - Configures `tls internal` virtual hosts for `https://app.test`, `https://r2.test`, and `https://embedder.test`, injecting `Cross-Origin-Resource-Policy: cross-origin` and CORS headers on `r2.test` so `COEP: require-corp` isolation behaves identically to Cloudflare R2 Custom Domain.
3. **Deterministic Bucket Seeding (`D3` — `scripts/docker-seed-r2.mjs`):**
   - Creates the local RustFS bucket, uploads either generated ~100 MB dummy GGUF (and small dummy seed) binaries (with valid `0x47475546` GGUF magic header and exact SHA-256 digests) or real `artifacts/` files, and writes a schema-valid `manifest.json` pointing to `https://r2.test/...`.
4. **Orchestrated Chaos Runner & E2E Spec (`D4`, `D5`):**
   - `npm run lab:test` launches `docker compose up --build --abort-on-container-exit --exit-code-from playwright`, while `infra/local-test-lab/run-e2e.sh` acts as the Playwright container entrypoint (trusting Caddy CA, configuring Toxiproxy, executing `tests/e2e/infra-chaos.spec.ts` against `https://app.test/?diag=1`).
   - `tests/e2e/infra-chaos.spec.ts` automates verification of `crossOriginIsolated === true`, `SharedArrayBuffer` availability, mid-download Toxiproxy connection drops resuming via HTTP `Range: 206` + `If-Range: ETag`, atomic `.part` -> `.ready` OPFS promotion, 5 s `HEAD` timeout fallback, multi-tab `navigator.locks` (`'pokebreeder-storage'`) degradation, Crash-Sentinel reload loop blocking, WebGPU watchdog recovery, and `embedder.test` COOP/COEP isolation (plus optional P1 WebKit/Firefox smoke checks for `COOP`/`COEP`, `deviceMemory === undefined` tiering, and *MEMORY* boot, keeping Chromium as primary Toxiproxy runner per `domain-infra-wasm-r2` §3.4).

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `infra/local-test-lab/docker-compose.test.yml`, `infra/local-test-lab/fixtures/index.html` | Root (`infra/local-test-lab/`) | `tracked` | Docker Compose definition for RustFS, `r2-seed` (one-shot), Toxiproxy, `netlify serve`, Caddy, and Playwright; static self-test stub served when `apps/web/dist` is absent. | `QG1`, `QG2` |
| `D2` | `infra/local-test-lab/Caddyfile` | Root (`infra/local-test-lab/`) | `tracked` | `tls internal` multi-origin config (`app.test`, `r2.test`, `embedder.test`) with `CORP` / CORS parity. | `QG1`, `QG2` |
| `D3` | `scripts/docker-seed-r2.mjs` | Root (`scripts/`) | `tracked` | Seeds local RustFS bucket with deterministic dummy (~100 MB GGUF) or real artifacts + `manifest.json`. | `QG1`, `QG2` |
| `D4` | `infra/local-test-lab/run-e2e.sh` | Root (`infra/local-test-lab/`) | `tracked` | Playwright container entrypoint (trusts Caddy internal CA, configures Toxiproxy toxics, executes `tests/e2e/infra-chaos.spec.ts`), launched via root `npm run lab:test` (`docker compose up --build --abort-on-container-exit --exit-code-from playwright`) and cleaned up via `npm run lab:down`. | `QG2`, `QG3` |
| `D5` | `tests/e2e/infra-chaos.spec.ts` | Root (`tests/e2e/`) | `tracked` | Automated Playwright chaos & resilience suite targeting `https://app.test/?diag=1`. | `QG2` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2` | Compose & Caddy syntax/boot check | `docker compose -f infra/local-test-lab/docker-compose.test.yml config` + stack boot | Exit `0`; all services pass healthchecks; `app.test`, `r2.test`, and `embedder.test` resolve via Caddy TLS. |
| `D3` | RustFS Range & CORP verification | `node scripts/docker-seed-r2.mjs` + `curl -I -H "Range: bytes=0-1023" https://r2.test/...` | Returns HTTP `206 Partial Content`, `Accept-Ranges: bytes`, `ETag`, `Content-Range`, and `CORP: cross-origin`. |
| `D4` | Lab boot, entrypoint & cleanup | `npm run lab:test && npm run lab:down` | `run-e2e.sh` entrypoint executes (CA trust + Toxiproxy API reachability) and zero orphaned containers or volumes remain after exit. |
| `D5` | Chaos spec compile & registration | `npx tsc --noEmit && npx playwright test --list tests/e2e/infra-chaos.spec.ts` | Spec compiles cleanly and registers all required chaos test cases; full end-to-end execution against `DiagHarness.tsx` (`?diag=1`) is gated in `step-b07a QG2`. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Local S3 Origin, TLS & Header Parity Gate:**
  - **Covers:** `D1`, `D2`, `D3`
  - **Command / Procedure:** Boot compose stack, run `node scripts/docker-seed-r2.mjs`, and probe `https://app.test`, `https://r2.test`, and `https://embedder.test`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `app.test` serves `COOP: same-origin` + `COEP: require-corp`; `r2.test` supports HTTP `200`/`206` with `Accept-Ranges: bytes`, `ETag`, and `CORP: cross-origin`.
- **`QG2` · Lab Self-Test, Toxiproxy Fault-Injection & Chaos Spec Syntax Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`, `D5`
  - **Command / Procedure:** Boot the Compose stack (`npm run lab:test` in lab self-test mode / smoke probe from the Playwright container), inject a Toxiproxy bandwidth/connection-reset toxic on `r2.test`, verify `Range: 206` + `If-Range: ETag` recovery via HTTP probe against seeded dummy assets, verify `embedder.test` cross-origin isolation headers, and confirm `npx tsc --noEmit && npx playwright test --list tests/e2e/infra-chaos.spec.ts` exits `0`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; Toxiproxy REST API (`:8474`) injects/removes toxics cleanly, dummy `Range: 206` resume succeeds, and `infra-chaos.spec.ts` is syntax/type-verified and ready to execute end-to-end against `DiagHarness.tsx` (`?diag=1`) in **`step-b07a QG2`**.
- **`QG3` · Zero-Leftover Teardown & Repo Hygiene Gate:**
  - **Covers:** `D1`, `D4`
  - **Command / Procedure:** `npm run lab:down && docker compose -f infra/local-test-lab/docker-compose.test.yml ps -q && npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Empty container list (`0` running/stopped lab containers), zero dummy binaries left in Git working tree, and `npm run check:all` exits `0`.

---

## 5. Definition of Done (Max 250 words)

- [x] All deliverables `D1..D5` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git, zero generated dummy binaries committed).
- [x] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0`.
- [x] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [x] Zero violations of Section 2.1 *Hard Invariants* (zero Python or cloud R2 dependency during local chaos runs, exact `COOP`/`COEP`/`CORP`/`Range: 206` parity across `app.test`/`r2.test`/`embedder.test`, deterministic cleanup via `npm run lab:down`).
- [x] Handover ready to unblock `step-b07a1-infra-eyes` and `step-b07a2-infra-brain` chaos verification.