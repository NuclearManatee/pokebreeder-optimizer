---
id: "step-b08b-ui-eyes-wasm"
title: "B08b · MEMORY WASM Binding & Milestone 1 End-to-End Gate"
kind: "step"
viewer_visibility: "primary"
# R2-B08b-1 (batch5-diff): the QG3 Playwright lane (tests/e2e/eyes-wasm-e2e.spec.ts)
# wired into infra/local-test-lab/run-e2e.sh has never been EXECUTED against the
# real seed. done stays false until a lab run (`npm run lab:test` with the real
# artifacts/db seed) exits 0 with a strictly positive executed-test count.
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b07a1-infra-eyes"
    - "step-b08a-ui-eyes-mock"
  references_domains:
    - "domain-ui-decoupling"
    - "domain-ui-design-system"
    - "domain-solver-ranking"
    - "domain-infra-wasm-r2"
    - "domain-licensing-and-ip"
    - "domain-dsl-and-contracts"
    - "domain-schema-gen9-relate"
  produces_for:
    - "step-b09a-ui-brain-local"
    - "step-b10-voice-tts"
    - "step-b12-qa-cross-device"
elevator_pitch: >
  Swaps MockBreederEngine for WorkerBreederEngine's MEMORY path, binding the B08a
  workbench to relate.worker.ts and the OPFS-hydrated RelateDB seed. It delivers
  real multi-hop Guided and Cypher queries, OPFS reload reuse, COEP-clean asset
  loading, and closes Milestone 1's real-WASM end-to-end gate while keeping every
  mock UI, accessibility, and mobile SAFE_GUARD regression green.
---

# B08b · MEMORY WASM Binding & Milestone 1 End-to-End Gate

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Green MEMORY browser runtime (`relate.worker.ts`, manifest, OPFS streamer, `?diag=1`) | `Artifact` | `step-b07a1-infra-eyes` (`apps/web/src/infra/*`) | Confirm `B07a1` `QG1`, `QG2-E`, `QG3` pass. |
| `I2` | Complete MEMORY UI on `MockBreederEngine` | `Artifact` | `step-b08a-ui-eyes-mock` (`apps/web/src/{components,state,config,styles}/*`, `tests/e2e/eyes-mock-e2e.spec.ts`) | Confirm `B08a` `QG1`, `QG2`, `QG4` pass. |
| `I3` | UI/DSL decoupling & `BreederEnginePort` spec | `Domain Spec` | `domain-ui-decoupling` (`docs/domains/ui-decoupling.md` §§1–4) | Confirm the port is the only engine boundary and no React file imports `@relate/*`.
| `I4` | RelateDB worker, `ProgressBus`, OPFS lifecycle & status indicators | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§3.1–3.3) | Confirm `in-memory` multi-tab banner, `< 250 ms` heartbeats, and *"Clear local cache / OPFS"*. |
| `I5` | Ranked `SolveResponse`, `GraphScene` mapper & empty `[]` contract | `Domain Spec` | `domain-solver-ranking`, `step-b02-core-dsl-solver` (`packages/core/src/{solver,ui-mapper,contracts}/*`) | Verify `npm run test -w packages/core` exits `0`. |
| `I6` | Hydrated seed & entity catalog | `Artifact` | `step-b01-etl-relate` (`artifacts/db/pokedex-seed-<hash>.json.gz`, `packages/core/src/generated/catalog.ts`) | Verify seed SHA-256 and `npm run etl:validate` pass. |

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** `apps/web/src/engine/workerBreederEngine.ts` (MEMORY path implementing `BreederEnginePort` over `catalog.ts`, `packages/core`, and `relate.worker.ts`), app-root engine swap, real-seed Playwright E2E, and regression updates (`D1–D4`).
- **Out of Scope (Non-Goals):** Browser platform, headers, and OPFS streaming internals (`B07a1`); BRAIN orchestration and `wllama` (`B09a`–`B09b`); editing `packages/core` DSL or solver rules; R2 production promotion (`B07b`).
- **Hard Invariants:**
  - **Zero DSL or Runtime Imports in React (`domain-ui-decoupling` §1):** Components and state never import `@relate/*`, `packages/relate-node`, or `wllama`; `workerBreederEngine.ts` is the only adapter.
  - **Mock Parity:** The `MockBreederEngine` path remains runnable and every `B08a` UI/a11y/mobile test stays green.
  - **No Silent Degradation:** `in-memory` fallback surfaces the multi-tab banner; `EngineErrorCode` values render typed recovery UI.
  - **Identical Ranking:** Real-seed multi-hop results must match `data/pokedex.rl` donor rankings exactly.

### 2.2 Architecture, Data Flow & Integration Notes

`B08b` closes Milestone 1 by swapping the engine behind the frozen port (`I1..I6 -> D1..D4`):

