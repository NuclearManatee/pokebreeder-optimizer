---
id: "step-b05-eval-cli"
title: "B05 · Model Eval Harness, Go/No-Go Gates & Headless CLI"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b04b-training-full"
    - "step-b07a2-infra-brain"
  references_domains:
    - "domain-eval-and-cli"
    - "domain-dsl-and-contracts"
    - "domain-solver-ranking"
    - "domain-ml-training-gguf"
    - "domain-schema-gen9-relate"
  produces_for:
    - "step-b07b-r2-publish"
    - "step-b12-qa-cross-device"
    - "step-b13-submission-release"
elevator_pitch: >
  Builds PokéBreeder's 250-case hostile Golden Eval Set, 13-metric automated evaluation harness
  (tools/eval), 20-case Playwright wllama browser parity gate, and headless Node/TypeScript CLI
  (apps/cli). Executing packages/core directly against the persistent data/pokedex.rl store via
  stateless llama-server and a cross-family gemma4 judge, B05 benchmarks Silly Brain against
  fine-tuned Smart Brain builds (Q4_K_M, optional Q4_K_S, conditional iOS Q3_K_M) and emits
  schema-validated Go/No-Go reports blocking Cloudflare R2 promotion. The same headless CLI lets
  hackathon judges inspect RelateDB and verify web-app parity from a fresh clone in under five
  minutes.
---

