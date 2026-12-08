---
id: "step-b09-ui-brain"
title: "B09 · Give Me Brain — Local 0.8B Orchestrator & Chat UI (Milestone 2)"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b02-core-dsl-solver"
    - "step-b07a-infra-wasm"
    - "step-b07b-r2-publish"
    - "step-b08-ui-eyes"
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
  Delivers Milestone 2 (Give me brain): PokéBreeder's client-side natural-language orchestrator
  and chat interface powered by Qwen3.5-0.8B inside a dedicated wllama v4.0 Web Worker. Activated
  strictly on user demand, it executes stateless dual-turn inference—GBNF-constrained flat DSL
  extraction followed by nonce-delimited Top-1 (K = 1) solver prose—while short-circuiting
  out-of-scope queries to a static refusal pool. Featuring a live Silly Brain versus Brain Plus
  switch, requestAnimationFrame Markdown streaming, transparent DSL-to-Cypher traces, Guided
  Terminal turn-override syncing, and iOS SAFE_GUARD Mobile Guard protection, B09 completes the
  offline AI experience.
---

# B09 · Give Me Brain — Local 0.8B Orchestrator & Chat UI (Milestone 2)

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | `BreederEnginePort`, `EngineTurnResult` & state sync spec | `Domain Spec` | `domain-ui-decoupling` (`docs/domains/ui-decoupling.md` §§1–4) | Read §§1–4; confirm `askNaturalLanguage()`, `QueryExecutionTrace`, and `"Turn override"` sync. |
| `I1b` | Single-shot terminal, 533 MB progress & runtime recovery UI | `Domain Spec` | `domain-ui-design-system` (`docs/domains/ui-design-system.md` §§2.4, 3.1–3.3) | Confirm `CPU-B` progress/resume UI, Top Banner Rail stack, error cards, and `GraphViewer` `paused` hook. |
| `I2` | SSOT grammar, stateless prompts & static `abstain` pool | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`) | Verify `npm run contracts:check` exits `0`; lock `contract_version` and `dsl_gbnf_sha256`. |
| `I3` | `CORE.3-R` `BrainTop1Payload` (`K = 1`) & empty `[]` prose rules | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§2–4) | Confirm `shown: 0 \| 1`, 6-hex nonce wrapper, and zero constraint relaxation on `[]`. |
| `I4` | `wllama v4.0` worker, OPFS GC, Crash-Sentinel & `SAFE_GUARD` spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§2.2, 3.1–3.3) | Confirm `disablePromptCache: true`, `enable_thinking=False`, Mobile Guard, and switch GC. |
| `I5` | Core DSL parser, Cypher compiler, solver & view-model mappers | `Artifact` | `step-b02-core-dsl-solver` (`packages/core`) | Verify `npm run test -w packages/core` passes with exit code `0`. |
| `I6a` | `wllama.worker.ts`, OPFS streamer & `manifest.ts` | `Artifact` | `step-b07a-infra-wasm` (`apps/web/src/infra/*`) | Confirm `B07a` `QG1`–`QG3` pass. |
| `I6b` | Live R2 `manifest.json` & promoted GGUFs | `Artifact` | `step-b07b-r2-publish` (R2 `manifest.json`) | Confirm `silly_brain` + `brain_plus` (`Q4_K_M`) exist in the live R2 manifest. |
| `I7` | Web App Shell, *Eyes* panels, `sessionStore` & `WorkerBreederEngine` | `Artifact` | `step-b08-ui-eyes` (`apps/web/src/{components,state,engine}/*`) | Verify `B08` Milestone 1 (`QG1`–`QG3`) passes cleanly. |

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Extending `WorkerBreederEngine` (`apps/web/src/engine/workerBreederEngine.ts`) with `askNaturalLanguage()` orchestrating `wllama.worker.ts` + `packages/core` + `relate.worker.ts`; building the *Give me brain* activation placard, *Silly Brain* <-> *Brain Plus* model switcher (with OPFS stale-hash GC), Mobile Guard (`SAFE_GUARD`) panel, Crash-Sentinel recovery banner, `requestAnimationFrame`-throttled AST-sanitized Markdown streaming chat, `Abort` button, live `QueryExecutionTrace` transparency drawer (*DSL -> Cypher -> Subgraph*), and automatic *Eyes* + *Guided Terminal* synchronization.
- **Out of Scope (Non-Goals):** Modifying `contracts/dsl.gbnf`, `contracts/prompts.json`, or `packages/core` solver rules (`B02`); fine-tuning or quantizing GGUFs (`B04a`/`B04b`); implementing optional Phase 3 TTS/STT audio modules (`B10`–`B11`).
- **Hard Invariants:**
  - **Lazy User-Triggered Model Download Only (`domain-infra-wasm-r2` §1):** Never start downloading GGUF weights on page load; initiate `preflightBrain()` + OPFS streaming strictly when the user activates *Give me brain* (or explicitly opts in on `SAFE_GUARD` / switches between *Silly Brain* and *Brain Plus*).
  - **Stateless Dual-Turn Inference (`domain-dsl-and-contracts` §1):** Execute Task A (`sys_dsl + user_query` with `contracts/dsl.gbnf`) and Task B (`sys_prose + user_query + BrainTop1Payload` with **no GBNF**) as independent stateless calls with `disablePromptCache: true`, `enable_thinking=False`, `temperature = 0`, and verified `contract_version` parity.
  - **Deterministic `abstain` Short-Circuit:** When Task A parses to `intent === "abstain"`, emit `EngineTurnResult` with `kind: "abstained"` immediately using the static refusal pool (`contracts/prompts.json`)—zero Cypher queries, zero RelateDB calls, and zero Task B LLM generation.
  - **Strict `K = 1` Brain Budget & `SessionSettings` Protection:** Pass only `BrainTop1Payload` (`shown: 0 | 1`) to Task B while updating *Eyes* with 100% deduplicated `solutions` and syncing `ActiveQueryDraft` (`"Turn override"` badges) without mutating `localStorage` `SessionSettings`.

### 2.2 Architecture, Data Flow & Integration Notes

`B09` layers stateless natural-language orchestration on top of Milestone 1's *Eyes* runtime (`I1..I7 -> D1..D5`):

1. **Brain Lifecycle, Model Switch & Hardware Guards (`D1`, `D2`):**
   - Clicking `CPU-B` runs `preflightBrain()` (`domain-infra-wasm-r2` §3.1) and renders `domain-ui-design-system` §§2.4, 3.3 surfaces:
     - 533 MB cold download displays `MB / 533 MB`, `MB/s`, `ETA`, phase label, `[ ABORT ]`, and `[ RESUME (xxx / 533 MB) ]` via `.part` OPFS offset.
     - On `SAFE_GUARD` or `Crash-Sentinel` (`previousBrainCrash === true`), Top System Banner Rail + modal block auto-load, offering primary `[ STAY IN GUIDED EYES MODE ]` and secondary `[ BOOT ANYWAY (EXPERIMENTAL) ]`.
     - On `CONTRACT_VERSION_MISMATCH`, `R2_UNREACHABLE`, `OOM_GUARD`/`WASM_TRAP`, or WebGPU fallback, renders typed recovery cards/toasts keeping *Eyes* operational.
   - Switching between **Silly Brain** and **Brain Plus** displays `"Purging stale OPFS model hash..."` before streaming the target GGUF (`domain-infra-wasm-r2` §3.2).
2. **End-to-End Orchestration Pipeline (`D3` — `WorkerBreederEngine.askNaturalLanguage`):**
   - **Step 1 (Task A — `NL -> DSL`):** Dispatches `[tasks.dsl.system_prompt, prompt]` (formatted with ChatML + `<think>\n\n</think>\n\n` assistant prefix) + `contracts/dsl.gbnf` to `wllama.worker.ts` with `AbortSignal`, emitting `ProgressBus` `stage: 'ir_parsed'` upon DSL parse (`paused={true}` on `GraphViewer` during `BrainExecutionProfile.pauseGraphDuringInference`).
   - **Step 2 (Parse & Settings Overlay):** Runs `parseDsl()` + `catalog.ts` fuzzy matcher + `mergeQueryWithSettings(patch, sessionSettings)` -> `BreederQueryIR` + `activeOverrides`.
   - **Step 3 (`abstain` Short-Circuit):** If `ir.intent === "abstain"`, returns `kind: "abstained"` with `staticMessage` immediately.
   - **Step 4 (RelateDB Solve):** Compiles read-only Cypher, executes on `relate.worker.ts`, runs `CORE.3-R` deduplication + 5-key ranking -> `SolveResponse` (100% solutions for *Eyes*) and `BrainTop1Payload` (`shown: 0 | 1` with fresh 6-hex nonce).
   - **Step 5 (Task B — `BrainTop1Payload -> Prose`):** Streams concise prose (~45–85 tokens) from `wllama.worker.ts` (`[sys_prose, prompt + serializedPayload]`, no GBNF) via `onToken` callbacks, returning unified `EngineTurnResult` (`solved` or `empty`).
3. **Single-Shot Streaming UI, Live Trace & Cross-Panel Sync (`D4`, `D5`):**
   - `BrainChatPanel.tsx` operates in single-shot mode (`ASK / CLEAR / STOP / ?`), buffers `onToken` chunks with `requestAnimationFrame` throttling, renders AST-sanitized Markdown (never opening streaming state on instant `abstain` replies), passes `paused={isInferring && profile.pauseGraphDuringInference}` to `GraphViewer`, and displays a collapsible read-only `DSL -> Cypher` trace strip (`dslText`, `cypherQuery`, `activeOverrides`, `timingsMs`).
   - Every completed `solved` / `empty` turn lights up the resolved subgraph in *Eyes* and syncs `ActiveQueryDraft` + **`TURN OVERRIDE`** pills into Guided Breeder and the Machine Settings summary bar (`domain-ui-design-system` §§2.4, 3.2).

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/components/brain/{BrainActivationCard.tsx,ModelSwitchControl.tsx,MobileGuardPanel.tsx}` | `apps/web` | `tracked` | Lazy *Give me brain* boot, *Silly Brain* <-> *Brain Plus* switch (with OPFS GC), Mobile Guard & Crash-Sentinel UI. | `QG1`, `QG2` |
| `D2` | `apps/web/src/state/brainStore.ts` | `apps/web` | `tracked` | Brain worker lifecycle state, active tier (`silly` \| `plus`), `AbortController`, and turn-to-*Eyes*/*Guided Terminal* sync. | `QG1`, `QG2` |
| `D3` | `apps/web/src/engine/workerBreederEngine.ts` (`askNaturalLanguage` implementation) | `apps/web` | `tracked` | Stateless dual-call `wllama` orchestrator (`Task A + GBNF -> IR -> abstain short-circuit OR RelateDB -> K=1 Task B`). | `QG1`, `QG2`, `QG3` |
| `D4` | `apps/web/src/components/brain/{BrainChatPanel.tsx,StreamingMessage.tsx,ExecutionTraceDrawer.tsx}` | `apps/web` | `tracked` | `requestAnimationFrame` AST-sanitized Markdown chat, `Abort` button, instant static `abstain` card, live *DSL -> Cypher* trace. | `QG1`, `QG2` |
| `D5` | `tests/e2e/brain-e2e.spec.ts` | Root (`tests/e2e/`) | `tracked` | End-to-end Playwright suite covering *Silly* vs. *Plus*, `[]`, `abstain`, turn overrides, `Abort`, and `SAFE_GUARD`. | `QG2`, `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2` | Component & state tests for Mobile Guard, Crash-Sentinel & switch GC | `npm run test -w apps/web -- src/components/brain src/state/brainStore` | Verifies lazy load (0 MB fetched prior to click), `SAFE_GUARD` Mobile Guard render, Crash-Sentinel block, and OPFS purge on model switch. |
| `D3` | Unit tests for `askNaturalLanguage` orchestration & `abstain` short-circuit | `npm run test -w apps/web -- src/engine` | Asserts `disablePromptCache: true`, `enable_thinking=False`, 0 DB/Task B calls on `abstain`, and `shown: 0 \| 1` on Task B. |
| `D4` | Streaming sanitizer & live trace rendering tests | `npm run test -w apps/web -- src/components/brain` | Rejects raw HTML injection in Markdown stream; renders `dslText`, `cypherQuery`, and `"Turn override"` badges accurately. |
| `D5` | Full browser E2E (`LOCAL-TEST-LAB` / local R2 assets) | `npx playwright test tests/e2e/brain-e2e.spec.ts` | Validates cold boot, *Silly Brain* vs. *Brain Plus* contrast, `[]` honesty, `abstain`, `Abort` mid-stream, and *Eyes* sync. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Stateless Inference & Decoupling Boundary Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web` + static import audit on `apps/web/src/components/brain/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero direct `wllama` or `@relate/*` imports inside React components; `disablePromptCache: true` and `enable_thinking=False` enforced on every LLM call.
- **`QG2` · Milestone 2 End-to-End Functional & Budget Gate (Chrome Desktop):**
  - **Covers:** `D1`, `D2`, `D3`, `D4`, `D5`
  - **Command / Procedure:** Execute `tests/e2e/brain-e2e.spec.ts` against real `pokedex-seed-<hash>.json.gz` and promoted *Silly Brain* + *Brain Plus* (`Q4_K_M`) GGUFs.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; cold *Brain* load `< 60 s`, reply latency `< 30 s` (`p95 <= 12 s`), peak tab RAM `< 1.75 GB`, *Eyes* Graph Viewer + *Guided Terminal* (`"Turn override"`) sync automatically on every turn, and `SessionSettings` remain unmutated. Timings are measured on the author's primary Desktop reference machine (`>= 8 GB RAM`, broadband/fiber) via Playwright/Chrome DevTools timestamps or a wall-clock timer, with specs and observed timings recorded in `docs/reports/qa-execution-log.md`.
- **`QG3` · Safety, Mobile `SAFE_GUARD` & Repo Hygiene Gate:**
  - **Covers:** `D1`, `D3`, `D5`
  - **Command / Procedure:** Run iOS `SAFE_GUARD` + `CONTRACT_VERSION_MISMATCH` + `R2_UNREACHABLE` Playwright scenarios and `npm run check:all`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `SAFE_GUARD` blocks auto-download and keeps *Eyes* + *Guided Terminal* 100% playable; `npm run check:all` exits `0`.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D5` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0`, certifying Milestone 2 (*Give me brain*) playable end-to-end with live *Silly Brain* <-> *Brain Plus* switching.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (lazy user-triggered model download only, stateless `disablePromptCache: true` + `enable_thinking=False` dual calls, static-pool `abstain` short-circuit, strict `K = 1` Task B payload, immutable `SessionSettings`, and `SAFE_GUARD` mobile protection).
- [ ] Handover ready to unblock optional Phase 3 audio modules (`step-b10-voice-tts`, `step-b11-ears-stt`) and mandatory cross-device QA (`step-b12-qa-cross-device`).