---
id: "step-b09a-ui-brain-local"
title: "B09a · Give Me Brain UI & Orchestrator on Local Pilot GGUF"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b02-core-dsl-solver"
    - "step-b07a2-infra-brain"
    - "step-b08b-ui-eyes-wasm"
  references_domains:
    - "domain-ui-decoupling"
    - "domain-ui-design-system"
    - "domain-dsl-and-contracts"
    - "domain-solver-ranking"
    - "domain-infra-wasm-r2"
  produces_for:
    - "step-b09b-ui-brain-promotion"
elevator_pitch: >
  Delivers Milestone 2a: the complete Brain experience wired end-to-end against
  a LOCAL-TEST-LAB manifest that maps silly_brain and brain_plus to the existing
  pilot Q4_K_M GGUF as an authorized stand-in. It builds lazy activation, model
  switch with OPFS GC, Mobile Guard and Crash-Sentinel surfaces, brainStore,
  stateless dual-turn askNaturalLanguage (GBNF Task A, IR/abstain short-circuit,
  RelateDB solve, K = 1 Task B), rAF-throttled sanitized chat streaming, Abort,
  live DSL-to-Cypher trace, and turn-override sync into Eyes and Guided Terminal.
---

# B09a · Give Me Brain UI & Orchestrator on Local Pilot GGUF

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | `BreederEnginePort`, `EngineTurnResult` & state sync spec | `Domain Spec` | `domain-ui-decoupling` (`docs/domains/ui-decoupling.md` §§1–4) | Read §§1–4; confirm `askNaturalLanguage()`, `QueryExecutionTrace`, and `"Turn override"` sync. |
| `I2` | Single-shot terminal, 533 MB progress & runtime recovery UI | `Domain Spec` | `domain-ui-design-system` (`docs/domains/ui-design-system.md` §§2.4, 3.1–3.3) | Confirm `CPU-B` progress/resume UI, Top Banner Rail stack, error cards, and `GraphViewer` `paused` hook. |
| `I3` | SSOT grammar, stateless prompts & static `abstain` pool | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`) | Verify `npm run contracts:check` exits `0`; lock `contract_version` and `dsl_gbnf_sha256`. |
| `I4` | `CORE.3-R` `BrainTop1Payload` (`K = 1`) & empty `[]` prose rules | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§2–4) | Confirm `shown: 0 \| 1`, 6-hex nonce wrapper, and zero constraint relaxation on `[]`. |
| `I5` | `wllama v4.0` worker, OPFS GC, Crash-Sentinel & `SAFE_GUARD` spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§2.2, 3.1–3.3) | Confirm `disablePromptCache: true`, `enable_thinking=False`, Mobile Guard, and switch GC. |
| `I6` | Green Brain runtime (`wllama.worker.ts`, `preflightBrain`, guards, diag) | `Artifact` | `step-b07a2-infra-brain` (`apps/web/src/infra/*`) | Confirm `B07a2` `QG1`, `QG2-B`, `QG3` pass. |
| `I7` | Milestone 1 web shell, Eyes panels, stores & `WorkerBreederEngine` | `Artifact` | `step-b08b-ui-eyes-wasm` (`apps/web/src/{components,state,engine}/*`) | Verify `B08b` `QG1`–`QG4` pass cleanly. |
| `I8` | **Pilot model substitute** (authorized for this block only) | `Artifact` | `artifacts/models/pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf` (gitignored) | Confirm the file exists, its `contract_version` matches `contracts/prompts.json`, and it is mapped to both `silly_brain` and `brain_plus` in a local manifest fixture. It is never published to R2. |

**Transitive/optional inputs:** `step-b04b-training-full` and `step-b07b-r2-publish` are explicitly **not** required by `B09a`; `I8` replaces their weights for local development, while `B09b` restores the production dependency.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** `askNaturalLanguage()` in `workerBreederEngine.ts`, Brain activation/switch/Mobile Guard/Crash-Sentinel UI, `brainStore`, streaming chat with `Abort`, live trace drawer, turn-override sync, a local-manifest E2E using the pilot GGUF (`D1–D6`), and dev-only pilot tooling (`D7`: a loopback pilot origin plus a `?r2=<origin>` override) for manual Brain testing.
- **Out of Scope (Non-Goals):** Modifying `contracts/dsl.gbnf`, `contracts/prompts.json`, or `packages/core` solver rules; fine-tuning or quantizing GGUFs; production R2 promotion and the Chrome budget gate (`B09b`); optional TTS/STT (`B10`–`B11`).
- **Hard Invariants:**
  - **Lazy User-Triggered Model Download Only (`domain-infra-wasm-r2` §1):** Never download weights on page load; `preflightBrain()` runs strictly on *Give me brain* activation, an explicit `SAFE_GUARD` opt-in, or a tier switch.
  - **Stateless Dual-Turn Inference (`domain-dsl-and-contracts` §1):** Task A (`sys_dsl + user_query` with `contracts/dsl.gbnf`) and Task B (`sys_prose + user_query + BrainTop1Payload`, no GBNF) are independent stateless calls with `disablePromptCache: true`, `enable_thinking=False`, `temperature = 0`, and verified `contract_version` parity.
  - **Deterministic `abstain` Short-Circuit:** When Task A parses to `intent === "abstain"`, emit `kind: "abstained"` immediately from the static refusal pool (`contracts/prompts.json`) with zero Cypher, zero RelateDB, and zero Task B generation.
  - **Strict `K = 1` Brain Budget & `SessionSettings` Protection:** Pass only `BrainTop1Payload` (`shown: 0 | 1`) to Task B while updating Eyes with 100% deduplicated `solutions` and syncing `ActiveQueryDraft` without mutating `localStorage` `SessionSettings`.
  - **Pilot Substitute Containment:** The pilot GGUF is referenced only by the `LOCAL-TEST-LAB` manifest fixture; no production URL, no R2 upload, no committed weights.

### 2.2 Architecture, Data Flow & Integration Notes

`B09a` layers stateless natural-language orchestration on Milestone 1 (`I1..I8 -> D1..D6`):

1. **Brain Lifecycle, Model Switch & Hardware Guards (`D1`, `D2`):**
   - Clicking `CPU-B` runs `preflightBrain()` and renders `domain-ui-design-system` §§2.4, 3.3 surfaces: 533 MB cold download with `MB / 533 MB`, `MB/s`, `ETA`, phase label, `[ ABORT ]`, and `[ RESUME (xxx / 533 MB) ]` via the `.part` OPFS offset.
   - On `SAFE_GUARD` or `Crash-Sentinel`, the Top System Banner Rail + modal block auto-load with `[ STAY IN GUIDED EYES MODE ]` and `[ BOOT ANYWAY (EXPERIMENTAL) ]`; typed cards cover `CONTRACT_VERSION_MISMATCH`, `R2_UNREACHABLE`, `OOM_GUARD`/`WASM_TRAP`, and WebGPU fallback.
   - Switching *Silly Brain* <-> *Brain Plus* shows `"Purging stale OPFS model hash..."` before streaming the target GGUF.
2. **Orchestration Pipeline (`D3`):**
   - **Task A:** `[tasks.dsl.system_prompt, prompt]` (ChatML + `think\n\n/think\n\n` assistant prefix) + `contracts/dsl.gbnf`, with `AbortSignal`, emitting `ProgressBus` `stage: 'ir_parsed'` (`paused={true}` on `GraphViewer` while `pauseGraphDuringInference`).
   - **Parse & Overlay:** `parseDsl()` + `catalog.ts` fuzzy matcher + `mergeQueryWithSettings(patch, sessionSettings)` -> `BreederQueryIR` + `activeOverrides`.
   - **`abstain` Short-Circuit:** Return `kind: "abstained"` with `staticMessage` immediately.
   - **Solve:** Compile read-only Cypher, execute on `relate.worker.ts`, run `CORE.3-R` dedup + 5-key ranking -> `SolveResponse` and `BrainTop1Payload` (`shown: 0 | 1`, fresh 6-hex nonce).
   - **Task B:** Stream ~45–85 token prose from `wllama.worker.ts` (`[sys_prose, prompt + serializedPayload]`, no GBNF) via `onToken`, returning a unified `EngineTurnResult`.
3. **Streaming UI, Trace & Cross-Panel Sync (`D4`, `D5`):**
   - `BrainChatPanel.tsx` is single-shot (`ASK / CLEAR / STOP / ?`), buffers tokens with `requestAnimationFrame`, renders AST-sanitized Markdown (no streaming state for instant `abstain`), passes `paused` to `GraphViewer`, and shows a collapsible read-only `DSL -> Cypher` trace (`dslText`, `cypherQuery`, `activeOverrides`, `timingsMs`).
   - Every completed turn lights the resolved subgraph in Eyes and syncs `ActiveQueryDraft` + **`TURN OVERRIDE`** pills into Guided Breeder and the Machine Settings summary.
4. **Local Manifests, Dev Origin & E2E (`D5`, `D6`, `D7`):** A tracked `LOCAL-TEST-LAB` manifest fixture points both tiers at the pilot GGUF; `pilot-dev-origin.mjs` serves that manifest, the GGUF and the seed on loopback so a plain `npm run dev` can be pointed at it with `?r2=<loopback origin>` (URL overrides are loopback-only); Playwright covers boot, tier switch, `[]`, `abstain`, `Abort`, and Eyes sync.

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/components/brain/{BrainActivationCard.tsx,ModelSwitchControl.tsx,MobileGuardPanel.tsx}` | `apps/web` | `tracked` | Lazy *Give me brain* boot, *Silly Brain* <-> *Brain Plus* switch (OPFS GC), Mobile Guard & Crash-Sentinel UI. | `QG1`, `QG2-F` |
| `D2` | `apps/web/src/state/brainStore.ts` | `apps/web` | `tracked` | Brain worker lifecycle state, active tier (`silly` \| `plus`), `AbortController`, turn-to-Eyes/Guided sync. | `QG1`, `QG2-F` |
| `D3` | `apps/web/src/engine/workerBreederEngine.ts` (`askNaturalLanguage`) | `apps/web` | `tracked` | Stateless dual-call orchestrator (`Task A + GBNF -> IR -> abstain OR RelateDB -> K = 1 Task B`). | `QG1`, `QG2-F` |
| `D4` | `apps/web/src/components/brain/{BrainChatPanel.tsx,StreamingMessage.tsx,ExecutionTraceDrawer.tsx}` | `apps/web` | `tracked` | `rAF` AST-sanitized Markdown chat, `Abort`, instant static `abstain` card, live *DSL -> Cypher* trace. | `QG1`, `QG2-F` |
| `D5` | `tests/e2e/brain-local-e2e.spec.ts` | Root (`tests/e2e/`) | `tracked` | Playwright suite for tier switch, `[]`, `abstain`, turn overrides, `Abort`, and `SAFE_GUARD` on the pilot model. | `QG2-F`, `QG3` |
| `D6` | `infra/local-test-lab/fixtures/manifest.pilot.json` | `infra/local-test-lab` | `tracked` | Local manifest mapping `silly_brain` and `brain_plus` to the gitignored pilot GGUF with matching `contract_version`. | `QG2-F` |
| `D7` | `infra/local-test-lab/pilot-dev-origin.mjs` | `infra/local-test-lab` | `tracked` | Dev-only loopback origin serving the pilot manifest, GGUF and seed (Range, CORS, CORP) plus the `?r2=<origin>` override for manual Brain testing. Never referenced by production config. | `QG1` |

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2` | Component & state tests for Mobile Guard, Sentinel & switch GC | `npm run test -w apps/web -- src/components/brain src/state/brainStore` | Verifies lazy load (0 MB fetched before click), `SAFE_GUARD` render, Sentinel block, and OPFS purge on switch. |
| `D3` | Unit tests for orchestration & `abstain` short-circuit | `npm run test -w apps/web -- src/engine` | Asserts `disablePromptCache: true`, `enable_thinking=False`, 0 DB/Task B calls on `abstain`, and `shown: 0 \| 1` on Task B. |
| `D4` | Streaming sanitizer & trace rendering tests | `npm run test -w apps/web -- src/components/brain` | Rejects raw HTML injection in the Markdown stream; renders `dslText`, `cypherQuery`, and `"Turn override"` badges accurately. |
| `D5`, `D6` | Full browser E2E on `LOCAL-TEST-LAB` with the pilot manifest | `npx playwright test tests/e2e/brain-local-e2e.spec.ts` | Validates cold boot, tier switch contrast, `[]` honesty, `abstain`, `Abort` mid-stream, and Eyes/Guided sync. |
| `D7` | Manual pilot smoke via the dev origin | `node infra/local-test-lab/pilot-dev-origin.mjs` + `npm run dev` + open `/?r2=http://127.0.0.1:4174` | Serves the pilot manifest/GGUF/seed on loopback; CPU-B boots the pilot and a typed question returns a Brain turn without any production URL. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Stateless Inference & Decoupling Boundary Gate:**
  - **Covers:** `D1`–`D4`, `D7`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web` + static import audit on `apps/web/src/components/brain/` + `node --check infra/local-test-lab/pilot-dev-origin.mjs`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero direct `wllama`/`@relate/*` imports inside React components; `disablePromptCache: true` and `enable_thinking=False` enforced on every LLM call.
- **`QG2-F` · Milestone 2a Functional Gate (pilot model, budget deferred):**
  - **Covers:** `D1`–`D6`
  - **Command / Procedure:** `tests/e2e/brain-local-e2e.spec.ts` against the real RelateDB seed and the `D6` pilot manifest.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; cold Brain load succeeds, turn overrides sync into Eyes/Guided on every turn, `SessionSettings` stay unmutated, `abstain` issues zero DB/LLM-Task-B calls, and `SAFE_GUARD` blocks auto-download. **Latency/RAM budget thresholds belong to `B09b` `QG2`.**
- **`QG3` · Safety & Repo Hygiene Gate:**
  - **Covers:** `D1`, `D3`, `D5`
  - **Command / Procedure:** `SAFE_GUARD`, `CONTRACT_VERSION_MISMATCH`, and `R2_UNREACHABLE` Playwright scenarios + `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `SAFE_GUARD` keeps Eyes + Guided 100% playable; the pilot GGUF is not tracked or uploaded; `npm run check:all` exits `0`.

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D7` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git; pilot GGUF stays gitignored).
- [ ] All Section 4.1 checks and blocking gates `QG1`–`QG3` pass with exit code `0`, certifying Milestone 2a (Brain playable end-to-end on the authorized pilot substitute).
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (lazy download, stateless `disablePromptCache`/`enable_thinking=False`, `abstain` short-circuit, `K = 1`, immutable `SessionSettings`, `SAFE_GUARD`, pilot containment).
- [ ] `step-b09b-ui-brain-promotion` remains explicitly open for production GGUFs and the Chrome budget gate.
- [ ] Handover ready to unblock `step-b09b-ui-brain-promotion`, `step-b10-voice-tts`, `step-b11-ears-stt`, and `step-b12-qa-cross-device`.