1. **Port Adapter (`D1`):**
   - `workerBreederEngine.ts` routes `solveStructured()` and `runReadOnlyCypher()` through `relate.worker.ts`, attaches `AbortSignal`s, forwards `ProgressBus` events, and maps `EngineTurnResult`, `GraphScene`, and `SolveResponse` without leaking worker types into React.
   - `clearAllCache()` delegates to the worker's OPFS clear path.
2. **Root Wiring (`D2`):**
   - The app root selects `WorkerBreederEngine` when the WASM runtime is available and falls back to `MockBreederEngine` in unit/mock contexts, keeping both suites runnable.
3. **Real-Seed E2E (`D3`):**
   - Playwright hydrates `pokedex-seed-<hash>.json.gz` into OPFS in `LOCAL-TEST-LAB`, runs a multi-hop Egg Move query through Guided Breeder and the Cypher Console, asserts donor parity with `data/pokedex.rl`, reloads (`F5`) to prove `0 MB` re-download, and asserts zero `COEP` blocked-asset errors.
4. **Regression Suite (`D4`):** Re-runs the mock UI/a11y/mobile suite unchanged against the swapped root.

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/engine/workerBreederEngine.ts` (MEMORY path) | `apps/web` | `tracked` | `BreederEnginePort` implementation over `packages/core` + `catalog.ts` + `relate.worker.ts` (`@relate/relate-wasm` OPFS), with abort and typed errors. | `QG1`, `QG3` |
| `D2` | `apps/web/src/app/*` engine wiring | `apps/web` | `tracked` | Runtime selection of `WorkerBreederEngine` vs. `MockBreederEngine` without leaking worker types into React. | `QG1`, `QG2` |
| `D3` | `tests/e2e/eyes-wasm-e2e.spec.ts` | Root (`tests/e2e/`) | `tracked` | Real OPFS seed hydration, multi-hop Guided/Cypher parity, F5 reuse, COEP-clean loading. | `QG3` |
| `D4` | Regression updates to `tests/e2e/eyes-mock-e2e.spec.ts` & component tests | Root (`tests/e2e/`) / `apps/web` | `tracked` | Mock parity retained after the root swap. | `QG2` |

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2` | Decoupling & unit tests | `npm run typecheck && npm run test -w apps/web -- src/engine src/app` | Zero `@relate/*`/`wllama`/`parseDsl` imports in React; port errors map to typed `EngineErrorCode` UI. |
| `D2`, `D4` | Mock UI/a11y regression | `npm run test -w apps/web && npx playwright test tests/e2e/eyes-mock-e2e.spec.ts` | Every `B08a` scenario remains green. |
| `D1`, `D3` | Real `@relate/relate-wasm` OPFS integration | `npx playwright test tests/e2e/eyes-wasm-e2e.spec.ts` against `LOCAL-TEST-LAB` (`https://app.test`) | Hydrates the real seed, runs multi-hop Guided Terminal & Cypher queries with zero errors, and reuses OPFS on reload. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Decoupling & Boundary Gate:**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** `npm run typecheck` + static import scan across `apps/web/src/components/`, `apps/web/src/state/`, and `apps/web/src/engine/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; all engine access via `BreederEnginePort`; zero `@relate/*`, `packages/relate-node`, `wllama`, or `parseDsl` imports in React components/state.
- **`QG2` · Milestone 1 UI/A11y/Mobile Regression Gate:**
  - **Covers:** `D2`, `D4`
  - **Command / Procedure:** Vitest + Playwright suite from `B08a` re-run after the root swap.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% of the `B08a` `QG2` scenarios remain green.
- **`QG3` · Milestone 1 Real RelateDB WASM End-to-End Gate:**
  - **Covers:** `D1`, `D3`
  - **Command / Procedure:** Playwright E2E with `WorkerBreederEngine` wired to the real `pokedex-seed-<hash>.json.gz` (`B01`) + `relate.worker.ts` (`B07a1`).
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; cold MEMORY hydration succeeds, multi-hop Egg Move query returns identical ranked donors to `data/pokedex.rl`, reload (`F5`) reuses OPFS (`0 MB` re-downloaded), and zero `COEP` blocked-asset errors occur.
- **`QG4` · IP & Repo Hygiene Gate:**
  - **Covers:** `D1`–`D4`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero sprite/artwork URLs, zero *flavor text*, zero external font requests.

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D4` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git).
- [ ] All Section 4.1 checks and blocking gates `QG1`–`QG4` pass with exit code `0`, certifying Milestone 1 (*MEMORY*) playable end-to-end with zero LLM dependency.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (port-only engine boundary, mock parity, no silent degradation, identical ranking).
- [ ] Handover ready to unblock `step-b09a-ui-brain-local`, `step-b10-voice-tts`, and `step-b12-qa-cross-device`.
