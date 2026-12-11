---
id: "step-b07a1-infra-eyes"
title: "B07a1 · Browser MEMORY Runtime, OPFS Seed Streaming & ?diag=1 Harness"
kind: "step"
viewer_visibility: "primary"
done: true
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
    - "step-b07a2-infra-brain"
    - "step-b07b-r2-publish"
    - "step-b08b-ui-eyes-wasm"
elevator_pitch: >
  Builds the browser platform half of PokéBreeder's WASM runtime: COOP/COEP
  isolation on Netlify and Vite, capability preflight stages 1-2, hardware
  tiering, multi-tab Web Locks, ProgressBus heartbeats, resumable Range 206 OPFS
  streaming of the RelateDB seed with SHA-256 verification, a hardened
  relate.worker, and the MEMORY controls of ?diag=1. It closes B06's chaos suite
  for the MEMORY path with no R2 production publish, unblocking B08b and B05 QG3.
---

# B07a1 · Browser MEMORY Runtime, OPFS Seed Streaming & ?diag=1 Harness

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Browser WASM infra, OPFS runtime & diagnostic harness spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§1–3.1) | Read §§1–3.1; confirm COOP/COEP headers, 3-stage preflight, tiers, OPFS commit, and heartbeats. |
| `I2` | Prompt contract & R2 manifest schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/prompts.json`, `contracts/schemas/manifest.schema.json`) | Verify `npm run contracts:check` exits `0`; lock `contract_version` and `dsl_gbnf_sha256`. |
| `I3` | Compressed RelateDB WASM seed & hydration contract | `Artifact` | `step-b01-etl-relate` (`artifacts/db/pokedex-seed-<hash>.json.gz`, `PokedexSeedPayload`) | Confirm `npm run etl:validate` (`F0.4`) passes and verify seed SHA-256. |
| `I4` | Core contracts (`GraphRunner`, `ProgressBus`, `EngineErrorCode`, `BreederEnginePort`) | `Artifact` | `step-b02-core-dsl-solver` (`packages/core/src/contracts/*`) | Verify `npm run typecheck` passes cleanly against `packages/core`. |
| `I5` | Docker Local Test Lab & chaos E2E suite | `Artifact` | `step-b06-local-test-lab` (`infra/local-test-lab/*`, `tests/e2e/infra-chaos.spec.ts`) | Confirm Docker Compose lab boots cleanly (`app.test`, `r2.test`, `embedder.test`). |
| `I6` | Monorepo scaffold, workspace manifests and root scripts | `Artifact` | `step-b00-repo-compliance` (`package.json`, `tsconfig.base.json`, `apps/web` stub) | Verify `npm ci` and `npm run typecheck` pass on the scaffold. |

**Transitive/optional inputs:** `domain-schema-gen9-relate` governs the seed payload consumed from `I3`.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** `netlify.toml` and `apps/web/vite.config.ts` (COOP/COEP headers, self-hosted fonts/WASM assets, `vendor/`/`artifacts/`/`ml/` exclusions), `apps/web/src/infra/{manifest.ts,preflight.ts,tiering.ts,storageGuard.ts,progressBus.ts,r2Client.ts,opfsStreamer.ts}`, `apps/web/src/infra/workers/relate.worker.ts`, and the MEMORY controls of `apps/web/src/diag/DiagHarness.tsx` (`?diag=1`).
- **Out of Scope (Non-Goals):** `wllama` worker, `preflightBrain`, Crash-Sentinel, WebGPU watchdog, and GGUF streaming (`B07a2`); Pokédex React screens, Graph Viewer, and chat UI (`B08a`–`B09b`); R2 production promotion and live header audit (`B07b`).
- **Hard Invariants:**
  - **Strict Cross-Origin Isolation (`domain-infra-wasm-r2` §1):** Serve `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` identically across `netlify.toml`, `apps/web/vite.config.ts`, and `LOCAL-TEST-LAB`, with zero external CDN fonts or unisolated asset URLs.
  - **Domain-Agnostic Platform & Dedicated Workers:** `apps/web/src/infra/` contains zero Pokémon rules or dual-model routing; the RelateDB WASM runtime runs in a dedicated ES module Web Worker with `< 250 ms` `ProgressBus` heartbeats.
  - **Single-Writer Storage Discipline:** Only the writable OPFS lock holder touches sync access handles; every other tab degrades to `in-memory` (*EPHEMERAL RAM STORE*) with the explicit multi-tab banner.
  - **Atomic Seed Promotion:** A seed becomes `.ready` only after size and SHA-256 verification; `.part` offsets are resumed via `Range: bytes=<offset>-` with `If-Range: <ETag>`.

### 2.2 Architecture, Data Flow & Integration Notes

`B07a1` delivers the browser platform and MEMORY worker verified locally in Docker (`B06`) before any cloud promotion (`I1..I6 -> D1..D5`):

1. **Header & Same-Origin WASM Bundling (`D1`):**
   - `netlify.toml` enforces `COOP: same-origin` and `COEP: require-corp` on `/*`, ignores `docs/`/`ml/`-only commits, and sets the SPA fallback.
   - `apps/web/vite.config.ts` bundles `@relate/relate-wasm` `.wasm` same-origin and excludes `vendor/**`, `artifacts/**`, and `ml/**`.
2. **Preflight Stages 1–2 & Hardware Guards (`D2`):**
   - **Stage 1 (`probeBootCapabilities`, `< 50 ms`, 0 network):** OS/browser/WebView/iframe detection, `crossOriginIsolated`, `SharedArrayBuffer`, `WebAssembly.validate` SIMD, `deviceMemory`, clamped `hardwareConcurrency`, `brain_boot_state`, and `localStorage['pokebreeder_gpu_blacklisted']` (`domain-infra-wasm-r2` §3.1).
   - **Stage 2 (`preflightEyes`, `< 100 ms`):** Acquires `navigator.locks` `'pokebreeder-storage'` (3×300 ms retry) and probes a 1 KB OPFS read/write; degrades cleanly to `in-memory` on contention or Incognito restrictions.
   - `tiering.ts` resolves the device tier from these signals; `progressBus.ts` emits heartbeats and phase events.
3. **Atomic Seed Streaming (`D3`):**
   - `r2Client.ts` performs the 5 s `HEAD` reachability probe (`R2_UNREACHABLE` on failure) and exposes ETag/size metadata.
   - `opfsStreamer.ts` streams `pokedex-seed-<12-hex>.json.gz` into `.part` via `Range: bytes=<offset>-` + `If-Range: <ETag>`, then promotes to `.ready` after verifying `sizeBytes` and SHA-256 (`hash-wasm`).
4. **Hardened RelateDB Worker & Diagnostics (`D4`, `D5`):**
   - `relate.worker.ts` wraps `@relate/relate-wasm` (`opfs://` with `seed_hash` auto-invalidation on manifest mismatch, or `in-memory`) with `isWasmTrap` worker recovery.
   - `DiagHarness.tsx` (`?diag=1`) exposes live capability metrics, R2 `HEAD` status, and *Test MEMORY* / *Abort* / *Clear OPFS Cache* controls for the `B06` Playwright chaos suite and `B12` device QA; the BRAIN controls are added by `B07a2`.

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `netlify.toml`, `apps/web/vite.config.ts` | Root & `apps/web` | `tracked` | Production/preview `COOP`/`COEP` headers, SPA fallback, same-origin WASM bundling, `vendor/`/`artifacts/`/`ml/` exclusions. | `QG1`, `QG2-E` |
| `D2` | `apps/web/src/infra/{manifest.ts,preflight.ts,tiering.ts,storageGuard.ts,progressBus.ts}` | `apps/web` | `tracked` | Manifest contract validator, preflight stages 1–2, device tiering, multi-tab Web Locks, ProgressBus heartbeats. | `QG1`, `QG2-E` |
| `D3` | `apps/web/src/infra/{r2Client.ts,opfsStreamer.ts}` | `apps/web` | `tracked` | 5 s `HEAD` probe + resumable `Range: 206` + `If-Range: ETag` seed downloader (`.part -> .ready` size & SHA-256 check). | `QG2-E` |
| `D4` | `apps/web/src/infra/workers/relate.worker.ts` | `apps/web` | `tracked` | Dedicated ES module Web Worker for `@relate/relate-wasm` with `isWasmTrap` recovery and `seed_hash` invalidation. | `QG1`, `QG2-E` |
| `D5` | `apps/web/src/diag/DiagHarness.tsx` (MEMORY controls) | `apps/web` | `tracked` | `?diag=1` live diagnostic route with capability metrics, R2 status, *Test MEMORY*, *Abort*, *Clear OPFS Cache*. | `QG2-E` |

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Build & preview isolation check | `npm run build -w apps/web && npm run typecheck` | Exit `0`; bundle builds without `vendor/pokeapi-api-data` and serves `COOP`/`COEP` headers. |
| `D2`, `D3` | Unit tests for preflight, tiering, storage guard & OPFS checks | `npm run test -w apps/web -- src/infra` | Verifies tier matrix (`FULL`/`CONSERVATIVE`/`SAFE_GUARD` incl. `deviceMemory === undefined`), `R2_UNREACHABLE`, SHA-256/magic rejection, and multi-tab degradation. |
| `D4`, `D5` | Worker smoke & `?diag=1` route verification | `npm run lab:test` (Playwright against `https://app.test/?diag=1`) | `crossOriginIsolated === true`, `SharedArrayBuffer` active, RelateDB OPFS worker executes `RETURN 1`, and `seed_hash` mismatch triggers re-hydration. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Pure Platform Boundary & Unit Gate:**
  - **Covers:** `D1`, `D2`, `D4`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web -- src/infra` + static import audit on `apps/web/src/infra/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero Pokémon domain imports, zero `packages/relate-node` imports, and zero external CDN URLs in `apps/web`.
- **`QG2-E` · MEMORY `LOCAL-TEST-LAB` Docker Chaos E2E Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`, `D5`
  - **Command / Procedure:** `npm run lab:test && npm run lab:down` (executing `tests/e2e/infra-chaos.spec.ts` against `DiagHarness.tsx` `?diag=1`)
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass across `crossOriginIsolated`, Toxiproxy mid-stream `Range: 206` resume, atomic `.part -> .ready` verification, 5 s `HEAD` `R2_UNREACHABLE` fallback, multi-tab lock degradation, and `embedder.test` isolation.
- **`QG3` · Global Repo & License Compliance Gate:**
  - **Covers:** `D1`, `D2`, `D4`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero credentials or heavy binaries committed to Git.

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D5` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git).
- [ ] All Section 4.1 checks and blocking gates `QG1`, `QG2-E`, `QG3` pass with exit code `0`.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (strict `COOP`/`COEP` isolation, domain-agnostic `apps/web/src/infra/`, dedicated RelateDB worker, single-writer OPFS discipline).
- [ ] `B06`'s chaos suite executes the MEMORY half end-to-end against the real `DiagHarness.tsx` (`?diag=1`).
- [ ] Netlify production deploy is live with `VITE_R2_PUBLIC_URL` configured (`npx netlify status` + deploy URL), so `B07b QG2` can run `verify:headers`.
- [ ] Handover ready to unblock `step-b07a2-infra-brain`, `step-b05-eval-cli` (`QG3` MEMORY parity), `step-b07b-r2-publish`, and `step-b08b-ui-eyes-wasm`.
