---
id: "step-b07a-infra-wasm"
title: "B07a · Browser WASM Runtime, OPFS Streaming & Chaos Verification"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b00-repo-compliance"
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b06-local-test-lab"
  references_domains:
    - "domain-infra-wasm-r2"
    - "domain-dsl-and-contracts"
    - "domain-schema-gen9-relate"
  produces_for:
    - "step-b05-eval-cli"
    - "step-b07b-r2-publish"
    - "step-b08-ui-eyes"
    - "step-b09-ui-brain"
elevator_pitch: >
  Builds PokéBreeder's client-side WASM runtime: COOP/COEP isolation on Netlify
  and Vite, three-stage capability preflight, hardware tiering (FULL,
  CONSERVATIVE, SAFE_GUARD), multi-tab Web Locks, Crash-Sentinel reload guards,
  WebGPU watchdogs, resumable Range 206 OPFS streaming with SHA-256 verification,
  hardened RelateDB and wllama workers, and the ?diag=1 harness. It closes the
  B06 chaos suite end-to-end against the real runtime, unblocking B05's wllama
  parity gate and the Eyes/Brain UI blocks without any R2 production publish.
---

# B07a · Browser WASM Runtime, OPFS Streaming & Chaos Verification

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Browser WASM infra, OPFS runtime & diagnostic harness spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§1–4) | Read §§1–4; confirm COOP/COEP headers, 3-stage preflight, tiers, OPFS commit, and watchdogs. |
| `I2` | Prompt contract & R2 manifest schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/prompts.json`, `contracts/schemas/manifest.schema.json`) | Verify `npm run contracts:check` exits `0`; lock `contract_version` and `dsl_gbnf_sha256`. |
| `I3` | Compressed RelateDB WASM seed & hydration contract | `Artifact` | `step-b01-etl-relate` (`artifacts/db/pokedex-seed-<hash>.json.gz`, `PokedexSeedPayload`) | Confirm `npm run etl:validate` (`F0.4`) passes and verify seed SHA-256. |
| `I4` | Core contracts (`GraphRunner`, `ProgressBus`, `EngineErrorCode`, `BreederEnginePort`) | `Artifact` | `step-b02-core-dsl-solver` (`packages/core/src/contracts/*`) | Verify `npm run typecheck` passes cleanly against `packages/core`. |
| `I5` | Docker Local Test Lab & chaos E2E suite | `Artifact` | `step-b06-local-test-lab` (`infra/local-test-lab/*`, `tests/e2e/infra-chaos.spec.ts`) | Confirm Docker Compose lab boots cleanly (`app.test`, `r2.test`, `embedder.test`). |
| `I6` | Monorepo scaffold, workspace manifests and root scripts | `Artifact` | `step-b00-repo-compliance` (`package.json`, `tsconfig.base.json`, `apps/web` stub) | Verify `npm ci` and `npm run typecheck` pass on the scaffold. |

---

**Transitive/optional inputs:** `domain-schema-gen9-relate` governs the seed payload consumed from `I3`.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Configuring `netlify.toml` and `apps/web/vite.config.ts` (`COOP`/`COEP` headers, self-hosted fonts/WASM assets, `vendor/`/`artifacts/`/`ml/` exclusions), implementing `apps/web/src/infra/*` (manifest client, 3-stage preflight, device tiering, resumable OPFS streamer, `navigator.locks` storage guard, Crash-Sentinel, WebGPU watchdog, hardened `@relate/relate-wasm` and `wllama v4.0` workers, `ProgressBus`), and building `apps/web/src/diag/DiagHarness.tsx` (`?diag=1` and `?q3_preview=1` staging manifest loader).
- **Out of Scope (Non-Goals):** Pokémon domain logic, Cypher compilation, or solver ranking (`B02`); Pokédex React screens, Graph Viewer, or chat UI (`B08`–`B09`); optional Phase 3 audio adapters (`B10`–`B11`); R2 production promotion and live header audit (`B07b`).
- **Hard Invariants:**
  - **Strict Cross-Origin Isolation (`domain-infra-wasm-r2` §1):** Serve `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` identically across `netlify.toml`, `apps/web/vite.config.ts`, and `LOCAL-TEST-LAB`, with zero external CDN fonts or unisolated asset URLs.
  - **Domain-Agnostic Platform & Dedicated Workers:** `apps/web/src/infra/` contains zero Pokémon rules or dual-model routing; RelateDB WASM (*Eyes*) and `wllama v4.0` (*Brain*, lazy-loaded strictly on user click) run in separate ES module Web Workers with `< 250 ms` `ProgressBus` heartbeats.
  - **Single-Writer Storage Discipline:** Only the writable OPFS lock holder touches sync access handles; every other tab degrades to `in-memory` (*EPHEMERAL RAM STORE*) with the explicit multi-tab banner.

### 2.2 Architecture, Data Flow & Integration Notes

`B07a` delivers the self-healing browser runtime verified locally in Docker (`B06`) before any cloud promotion (`I1..I6 -> D1..D5`):

1. **Header & Same-Origin WASM Bundling (`D1` — `netlify.toml`, `apps/web/vite.config.ts`):**
   - Enforces `COOP: same-origin` and `COEP: require-corp` on `/*`, `[build] ignore` for `docs/`/`ml/`-only commits (`netlify.toml`), same-origin `@relate/relate-wasm` / `@wllama/wllama` `.wasm` bundling, and `vendor/**`, `artifacts/**`, `ml/**` exclusions.
2. **Three-Stage Preflight & Hardware Guards (`D2`):**
   - **Stage 1 (`probeBootCapabilities`, `< 50 ms`, 0 network):** Detects OS/browser/WebView/iframe, `crossOriginIsolated`, `SharedArrayBuffer`, `WebAssembly.validate` SIMD, `deviceMemory`, clamped `hardwareConcurrency`, `brain_boot_state`, and `localStorage['pokebreeder_gpu_blacklisted']` (`domain-infra-wasm-r2` §3.1).
   - **Stage 2 (`preflightEyes`, `< 100 ms`):** Acquires `navigator.locks` `'pokebreeder-storage'` (3×300 ms retry) and probes 1 KB OPFS read/write; degrades cleanly to `in-memory` on lock contention or Incognito restrictions.
   - **Stage 3 (`preflightBrain`, `< 2 s`):** Checks OPFS `.ready` / `.part` state, runs stale-hash GC, verifies `(quota - usage) >= missingBytes * 1.3`, runs a 5 s `HEAD` reachability probe on R2 (`R2_UNREACHABLE`), probes hardware WebGPU (rejecting `isFallbackAdapter` / SwiftShader), and resolves `FULL`, `CONSERVATIVE`, or `SAFE_GUARD` (`n_ctx = 768` iOS floor).
3. **Atomic OPFS Streaming & Hardened Workers (`D3`, `D4`):**
   - `opfsStreamer.ts` + `r2Client.ts` handle the 5 s `HEAD` probe and stream `pokedex-seed-<12-hex>.json.gz` into `.part` via `Range: bytes=<offset>-` + `If-Range: <ETag>`, promoting to `.ready` after verifying `sizeBytes` and SHA-256 (`hash-wasm`); `wllama.worker.ts` wraps `wllama v4.0`'s native OPFS `CacheManager` (`useCache: true`, `parallelDownloads: 1` on low-RAM).
   - `relate.worker.ts` wraps `@relate/relate-wasm` (`opfs://` with `seed_hash` auto-invalidation on manifest mismatch, or `in-memory`) with `isWasmTrap` worker recovery; `wllama.worker.ts` wraps `@wllama/wllama` (`enable_thinking=False`, `disablePromptCache: true`, GBNF hook, `AbortController`, Crash-Sentinel `'loading' -> 'ready'`, 12–15 s WebGPU watchdog, and `clearAllCache()`).
4. **Diagnostic Harness (`D5`):**
   - `DiagHarness.tsx` (`?diag=1`) exposes live capability metrics, R2 5 s `HEAD` status, and *Test Eyes* / *Test Brain* / *Abort* / *Clear OPFS Cache* controls for the `B06` Playwright chaos suite and `B12` physical device QA; `?diag=1&q3_preview=1` additionally loads the staging manifest for pre-promotion verification.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `netlify.toml`, `apps/web/vite.config.ts` | Root & `apps/web` | `tracked` | Production/preview `COOP`/`COEP` headers, SPA fallback, same-origin WASM bundling, `vendor/`/`artifacts/`/`ml/` exclusions. | `QG1`, `QG2` |
| `D2` | `apps/web/src/infra/{manifest.ts,preflight.ts,tiering.ts,crashSentinel.ts,storageGuard.ts,webgpuGuard.ts,progressBus.ts}` | `apps/web` | `tracked` | Manifest contract validator, 3-stage preflight, device tiering, multi-tab Web Locks, Crash-Sentinel, WebGPU watchdog. | `QG1`, `QG2` |
| `D3` | `apps/web/src/infra/{r2Client.ts,opfsStreamer.ts}` | `apps/web` | `tracked` | 5 s `HEAD` probe + resumable `Range: 206` + `If-Range: ETag` seed downloader (`.part -> .ready` size & SHA-256 check); `wllama` uses native `CacheManager`. | `QG2` |
| `D4` | `apps/web/src/infra/workers/{relate.worker.ts,wllama.worker.ts}` | `apps/web` | `tracked` | Dedicated ES module Web Workers for `@relate/relate-wasm` (`isWasmTrap` recovery) and `wllama v4.0` (`GBNF`, `Abort`). | `QG1`, `QG2` |
| `D5` | `apps/web/src/diag/DiagHarness.tsx` | `apps/web` | `tracked` | `?diag=1` live diagnostic route, `?q3_preview=1` staging manifest loader, and worker smoke controls. | `QG2` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Build & preview isolation check | `npm run build -w apps/web && npm run typecheck` | Exit `0`; bundle builds without `vendor/pokeapi-api-data` and serves `COOP`/`COEP` headers. |
| `D2`, `D3` | Unit tests for preflight, tiering, Sentinel & OPFS checks | `npm run test -w apps/web -- src/infra` | Verifies tier matrix (`FULL`/`CONSERVATIVE`/`SAFE_GUARD` incl. `deviceMemory === undefined`), Crash-Sentinel loop block, and SHA-256/magic rejection. |
| `D4`, `D5` | Worker smoke & `?diag=1` route verification | `npm run lab:test` (Playwright against `https://app.test/?diag=1`) | `crossOriginIsolated === true`, `SharedArrayBuffer` active, RelateDB OPFS worker executes `RETURN 1` + `seed_hash` mismatch re-hydration, `wllama` smoke passes. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Pure Platform Boundary & Unit Gate:**
  - **Covers:** `D1`, `D2`, `D4`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web -- src/infra` + static import audit on `apps/web/src/infra/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero Pokémon domain imports, zero `packages/relate-node` imports, and zero external CDN URLs in `apps/web`.
- **`QG2` · Full `LOCAL-TEST-LAB` Docker Chaos E2E Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`, `D5`
  - **Command / Procedure:** `npm run lab:test && npm run lab:down` (executing `tests/e2e/infra-chaos.spec.ts` from `B06` against `DiagHarness.tsx` `?diag=1`)
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass across `crossOriginIsolated`, Toxiproxy mid-stream `Range: 206` resume, atomic `.part -> .ready` verification, 5 s `HEAD` `R2_UNREACHABLE` fallback, multi-tab lock degradation, Crash-Sentinel reload block, WebGPU fallback, and `embedder.test` isolation; the resumable-GGUF mechanism decision (`wllama CacheManager` spike or `opfsStreamer` fallback) is recorded.
- **`QG3` · Global Repo & License Compliance Gate:**
  - **Covers:** `D1`, `D2`, `D4`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero credentials or heavy binaries committed to Git.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D5` created at their exact paths and workspace owners respecting `Git Policy`.
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0`.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (strict `COOP`/`COEP` isolation, domain-agnostic `apps/web/src/infra/`, dual dedicated Web Workers, single-writer OPFS discipline).
- [ ] `B06`'s chaos suite executes end-to-end against the real `DiagHarness.tsx` (`?diag=1`).
- [ ] Netlify production deploy is live with `VITE_R2_PUBLIC_URL` configured (`npx netlify status` + deploy URL), so `B07b QG2` can run `verify:headers`.
- [ ] Handover ready to unblock `step-b05-eval-cli` (`QG3` wllama parity), `step-b07b-r2-publish`, `step-b08-ui-eyes`, and `step-b09-ui-brain`.
