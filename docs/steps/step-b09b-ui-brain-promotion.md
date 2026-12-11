---
id: "step-b09b-ui-brain-promotion"
title: "B09b · BRAIN Production Promotion & Chrome Budget Gate"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b07b-r2-publish"
    - "step-b09a-ui-brain-local"
  references_domains:
    - "domain-ui-decoupling"
    - "domain-ui-design-system"
    - "domain-dsl-and-contracts"
    - "domain-solver-ranking"
    - "domain-infra-wasm-r2"
  produces_for:
    - "step-b10-voice-tts"
    - "step-b11-ears-stt"
    - "step-b12-qa-cross-device"
elevator_pitch: >
  Points the BRAIN at the live R2 manifest carrying the promoted silly_brain and
  brain_plus Q4_K_M GGUFs, re-runs the BRAIN E2E on production assets, and
  enforces the Chrome Desktop budget gate (cold load under 60 s, reply under
  30 s with p95 at most 12 s, peak tab RAM under 1.75 GB). It records observed
  timings in docs/reports/qa-execution-log.md and re-verifies SAFE_GUARD,
  contract mismatch, and R2-unreachable paths before closing Milestone 2.
---

# B09b · BRAIN Production Promotion & Chrome Budget Gate

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Live R2 `manifest.json` with promoted GGUFs | `Artifact` | `step-b07b-r2-publish` (R2 `manifest.json`) | Confirm `silly_brain` + `brain_plus` (`Q4_K_M`) exist, `contract_version` matches, and `npm run verify:headers` passes. |
| `I2` | BRAIN UI & orchestrator functional on the pilot substitute | `Artifact` | `step-b09a-ui-brain-local` (`apps/web/src/{components/brain,state/brainStore,engine}/*`, `brain-local-e2e.spec.ts`) | Verify `B09a` `QG1`–`QG3` pass. |
| `I3` | Model switch GC, `SAFE_GUARD`, Crash-Sentinel & watchdog spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§2.2, 3.1–3.3) | Confirm stale-hash purge, Mobile Guard, and reload-guard expectations. |
| `I4` | 533 MB progress, recovery cards & trace surfaces | `Domain Spec` | `domain-ui-design-system` (`docs/domains/ui-design-system.md` §§2.4, 3.1–3.3) | Confirm progress/resume, typed error cards, and `TURN OVERRIDE` sync UI. |
| `I5` | Stateless prompts, grammar & `K = 1` payload rules | `Contract SSOT` | `domain-dsl-and-contracts`, `domain-solver-ranking` (`contracts/dsl.gbnf`, `contracts/prompts.json`) | Verify `npm run contracts:check` exits `0` and the production manifest pins the same `dsl_gbnf_sha256`. |
| `I6` | Reference Chrome Desktop budget machine | `Env/Tool` | `docs/asset/HUMAN-SETUP.md` (author's primary desktop, `>= 8 GB RAM`, broadband/fiber) | Confirm the machine and a quiet network window for p95 timing. |

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Production manifest/env wiring, model-switch GC against real hashes, the production-asset BRAIN E2E, the Chrome Desktop budget measurement, and the recorded QA log entry (`D1–D4`).
- **Out of Scope (Non-Goals):** BRAIN UI, orchestration, or sanitizer internals (`B09a`); publishing scripts or R2 promotion mechanics (`B07b`); cross-device physical QA (`B12`); optional audio (`B10`–`B11`).
- **Hard Invariants:**
  - **No Local Substitutes in Production:** The app reads only the live R2 manifest; no localhost GGUF path or pilot hash survives in the production build.
  - **Lazy Download & Immutable Settings:** Model fetch remains user-triggered, `SessionSettings` are never mutated by a BRAIN turn, and `ActiveQueryDraft` sync stays one-way into MEMORY/Guided.
  - **Never Relax the Budget:** The thresholds (`< 60 s` cold, `< 30 s` reply with `p95 <= 12 s`, `< 1.75 GB` peak tab RAM) are fixed; a failure is fixed in code or escalated, never waived by editing the numbers.
  - **Contract Parity:** The production manifest, `contracts/prompts.json`, and the loaded GGUFs must agree on `contract_version` / `dsl_gbnf_sha256`; a mismatch renders the typed recovery card and keeps MEMORY playable.

### 2.2 Architecture, Data Flow & Integration Notes

`B09b` closes Milestone 2 by replacing the pilot substitute with the promoted assets and proving the budget (`I1..I6 -> D1..D4`):

1. **Production Wiring (`D1`):**
   - The app resolves `VITE_R2_PUBLIC_URL`, fetches the live `manifest.json`, validates it against `manifest.schema.json`, and maps `silly_brain`/`brain_plus` to their promoted `Q4_K_M` entries.
   - The local `manifest.pilot.json` fixture is excluded from production builds.
2. **Model Switch GC (`D2`):**
   - Switching tiers compares the manifest hash, purges the stale OPFS entry, and streams the target GGUF with the `B07a2` resume/verify path; the `"Purging stale OPFS model hash..."` notice is asserted.
3. **Production E2E (`D3`):**
   - Playwright runs against the deployed Netlify surface + R2 assets: cold *BRAIN* load, a multi-hop solved turn, a `[]` turn, an `abstain` turn, `Abort` mid-stream, tier switch, `SAFE_GUARD`, `R2_UNREACHABLE`, and `CONTRACT_VERSION_MISMATCH`.
   - Timings are captured from Playwright/Chrome DevTools timestamps or a wall-clock timer; peak RAM is read from the browser process metrics.
4. **Budget Report (`D4`):**
   - `docs/reports/qa-execution-log.md` records the machine, browser version, network conditions, observed cold load, p50/p95 reply latency, peak RAM, and pass/fail per threshold. A failed threshold blocks promotion and is escalated with the measured evidence.

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/infra/manifest.ts` (production wiring) & `apps/web/.env.example` keys | `apps/web` | `tracked` | Live R2 manifest resolution/validation and tier mapping; no local substitute in production. | `QG1`, `QG2` |
| `D2` | `apps/web/src/infra/modelSwitch.ts` (or `manifest.ts` GC path) | `apps/web` | `tracked` | Real-hash stale OPFS purge before streaming the target tier. | `QG2` |
| `D3` | `tests/e2e/brain-production-e2e.spec.ts` | Root (`tests/e2e/`) | `tracked` | Production Netlify + R2 E2E covering solved, `[]`, `abstain`, `Abort`, switch, `SAFE_GUARD`, `R2_UNREACHABLE`, mismatch. | `QG2`, `QG3` |
| `D4` | `docs/reports/qa-execution-log.md` (BRAIN budget entry) | Root (`docs/reports/`) | `tracked` | Machine/browser/network context, cold load, p50/p95 reply, peak RAM, per-threshold verdict. | `QG2` |

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Manifest validation & production build test | `npm run test -w apps/web -- src/infra` + `npm run build -w apps/web` | Rejects a schema-invalid manifest, a contract mismatch, and any localhost GGUF URL in the production bundle. |
| `D2` | Switch GC unit test | `npm run test -w apps/web -- src/infra` | Stale hash is purged exactly once before the target tier streams; a matching hash is reused. |
| `D3`, `D4` | Production E2E & budget measurement | `npx playwright test tests/e2e/brain-production-e2e.spec.ts` | All scenarios pass and the measured timings/RAM are written to the QA log. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Stateless Inference & Decoupling Regression Gate:**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web` + static import audit on `apps/web/src/components/brain/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero direct `wllama`/`@relate/*` imports in React; `disablePromptCache: true` and `enable_thinking=False` still enforced.
- **`QG2` · Milestone 2 End-to-End Functional & Chrome Desktop Budget Gate:**
  - **Covers:** `D1`–`D4`
  - **Command / Procedure:** `tests/e2e/brain-production-e2e.spec.ts` against real seed + promoted *Silly Brain* and *Smart Brain* (`Q4_K_M`) GGUFs.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; cold *BRAIN* load `< 60 s`, reply latency `< 30 s` (`p95 <= 12 s`), peak tab RAM `< 1.75 GB`, MEMORY Graph Viewer + Guided Terminal (`"Turn override"`) sync automatically on every turn, and `SessionSettings` remain unmutated. Observed timings are recorded in `docs/reports/qa-execution-log.md`.
- **`QG3` · Safety, Mobile `SAFE_GUARD` & Repo Hygiene Gate:**
  - **Covers:** `D1`, `D3`
  - **Command / Procedure:** iOS `SAFE_GUARD` + `CONTRACT_VERSION_MISMATCH` + `R2_UNREACHABLE` Playwright scenarios and `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `SAFE_GUARD` blocks auto-download and keeps MEMORY + Guided Terminal 100% playable; `npm run check:all` exits `0`.

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D4` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git).
- [ ] All Section 4.1 checks and blocking gates `QG1`–`QG3` pass with exit code `0`, certifying Milestone 2 (*BRAIN*) playable end-to-end with the promoted *Silly Brain* <-> *Smart Brain* GGUFs.
- [ ] The Chrome Desktop budget is measured and recorded; no threshold was edited or waived.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (no local substitute in production, lazy download, immutable `SessionSettings`, fixed budget, contract parity).
- [ ] Handover ready to unblock `step-b10-voice-tts`, `step-b11-ears-stt`, `step-b12-qa-cross-device`, and `step-b13-submission-release`.