# B05 · Model Eval Harness, Go/No-Go Gates & Headless CLI

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Golden Eval, 13-metric Go/No-Go & Headless CLI spec | `Domain Spec` | `domain-eval-and-cli` (`docs/domains/eval-and-cli.md` §§1–4) | Read §§1–4; confirm 7 eval categories, 13 thresholds, `wllama` parity gate, and Stop Rule. |
| `I2` | SSOT grammar, prompts & eval-report JSON Schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/schemas/eval-report.schema.json`) | Verify `npm run contracts:check` exits `0`; lock `contract_version` and `dsl_gbnf_sha256`. |
| `I3` | `CORE.3-R` solver ranking & `BrainTop1Payload` (`K = 1`) rules | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§2–3) | Confirm exact `SolveResponse` equivalence and `shown: 0 \| 1` payload serialization. |
| `I4` | Persistent RelateDB store, Node runner & entity catalog | `Artifact` | `step-b01-etl-relate` (`data/pokedex.rl`, `packages/relate-node`, `packages/core/src/generated/catalog.ts`) | Verify `npm run etl:validate` (`F0.4`) passes and record `pokedex_rl_sha256`. |
| `I5` | Isomorphic core DSL parser, Cypher compiler & solver | `Artifact` | `step-b02-core-dsl-solver` (`packages/core`) | Verify `npm run test -w packages/core` passes with exit code `0`. |
| `I6` | Exported GGUF weights & canonical training provenance | `Artifact` | `step-b04b-training-full` (`artifacts/models/*.gguf`, tracked `docs/reports/training-report-final.json`) + base `Qwen/Qwen3.5-0.8B` (`Q4_K_M`) | Verify `docs/reports/training-report-final.json` validates against `training-report.schema.json` and shares `contract_version`. |
| `I7` | Local `llama-server` binary & `gemma4` Ollama Cloud API key | `Env/Tool` | Host `llama-server` (`llama.cpp`) + `OLLAMA_API_KEY` in `.env.local` (`docs/asset/HUMAN-SETUP.md` §§2, 5) | Confirm `llama-server` accepts per-request `grammar` on `POST /completion` (Task A only, never global `--grammar-file`) and `cache_prompt: false`. |
| `I8` | Browser WASM workers & OPFS harness (for `QG3` parity) | `Artifact` | `step-b07a2-infra-brain` (`apps/web/src/infra/workers/{wllama,relate}.worker.ts`) | Required for `B05 QG3` (`tools/eval/wllama-parity.spec.ts`); Phase A (`D1` Golden Eval) and Phase B CLI/`llama-server` eval (`QG1`–`QG2`) do not wait on `B07a1`/`B07a2`. |

---

**Transitive/optional inputs:** `domain-ml-training-gguf` and `domain-schema-gen9-relate` are normative context reached through `I4`/`I6`; no separate artifact.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Authoring the fixed 250-case `contracts/golden-eval.jsonl`, implementing `tools/eval` (native `llama-server` stateless runner, deterministic `catalog.ts` & solver equivalence scorers, `gemma4` hostile judge, 20-case Playwright `wllama v4.0` parity test, report generator), implementing `apps/cli` (headless RelateDB + `llama-server` runner), executing `Silly Brain` vs. `Smart Brain` (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`) benchmarks, and promoting `docs/reports/eval-report-final.json` + `docs/reports/comparison-summary.md`.
- **Out of Scope (Non-Goals):** Modifying `contracts/dsl.gbnf` or `packages/core` solver rules (`B02`), modifying synthetic training splits (`B03a`/`B03b`), running RunPod training (`B04a`/`B04b`), or uploading production weights to R2 (`B07b`).
- **Hard Invariants:**
  - **Zero Logic Drift (`domain-eval-and-cli` §1):** Both `tools/eval` and `apps/cli` run in Node/TypeScript (`npm` native, Node >= 22) importing `packages/core` and `packages/relate-node` directly over `data/pokedex.rl`.
  - **1:1 Stateless Inference Parity (`llama-server` <-> `wllama v4.0`):** Force `temperature = 0`, `cache_prompt = false` (`disablePromptCache: true`), `enable_thinking = false`, KV cache `q8_0`, byte-identical `contracts/prompts.json` system prompts, and `contracts/dsl.gbnf` on Task A only (zero GBNF on Task B).
  - **Strict Golden Eval Isolation:** `contracts/golden-eval.jsonl` (250 cases) is disjoint from `artifacts/datasets/*` (`train`/`val`) and `imatrix-calib.txt`, and is never tuned to mask candidate failures.
  - **Blocking R2 Promotion & Independent iOS Gate:** `promotable_to_r2: true` requires `eval-report.schema.json` validity and matching `contract_version` / `dsl_gbnf_sha256`; `Q3_K_M` cannot set `promotable_to_r2: true` unless `ios_device_qa_verified === true` (`B12` `QA-05`).
  - **Hackathon Plateau Stop Rule (`domain-eval-and-cli` §3.3):** If two consecutive fine-tuning iterations improve *Graph Result Equivalence* by `< 1.5` percentage points, freeze model tuning immediately and promote the best validated checkpoint.

### 2.2 Architecture, Data Flow & Integration Notes

`B05` validates model quality and delivers the judge-facing headless CLI across four components (`I1..I8 -> D1..D6`) in two phases: **Phase A** authors `D1` (`contracts/golden-eval.jsonl`) right after `B01 + B02`, before `B03b synth:full`, so `B03b QG3` can enforce hard disjointness before RunPod full GPU spend (a lightweight authoring helper in `tools/eval` validates each human-entered prompt/DSL live against `data/pokedex.rl`); **Phase B** (`D2`–`D6`: `tools/eval`, `apps/cli`, benchmarks & promotion reports) runs after `B04b` emits the final GGUFs and `docs/reports/training-report-final.json`:

1. **Hostile Golden Eval Set (`D1` — `contracts/golden-eval.jsonl`):**
   - 250 **human-authored**, human-audited cases (zero teacher paraphrasing) stratified across all 7 categories and 4 closed intents (`domain-eval-and-cli` §2.2), storing `gold_dsl`, `gold_ir`, `session_settings`, `expected_status` (`ok | empty | abstain`), `expected_total_solutions`, `expected_top1_signature`, and `must_cite_notes`.
   - Verified `100%` `user_query` text disjointness (exact + near-duplicate) and ~35%–40% unseen entity-pair holdout against `tools/synth` splits and `imatrix-calib.txt`.
2. **Dual-Runner Evaluation Harness (`D2`, `D3` — `tools/eval`):**
   - **Primary `llama-server` Runner (`D2`):** Evaluates `silly_brain` (`Q4_K_M` base) and `brain_plus` (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`) sequentially across all 250 cases (`domain-eval-and-cli` §3.1): Task A (`NL -> DSL`) -> `parseDsl()` + Settings merge -> `abstain` short-circuit (1 LLM call, 0 DB/Task B calls) or read-only Cypher + `CORE.3-R` solver on `data/pokedex.rl` -> Task B (`BrainTop1Payload -> Prose`) -> deterministic TS `catalog.ts` entity-hallucination scan + cross-family `gemma4` semantic faithfulness judge.
   - **Browser `wllama v4.0` Parity Gate (`D3` — `tools/eval/wllama-parity.spec.ts`):** Executes a 20-case critical subset in headless Chromium running real `wllama v4.0` WASM + `contracts/dsl.gbnf` + `@relate/relate-wasm` OPFS seed at `temperature = 0`, asserting 100% `BreederQueryIR` + solver-result parity with `llama-server` and zero hangs or `<think>` leakage.
3. **Headless Judge CLI (`D4` — `apps/cli`):**
   - Exposes both direct RelateDB inspection (read-only Cypher or structured `BreederQueryIR` plans on `data/pokedex.rl` with zero LLM required) and full end-to-end NL inference via local/Docker `llama-server` (`--llama-url`), with cross-platform `< 2 min` `llama-server` setup (`Windows`/`macOS`/`Linux`) so judges reach a verified result from `git clone` in `< 5 minutes` (`QA-04`).
4. **Report Promotion & Failure Trace Audit (`D5`, `D6`):**
   - Iterative runs write to gitignored `artifacts/eval/`; the promoted run writes tracked `docs/reports/eval-report-final.json`, `docs/reports/comparison-summary.md` (*Silly Brain* vs. *Smart Brain* across all 13 metrics), and `docs/reports/failures-<role>-<quant>.jsonl` (`D6`), unlocking `scripts/r2-publish.mjs` in `B07b`.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `contracts/golden-eval.jsonl` | Root (`contracts/`) | `tracked` | **Human-Operated authoring:** the human writes the 250 raw `user_query` prompts and `gold_dsl`; the agent runs a deterministic Node script over `packages/core` + `data/pokedex.rl` to populate `gold_ir`, `expected_status`, `expected_total_solutions`, `expected_top1_signature`, and verify disjointness (`domain-eval-and-cli` §2.2). 200–250 cases are accepted by schema (`>= 200`); 250 is the target. | `QG1`, `QG2` |
| `D2` | `tools/eval/src/*` (`llama-client.ts`, `scorer-deterministic.ts`, `judge-gemma4.ts`, `report-builder.ts`, `cli.ts`) | `tools/eval` | `tracked` | 13-metric evaluation harness wired to `npm run eval:run` + `eval-report.schema.json` validator. | `QG1`, `QG2` |
| `D3` | `tools/eval/wllama-parity.spec.ts` | `tools/eval` | `tracked` | 20-case Playwright + `wllama v4.0` + `@relate/relate-wasm` OPFS parity & zero-hang gate (Metric #13). | `QG3` |
| `D4` | `apps/cli/src/*` (`index.ts`, `direct-query.ts`, `brain-loop.ts`, `cli.test.ts`) | `apps/cli` | `tracked` | Headless Node/TS CLI (`npm run cli`) over `data/pokedex.rl` + optional `llama-server` (`< 5 min` judge setup). | `QG1` |
| `D5` | `artifacts/eval/eval-report-<model>-<quant>.json` | `tools/eval` (`artifacts/`) | `gitignored` | Iterative local evaluation outputs prior to final freeze. | `QG2` |
| `D6` | `docs/reports/eval-report-final.json`, `docs/reports/comparison-summary.md`, `docs/reports/failures-<role>-<quant>.jsonl` | Root (`docs/reports/`) | `tracked` | Promoted Go/No-Go report, *Silly Brain* vs. *Smart Brain* comparison table, and failure traces for R2 & Devpost. | `QG2`, `QG4` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Golden set schema, count & disjointness check | `npm run test -w tools/eval -- golden-set` | 200–250 human-authored cases (250 target) across 7 categories; `100%` text disjointness + ~35%–40% unseen-pair holdout vs. `train`/`val`/`imatrix`. |
| `D2` | Scorer & schema unit tests | `npm run test -w tools/eval && npm run typecheck` | Deterministic scorers verify entity hallucination, slot F1, `[]` honesty, and `eval-report.schema.json`. |
| `D3` | Browser `wllama` parity run | `npx playwright test tools/eval/wllama-parity.spec.ts` | 20/20 cases match `llama-server` `BreederQueryIR` + solver outputs; 0 hangs/traps; 0 `<think>` leaks. |
| `D4` | Headless CLI direct & `llama-server` tests | `npm run test -w apps/cli` | Runs direct `.rl` Cypher/IR queries and full `llama-server` NL queries (`[]`, `abstain`, multi-hop) cleanly. |
| `D5`, `D6` | Report schema & cross-artifact pinning check | `ajv validate -s contracts/schemas/eval-report.schema.json -d docs/reports/eval-report-final.json` | Exit `0`; `contract_version`, `dsl_gbnf_sha256`, `pokedex_rl_sha256`, and `training_run_id` match upstream SSOT. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Headless CLI & Deterministic Eval Unit Gate:**
  - **Covers:** `D1`, `D2`, `D4`
  - **Command / Procedure:** `npm run test -w tools/eval && npm run test -w apps/cli && npm run typecheck`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `apps/cli` resolves direct queries on `data/pokedex.rl` in `< 5 min` (with cross-platform `< 2 min` `llama-server` setup) and enforces `cache_prompt: false` + `enable_thinking: false`. Timings are measured on the author's primary Desktop reference machine (`>= 8 GB RAM`, broadband/fiber) via Playwright/Chrome DevTools timestamps or a wall-clock timer, with hardware specs and observed timings recorded in `docs/reports/qa-execution-log.md`.
- **`QG2` · 250-Case Golden Eval & 13-Metric Go/No-Go Promotion Gate:**
  - **Covers:** `D1`, `D2`, `D5`, `D6`
  - **Command / Procedure:** `npm run eval:run` across `silly_brain` (`Q4_K_M` baseline) and `brain_plus` (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`) against `contracts/golden-eval.jsonl` (`domain-eval-and-cli` §3.2–§3.3).
  - **Blocking Threshold (Pass/Fail):** `brain_plus` (`Q4_K_M`) achieves `GO`, `CONDITIONAL_GO`, or `WAIVED_GO` with `promotable_to_r2 === true`; **all 13 metrics in `domain-eval-and-cli` §3.2 are enforced** (key examples: *Graph Result Equivalence* $\ge 88\%$ and $\ge +25$ pp over *Silly Brain*, *GBNF Pass* $\ge 99\%$, *Empty `[]` Honesty* $\ge 92\%$, *Entity Hallucination* $\le 2\%$, *Prose Faithfulness* $\ge 92\%$). `WAIVED_GO` requires `human_waiver: true` and the non-waivable hard safety gates (`domain-eval-and-cli` §3.3). `Q3_K_M` stays `promotable_to_r2: false` until `B12` `QA-05` physical iPhone verification.
- **`QG3` · 20-Case Browser `wllama v4.0` Parity Gate (Metric #13):**
  - **Covers:** `D3`, `D6`
  - **Command / Procedure:** Execute `tools/eval/wllama-parity.spec.ts` in headless Chromium against promoted `brain_plus` (`Q4_K_M`), using `B07a2`'s real `wllama.worker.ts` + `B07a1`'s `relate.worker.ts`.
  - **Blocking Threshold (Pass/Fail):** `100%` `BreederQueryIR` + solver-result parity between `wllama v4.0` and `llama-server` at `temperature = 0`, `0` GBNF hangs/crashes, `0` `<think>` leakage.
- **`QG4` · Report Promotion & Repo Hygiene Gate:**
  - **Covers:** `D1`, `D6`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `docs/reports/eval-report-final.json`, `docs/reports/comparison-summary.md`, and `failures-*.jsonl` tracked cleanly while `artifacts/eval/*` stays gitignored.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D6` created at their exact paths and workspace owners respecting `Git Policy` (`contracts/golden-eval.jsonl`, `tools/eval`, `apps/cli`, and `docs/reports/*-final*` tracked; `artifacts/eval/*` gitignored).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG4` pass with exit code `0`.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (zero logic drift over `packages/core` + `data/pokedex.rl`, stateless `cache_prompt: false` / `enable_thinking: false` parity, strict Golden Eval disjointness, independent `Q3_K_M` iOS gate, and Plateau Stop Rule respected).
- [ ] Handover ready (`docs/reports/eval-report-final.json` with `promotable_to_r2: true` and `apps/cli`) to unblock `step-b07b-r2-publish`, `step-b12-qa-cross-device`, and `step-b13-submission-release`.