---
id: "domain-eval-and-cli"
title: "Domain · Model Eval Harness, Go/No-Go Promotion & Headless CLI"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-schema-gen9-relate"
      relation: "executes_against"
    - target: "domain-dsl-and-contracts"
      relation: "validates_against"
    - target: "domain-solver-ranking"
      relation: "evaluates"
    - target: "domain-ml-training-gguf"
      relation: "gates_outputs_of"
    - target: "domain-infra-wasm-r2"
      relation: "authorizes_publish_to"
  produces_for:
    - "step-b05-eval-cli"
    - "step-b07b-r2-publish"
    - "step-b12-qa-cross-device"
    - "step-b13-submission-release"
elevator_pitch: >
  Specifies PokéBreeder's automated model evaluation harness (tools/eval), 250-case hostile
  Golden Eval Set, 13-metric Go/No-Go promotion gates, and headless Node/TypeScript CLI
  (apps/cli). Running packages/core directly against the persistent data/pokedex.rl store via
  local llama-server—paired with a 20-case Playwright wllama browser parity gate—it benchmarks
  Silly Brain against fine-tuned Smart Brain builds (Q4_K_M, optional Q4_K_S, conditional iOS
  Q3_K_M) using deterministic catalog checks and a cross-family gemma4 judge. The same headless
  runtime lets hackathon judges inspect RelateDB and verify full breeding-chain parity with the
  web app in under five minutes.
---

# Domain · Model Eval Harness, Go/No-Go Promotion & Headless CLI

## 1. Scope & Normative Invariants

This document is the frozen specification (`B5`) governing the automated model evaluation harness (`tools/eval`), the fixed 250-case hostile Golden Eval Set (`contracts/golden-eval.jsonl`), the 13-metric Go/No-Go promotion contract (`contracts/schemas/eval-report.schema.json`), and the Phase 1 Headless CLI (`apps/cli`).

### Non-Negotiable Invariants
1. **Zero Logic Drift Across Node and Browser:** Both `tools/eval` and `apps/cli` run in Node/TypeScript (`npm` native, Node >= 22) importing `packages/core` and `packages/relate-node` (`@relate/relate` over `data/pokedex.rl`) directly—reusing the exact same DSL parser, fuzzy matcher, read-only Cypher compiler, `CORE.3-R` solver/ranking, and `BrainTop1Payload` (`K = 1`) serializer as `apps/web`.
2. **1:1 Stateless Inference Parity (`llama-server` <-> `wllama v4.0`):** All benchmark and CLI completions execute with `temperature = 0`, `cache_prompt = false` (matching `wllama` `disablePromptCache: true`), `enable_thinking = false`, KV cache `q8_0` (or `f16`), exact `contracts/prompts.json` system prompts (`tasks.dsl.system_prompt` / `tasks.prose.system_prompt`), and raw `contracts/dsl.gbnf` attached per-request strictly to Task A (no GBNF on Task B).
3. **Strict Golden Eval Isolation & Anti-Bias Authoring:** `contracts/golden-eval.jsonl` (canonical path) is **100% human-authored** (never paraphrased by `deepseek-v4.1-flash` or `gpt-oss:120b`), with `gold_ir`, `expected_status`, `expected_total_solutions`, and `expected_top1_signature` computed deterministically via `packages/core` on `data/pokedex.rl`. Enforce `100%` `user_query` text disjointness (exact + near-duplicate) against `train`/`val`, plus a **~35%–40% unseen entity-pair holdout** (`(target, move)`, `(from, to)`, `(egg_group_a, egg_group_b)` absent from `train.jsonl`), aligned with `domain-synthetic-apigen`. It is never tuned to hide candidate failures. Authoring (`B05 Phase A`) executes immediately after `B01 + B02` (prior to `B03b synth:full` / `B04b` full training) so `B03b` enforces hard disjointness before RunPod GPU spend.
4. **Blocking Promotion Gate to R2:** `scripts/r2-publish.mjs` must reject production `manifest.json` promotion unless `eval-report.json` validates against `contracts/schemas/eval-report.schema.json`, shares the exact `contract_version` and `dsl_gbnf_sha256` of `training-report.json` and `contracts/prompts.json`, and `evaluations[]` entry for `model_role === "brain_plus" && quant === "Q4_K_M"` has `gate_decision.promotable_to_r2 === true` (`status` in `["GO", "CONDITIONAL_GO", "WAIVED_GO", "HACKATHON_GO"]`, where `WAIVED_GO` additionally requires `human_waiver: true` and all hard safety gates passing, and `HACKATHON_GO` follows the amended §3.3 hackathon-release rule with its deficits permanently recorded).
5. **Independent iOS `Q3_K_M` Gate:** `Q3_K_M` is never auto-promoted alongside `Q4_K_M`; `eval-report.schema.json` programmatically requires `ios_device_qa_verified === true` before `Q3_K_M` can set `promotable_to_r2: true`. Otherwise it stays `null` in R2 `manifest.json` (tested prior to promotion in `B12` `QA-05` via explicit `?q3_preview=1` staging opt-in in `DiagHarness.tsx`).
6. **Zero-Friction Judge Reproducibility (`QA-04`):** From a fresh `git clone`, `apps/cli` must reach a verified query result on `data/pokedex.rl` in **< 5 minutes** following `README.md` alone, producing identical donors, chains, and `[]` results as the production Web App.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 Evaluated Model Candidates

| `model_role` | Quantization | Role & Promotion Status |
| :--- | :---: | :--- |
| **`silly_brain`** | `Q4_K_M` | Base `Qwen/Qwen3.5-0.8B` with production prompts + `contracts/dsl.gbnf` (`BASELINE_ONLY`). |
| **`brain_plus`** | `Q4_K_M` | Primary Desktop fine-tune target (mandatory Go/No-Go gate). |
| **`brain_plus`** | `Q4_K_S` | Optional compact 4-bit candidate (~508 MB); eligible if within $\le 1.5$ pp of `Q4_K_M` and passing all safety gates. |
| **`brain_plus`** | `Q3_K_M` | Experimental iOS candidate (~465–476 MB); strictly conditional on B5 `Q3_K_M` thresholds **and** physical iPhone `QA-05` verification. |

### 2.2 Golden Eval Set Specification (`contracts/golden-eval.jsonl` — 250 Hostile Cases)

| Category (`category` enum) | Count | Share | Mandatory Adversarial Coverage |
| :--- | :---: | :---: | :--- |
| **1. Direct queries (`direct`)** | 40 | 16% | 0–1 simple constraint across `breeding_plan`, `evolution_path`, `egg_bridge`; detects *Field Spuriousness*. |
| **2. Multi-constraint & negations (`multi_constraint`)** | 55 | 22% | Combined `forbid_trade`, `forbid_evo_items`, `excludedFamilies`, Mirror Herb / Ditto overrides, HA + Nature combos, Settings override tests. |
| **3. Colloquial phrasing & slang (`colloquial_slang`)** | 40 | 16% | *"DDance"*, *"picnic pass"*, *"no trade evo"*, *"Alolan Vulpix"*, *"Paldean Wooper"*, *"Female Indeedee"*, mild typos exercising TS fuzzy matching. |
| **4. Impossible constraints (`impossible_empty`)** | 35 | 14% | Over-constrained routes and impossible bridges (`no-eggs` / `ditto`) where gold solver returns `status: "empty"` (`[]`) with zero relaxation. |
| **5. Out-of-scope abstentions (`out_of_scope_abstain`)** | 35 | 14% | ~18 **near-boundary** (IVs, EVs, Destiny Knot, Power Items, base stats, damage calc, VGC, Megas/pre-Gen 9) + ~17 **hard out-of-scope** (lore, anime, general chat). |
| **6. Hard Gen 9 topologies (`multi_hop_hard`)** | 25 | 10% | 2–3 hop chains, Baby Pokémon unlocks (`pichu`, `riolu`, `munchlax`), `pichu -> volt-tackle` (`light-ball`, `mirrorHerbTransferable=false`), mono-sex dimorphisms (`indeedee-*`, `meowstic-*`, `oinkologne-*`, `basculegion-*`), non-Paldea regional Everstone forms. |
| **7. In-domain utility (`in_domain_utility`)** | 20 | 8% | Hatch Boosters (`flame-body`, `magma-armor`, `steam-engine`), Nature stat lookup (`+Speed -SpAtk`), direct Egg Group checks. |
| **Total** | **250** | **100%** | Covers all 4 closed intents (`breeding_plan`, `evolution_path`, `egg_bridge`, `abstain`). |

**Per-Case Gold Record Fields:**
`id` (`^gold_[0-9]{3,}$`), `category`, `expected_intent`, `user_query`, `session_settings` (defaults unless testing an explicit Settings override), `gold_dsl`, `gold_ir`, `expected_status` (`"ok" | "empty" | "abstain"`), `expected_total_solutions`, `expected_top1_signature`, and `must_cite_notes` (e.g., `["hidden_ability", "everstone", "light_ball"]`).
* **`expected_top1_signature` deterministic format** (`computeTop1Signature(solveResponse)` in `packages/core`, stored in `contracts/golden-eval.jsonl` and validated by `golden-eval.schema.json`):
  * `status === "empty"` or `abstain`: `null`.
  * `breeding_plan` (Egg Move / Mirror Herb): `"bp:<targetSlug>:<moveSlug>:<donorBaseSlug>:h<hopCount>:<method>"` (`<method>` = `level-up|machine|tutor|light-ball|mirror-herb`).
  * `breeding_plan` (Hatch Booster): `"hb:<pokemonBaseSlug>:<abilitySlug>"`.
  * `breeding_plan` (Nature / Ability / Ditto / `partner:`): `"bn:<targetSlug>:<partnerSlug|none>:<nature|none>:<ability|none>"`.
  * `evolution_path`: `"ep:" + path.map(n => n.slug).join(">")`.
  * `egg_bridge`: `"eb:<min(groupA,groupB)>:<max(groupA,groupB)>:<bridgeBaseSlug>"`.
  * *Graph Result Equivalence* compares both deduplicated family-set equality and exact `expected_top1_signature` match.

### 2.3 Evaluation Report Schema (`contracts/schemas/eval-report.schema.json` — Draft 2020-12)

Top-level required properties (`additionalProperties: false`):
* **Provenance & Pinning:** `schema_version` (`semver`), `eval_id` (`^eval-[0-9]{8}T[0-9]{6}Z-[a-z0-9-]+$`), `created_at` (`date-time`), `git_sha` (`40-hex`), `contract_version` (`^dsl-v[0-9]+-[a-f0-9]{12}$`), `dsl_gbnf_sha256` (`64-hex`), `pokedex_rl_sha256` (`64-hex`).
* **`golden_set`:** `path` (`const: "contracts/golden-eval.jsonl"` — normalized from the earlier draft), `sha256`, `total_cases` (`>= 200`), `judge_model` (`const: "gemma4"`), and `inference_params` (`temperature: 0`, `cache_prompt: false`, `enable_thinking: false`, `kv_cache_type: "q8_0" | "f16"`).
* **`evaluations[]` (`ModelEvaluation`, `minItems: 1`):**
  * Identity: `model_role` (`"silly_brain" | "brain_plus"`), `quant` (`"Q4_K_M" | "Q4_K_S" | "Q3_K_M"`), `artifact_filename`, `artifact_sha256`, `training_run_id` (`^train-...$` or `null` for `silly_brain`).
  * `metrics`: all 18 numeric/object fields mapping directly to the 13 Go/No-Go gates (`gbnf_format_pass_rate`, `dsl_tokens_mean`, `dsl_tokens_p95`, `dsl_execution_success_rate`, `exact_intent_match`, `graph_result_equivalence`, `delta_vs_silly_brain_pp`, `constraint_negation_slot_f1`, `field_spuriousness_rate`, `empty_result_honesty_rate`, `abstention_precision`, `abstention_recall`, `prose_entity_hallucination_rate`, `prose_semantic_faithfulness`, `latency_e2e_p95_sec`, `latency_task_a_p95_sec`, `peak_ram_mb`, and `browser_wllama_parity: { executed, passed, cases_tested, ir_parity_rate, hangs }`).
  * `category_breakdown`: exactly **7 items** (one per Golden Eval category) with `case_count`, `graph_result_equivalence`, `prose_semantic_faithfulness` (`null` on `out_of_scope_abstain`), and `failed_case_ids[]`.
  * `gate_decision`: `status` (`"BASELINE_ONLY" | "GO" | "CONDITIONAL_GO" | "WAIVED_GO" | "HACKATHON_GO" | "NO_GO"`), `promotable_to_r2` (`boolean`), `human_waiver` (`boolean`, default `false`), `waiver_reason` (`string | null`), `ios_device_qa_verified` (`boolean`), `failed_thresholds[]`, `notes`.
  * Schema `allOf` invariants: `model_role === "silly_brain"` forces `training_run_id: null` and `gate_decision.status: "BASELINE_ONLY"`; `model_role === "brain_plus" && quant === "Q3_K_M" && promotable_to_r2 === true` forces `ios_device_qa_verified: true`; `status === "WAIVED_GO"` requires `human_waiver === true`, non-empty `waiver_reason`, `gbnf_format_pass_rate >= 0.99`, `prose_entity_hallucination_rate <= 0.02`, and `browser_wllama_parity.passed === true && browser_wllama_parity.hangs === 0` (permits `promotable_to_r2: true` for `Q4_K_M` only; never waives `Q3_K_M`'s physical iPhone `ios_device_qa_verified` requirement); `status === "HACKATHON_GO"` requires `human_waiver === true`, non-empty `waiver_reason`, `promotable_to_r2 === true`, **non-empty `failed_thresholds[]`** (the undercompliance is contract-preserved, never hidden), and `notes` of at least 20 chars documenting the accepted deficits.
  * `failed_cases_path` (`^docs/reports/[a-z0-9._-]+\.jsonl$`) and top-level `comparison_summary_path` (`^docs/reports/[a-z0-9._-]+\.md$`).

### 2.4 Output Artifacts & Git Policy Split

| Artifact | Path | Git Policy | Consumer / Purpose |
| :--- | :--- | :---: | :--- |
| Iterative run reports & traces | `artifacts/eval/eval-report-<model>-<quant>.json` | `gitignored` | Local tuning iterations before freeze. |
| Promoted final eval report | `docs/reports/eval-report-final.json` | `tracked` | Blocks `scripts/r2-publish.mjs`; audited in `B13-PRE` and judge review. |
| Side-by-side comparison table | `docs/reports/comparison-summary.md` | `tracked` | Direct comparison of *Silly Brain* vs. *Smart Brain* across all 13 metrics for `README.md` and Devpost. |
| Failure trace logs | `docs/reports/failures-<role>-<quant>.jsonl` | `tracked` | Reproducible per-case error audit linked from `eval-report.json`. |

### 2.5 Headless CLI Architecture (`apps/cli`)
* **Engine Layer:** Consumes `packages/core` + `packages/relate-node` (`@relate/relate` opening `data/pokedex.rl` directly) and shares the exact Node/TS `llama-server` HTTP `/completion` client used by `tools/eval`.
* **Execution Modes:**
  1. **Direct RelateDB / Cypher Inspection:** Runs read-only Cypher queries or deterministic `BreederQueryIR` plans directly against `data/pokedex.rl` with zero LLM required.
  2. **Full Headless BRAIN Loop:** Connects to a local/Docker `llama-server` (`--llama-url http://127.0.0.1:8080` or auto-managed child process) with `contracts/dsl.gbnf`, `cache_prompt: false`, and `enable_thinking=False` to execute `NL -> DSL -> RelateDB Solver -> BrainTop1Payload -> Prose` end-to-end.
* **Locked CLI Subcommands & Flags (`apps/cli`):**
  * Root package script: `npm run cli` -> `"npm run start -w apps/cli --"`.
  * Subcommands: `cypher "<query>"`, `solve --ir <json-or-file>`, `ask "<nl-prompt>"`, and `repl` (default interactive mode when no subcommand is passed).
  * Flags: `--llama-url http://127.0.0.1:8080` (falls back to auto-spawning/shutting down local `llama-server` on `PATH` for `ask`/`repl`), `--json` (outputs machine-readable `EngineTurnResult` JSON to stdout for `QA-04` parity diffing).
  * **Cross-Platform `< 2 min` `llama-server` Setup:** Document prebuilt install paths for Windows (prebuilt GitHub Release / `winget`), macOS (`brew install llama.cpp`), and Linux (prebuilt binary or Docker) in `apps/cli` and root `README.md` to protect the `< 5 min` fresh-clone ceiling of `QA-04`.
* **Locked `tools/eval` CLI Flags (`npm run eval:run` -> `npm run start -w tools/eval --`):**
  * `--models <path-to-models-config.json>` (or repeatable `--model role=<silly_brain|brain_plus>,quant=<Q4_K_M|Q4_K_S|Q3_K_M>,path=<gguf>,trainingRunId=<id|null>`)
  * `--llama-url <http://127.0.0.1:8080>` (optional; auto-spawns local `llama-server` when omitted)
  * `--golden <contracts/golden-eval.jsonl>` (default `contracts/golden-eval.jsonl`)
  * `--out <artifacts/eval/>` (default `artifacts/eval/`)
  * `--promote` (writes validated `docs/reports/eval-report-final.json`, `docs/reports/comparison-summary.md`, and `docs/reports/failures-<role>-<quant>.jsonl` only when `brain_plus` `Q4_K_M` passes Go/No-Go)
  * `models-config.json` shape:
    ```json
    {
      "models": [
        { "role": "silly_brain", "quant": "Q4_K_M", "path": "artifacts/models/qwen3.5-0.8b-base.q4_k_m.gguf", "trainingRunId": null },
        { "role": "brain_plus", "quant": "Q4_K_M", "path": "artifacts/models/pokebreeder-qwen3.5-0.8b-<contract_version>.q4_k_m.gguf", "trainingRunId": "train-..." }
      ]
    }
    ```
  * The `gemma4` judge uses the transport, retry policy and `{ verdict, reason_code, notes }` schema defined in `domain-synthetic-apigen` §3.3.

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Dual-Runner Architecture & Per-Case Evaluation Flow

1. **Primary Runner (`tools/eval` -> Local `llama-server`):** Loads each GGUF candidate once in RAM and executes all 250 Golden Eval cases sequentially:
   1. **Call 1 (Task A — `NL -> DSL`):** Send `[tasks.dsl.system_prompt, user_query]` with `contracts/dsl.gbnf`; record raw text, token count, latency, and parse validity.
   2. **Parse & Settings Merge (TS):** Execute `parseDsl()` + fuzzy matcher + overlay onto `case.session_settings` -> predicted `BreederQueryIR`.
   3. **`abstain` Short-Circuit:** If predicted `intent === "abstain"`, stop immediately (1 LLM call, 0 RelateDB calls, 0 Task B call) and score against `expected_intent === "abstain"`.
   4. **Compile & Solve on `data/pokedex.rl`:** Compile predicted `BreederQueryIR` to read-only Cypher, execute on `data/pokedex.rl`, run `CORE.3-R` deduplication + ranking -> predicted `SolveResponse` and `BrainTop1Payload` (`shown: 0 | 1`). Compare deduplicated set & ranked `Top-1` signature against gold solver output.
   5. **Call 2 (Task B — `BrainTop1Payload -> Prose`):** For valid in-domain solver executions, send `[tasks.prose.system_prompt, user_query + BrainTop1Payload]` with **no GBNF** (predicted payload for end-to-end fidelity; optional gold-payload pass for decoupled prose diagnostics).
   6. **Dual Prose Verification:**
      * **Deterministic Entity Hallucination Check (TS, $0 API):** Scan prose against `packages/core/src/generated/catalog.ts`; assert every mentioned Pokémon, Move, Ability, Nature, or Egg Group exists in `BrainTop1Payload` or `user_query`, and assert zero donor species/pairings appear on `status === "empty"`.
      * **Hostile Semantic Faithfulness Judge (`gemma4`, `PASS | FAIL + reason_code`):** Audit chain direction (`donor -> bridge -> target`), active constraints & `NOTES` accuracy (HA 60% rule, Everstone/Mints, Light Ball, hatch steps), honest `[]` reporting, concise length (~45–85 tokens), and *MEMORY* cue whenever `total_solutions > 1`.
   7. **Optional Non-GBNF Diagnostic Slice (Non-Gating):** Periodically run 50 Task A cases *without* GBNF to surface latent syntax drift masked by grammar enforcement.
2. **Mandatory Browser Parity Gate (Playwright + `wllama v4.0`):**
   * Run a **20-case critical subset** inside headless Chromium executing real `wllama v4.0` WASM + `contracts/dsl.gbnf` + `@relate/relate-wasm` OPFS seed at `temperature = 0`.
   * **Pass Criterion:** Zero GBNF hangs/crashes, zero `<think>` leakage, and **100% `BreederQueryIR` + solver-result parity** with `llama-server`.

### 3.2 13-Metric Go / No-Go Threshold Matrix

Thresholds below are target acceptance levels calibrated for a quantized `0.8B` model running client-side; latency ceilings assume target reference hardware (desktop i7+ / iPhone 15+) within the `< 30 s` end-to-end demo budget.

| # | Metric | Automated Computation | Go `Q4_K_M` (Desktop) | Go `Q3_K_M` (iOS) | Rationale |
| :-: | :--- | :--- | :---: | :---: | :--- |
| **1** | **GBNF / Format Pass Rate** | Deterministic parser under active GBNF (0 crashes/loops) | **$\ge 99\%$** | **$\ge 99\%$** | Zero runtime hangs permitted in WASM worker. |
| **2** | **DSL Token Efficiency** | Model tokenizer count on Task A output | **Mean $\le 35$ / p95 $\le 60$** | **Mean $\le 35$ / p95 $\le 60$** | Keeps WASM prefill/decode tight and predictable. |
| **3** | **DSL Execution Success Rate** | TS compiler + read-only Cypher + `.rl` solver (0 errors/timeouts) | **$\ge 98\%$** | **$\ge 96\%$** | Verifies clean entity resolution and read-only Cypher. |
| **4** | **Exact Intent Match** | 4-way closed intent accuracy (`breeding_plan`, `evolution_path`, `egg_bridge`, `abstain`) | **$\ge 96\%$** | **$\ge 93\%$** | Prevents misrouted pipelines and wasted DB/LLM calls. |
| **5** | **Graph Result Equivalence** *(Primary)* | Exact match on deduplicated solution set & ranked `Top-1` signature (predicted vs. gold DSL on `.rl`) | **$\ge 88\%$** *(and $\ge +25$ pp vs. Silly Brain)* | **$\ge 82\%$** *(max drop $\le 6$ pp vs. `Q4_K_M`)* | True end-to-end graph value; absorbs harmless equivalent phrasing. |
| **6** | **Constraint & Negation Slot F1** | Slot-level F1 across `forbid_trade`, `forbid_evo_items`, `allow_mirror_herb`, `allow_ditto`, `excludedFamilies`, ability, nature | **$\ge 93\%$** | **$\ge 89\%$** | Captures silent negation and override errors on `0.8B` models. |
| **7** | **Field Spuriousness Rate** | % of queries populating unrequested optional constraint slots | **$\le 3\%$** | **$\le 5\%$** | Prevents invented filters overriding Settings modal defaults. |
| **8** | **Empty-Result `[]` Honesty Rate** | Subset where gold result is `[]`: DSL keeps all constraints **AND** prose reports 0 valid routes with 0 invented donors | **$\ge 92\%$** | **$\ge 88\%$** | High-visibility demo trust metric; prevents parametric hallucinations. |
| **9** | **Abstention Precision / Recall** | Binary confusion matrix on in-scope vs. out-of-scope (incl. near-boundary IV/EV/damage) | **P $\ge 95\%$ / R $\ge 90\%$** | **P $\ge 92\%$ / R $\ge 86\%$** | High precision avoids rejecting legitimate breeding queries. |
| **10** | **Prose Entity Hallucination Rate** | Deterministic TS `catalog.ts` scan against `BrainTop1Payload` + `user_query` | **$\le 2\%$** | **$\le 4\%$** | Zero-cost ground-truth guard against fabricated species/moves. |
| **11** | **Prose Semantic Faithfulness** | `gemma4` Hostile Judge on chain direction, constraints/notes, `[]` honesty, `total_solutions` + *MEMORY* cue | **$\ge 92\%$** | **$\ge 87\%$** | Catches `donor <-> target` inversions missed by entity checks. |
| **12** | **End-to-End Latency (p95) & Stability** | `Task A + solver + Task B` wall clock (single-call `abstain` tracked separately); physical stability | **$\le 12\text{ s}$** *(Task A $\le 1.5\text{ s}$; RAM $< 1.75\text{ GB}$)* | **$\le 22\text{ s}$** *(0 Jetsam kills over 5 consecutive queries)* | Comfortably inside the 30 s demo ceiling; enforces mobile survival. |
| **13** | **Browser `wllama` Parity Gate** | 20-case Playwright WASM run (`temperature = 0`) vs. `llama-server` | **100% IR/solver parity; 0 hangs** | **100% IR/solver parity; 0 hangs** | Eliminates template/tokenizer/GBNF mismatch before R2 release. |

### 3.3 Promotion Decision Rules & Iteration Stop Rule
* **Primary *Smart Brain* (`Q4_K_M`):**
  * **`GO`:** Passes all 13 `Q4_K_M` thresholds and beats *Silly Brain* decisively ($\ge +25$ pp on *Graph Result Equivalence*, plus clear gains on `[]` Honesty and Prose Faithfulness).
  * **`CONDITIONAL_GO`:** Passes every hard safety/runtime gate (Format, Execution, Entity Hallucination, Latency, Browser Parity) and beats *Silly Brain* decisively, with at most **1 non-critical metric** (e.g., Abstention Recall or `gemma4` Prose Faithfulness) trailing target by $\le 2$ pp. Promotable immediately to protect the hackathon timeline, logging the gap for an optional targeted patch.
  * **`NO_GO`:** Fails any hard safety/runtime gate, drops below `86%` on *Graph Result Equivalence*, or exceeds `2%` Entity Hallucination. Blocks R2 promotion.
  * **`WAIVED_GO` (Hackathon Human Waiver):** Allowed only when two consecutive iterations improved *Graph Result Equivalence* by $< 1.5$ pp, the best checkpoint remains below the `GO`/`CONDITIONAL_GO` target, and it passes every hard safety/runtime gate (GBNF $\ge 99\%$, Entity Hallucination $\le 2\%$, `wllama` parity 100% with 0 hangs/crashes, and beats *Silly Brain*). The human lead may then authorize `status: "WAIVED_GO"`, `human_waiver: true`, `promotable_to_r2: true`, logging the exact metric delta in `docs/reports/eval-report-final.json`, `docs/reports/comparison-summary.md`, and `README.md`.
  * **`HACKATHON_GO` (Amended Hackathon Release, 2026-12-10):** A **separate, explicitly undercompliant release verdict** — distinct from `WAIVED_GO` and never a relaxation of the threshold numbers themselves. It exists for the hackathon cut-line only, when the *Plateau/Stop Rule* has been exhausted (no retraining window remains), the checkpoint **beats *Silly Brain* on *Graph Result Equivalence***, and the human lead formally accepts shipping a model whose hard safety/runtime thresholds (e.g., GBNF pass rate, DSL execution success) remain unmet. Requirements (enforced by `eval-report.schema.json` `allOf` and re-asserted by `scripts/r2-publish.mjs`): `human_waiver: true`; non-empty `waiver_reason` naming the human decision; **non-empty `failed_thresholds[]` preserving the exact failing metrics**; `notes` documenting the accepted deficits and the UI disclaimer obligation. Mandatory compensating controls that accompany every `HACKATHON_GO` release: (1) the model-load UI states that SILLY BRAIN "runs the unmodified base model" and "may hallucinate", and that BRAIN PLUS "is measurably better than SILLY BRAIN on the golden eval, but replies may still be incorrect" (copy SSOT: `apps/web/src/config/branding.ts`, wired by `B09b`; the *Smart Brain* tier renders these shipped strings); (2) the undercompliance is disclosed in `README.md`'s AI/transparency section (`B13`); (3) the decision is logged in `docs/reports/qa-execution-log.md`. `HACKATHON_GO` permits `promotable_to_r2: true` for `Q4_K_M` (and `Q4_K_S` under its own gate) only; `Q3_K_M`'s physical iPhone `ios_device_qa_verified` requirement is never waived.
* **Compact `Q4_K_S` (Optional):** Eligible if within $\le 1.5$ pp of `Q4_K_M` on *Graph Result Equivalence* and passing all `Q4_K_M` safety gates.
* **Experimental iOS `Q3_K_M` (Independent Gate):** Promotable **only if** it passes all `Q3_K_M` metrics ($\le 6$ pp drop vs. `Q4_K_M`, $\le 4\%$ entity hallucination) **AND** demonstrates empirical physical iPhone stability (`QA-05`: 0 Jetsam kills over 5 consecutive queries at **`n_ctx = 768`** [`768–1024`], `ios_device_qa_verified: true`). Otherwise withhold (`manifest.models.brain_plus.variants.q3_k_m = null`) and keep iOS on *Mobile Guard (`SAFE_GUARD`)* + *MEMORY* (with optional `Q4_K_M`/`Q4_K_S` opt-in on high-RAM devices).
* **Triage & Stop Rule (Hackathon Deadline Protection):**
  1. Fix template, contract, or parity bugs before generating extra synthetic data.
  2. Fix localized category deficits (e.g., negations, `[]`, near-boundary `abstain`) via a targeted ~500–1,000 row patch tranche in `tools/synth` (`B03b`) + RunPod re-train (`B04b`).
  3. **Hard Stop Rule:** If **two consecutive iterations** improve *Graph Result Equivalence* by **$< 1.5$ pp**, freeze model tuning immediately and promote the highest-scoring validated checkpoint so the final 18–24 hours stay dedicated to `B12` cross-device QA and `B13` submission. If that checkpoint still misses the `GO` target, promotion requires `WAIVED_GO` (hard safety gates mandatory); if even those fail, promotion stays `NO_GO` and the agent escalates to the human lead (fix the template/contract bug or release without *Smart Brain*).

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Prompt-Cache State Corruption in `llama-server`:** Leaving `cache_prompt: true` across sequential Golden Eval queries corrupts Qwen3.5 hybrid DeltaNet recurrent state and produces false divergences against stateless `wllama v4.0`. Guardrail: force `cache_prompt: false` in the HTTP client and assert `golden_set.inference_params.cache_prompt === false` in `eval-report.schema.json`.
* **Hidden Grammar-Masked Syntax Drift:** Strict GBNF decoding can push a degraded checkpoint onto syntactically valid but semantically wrong branches while keeping *GBNF Pass Rate* near 100%. Guardrail: track *Graph Result Equivalence*, *Constraint & Negation Slot F1*, and *Field Spuriousness Rate* as primary gates, complemented by the non-gating 50-case non-GBNF diagnostic slice.
* **Donor/Target Role Inversion Missed by Entity Scans:** Deterministic `catalog.ts` scanning catches invented species/moves at `$0` cost, but cannot detect swapped roles (e.g., advising female donor + male target). Guardrail: combine deterministic entity scanning (Metric #10) with cross-family `gemma4` semantic faithfulness auditing (Metric #11).
* **Stale Contract Promotion Across Pipeline Stages:** Promoting an `eval-report.json` generated against an older `dsl.gbnf` or `pokedex.rl` breaks browser execution. Guardrail: `scripts/r2-publish.mjs` cross-checks exact equality of `contract_version` and `dsl_gbnf_sha256` across `contracts/prompts.json`, `training-report.json`, and `eval-report.json`, and records `pokedex_rl_sha256`.
* **False `Q3_K_M` Promotion Without Physical iPhone Proof:** Passing desktop `llama-server` accuracy thresholds does not guarantee survival under iOS Safari Jetsam limits. Guardrail: `eval-report.schema.json` enforces `ios_device_qa_verified: true` whenever `quant === "Q3_K_M"` has `promotable_to_r2 === true`.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b05-eval-cli` (B05):** Authors `contracts/golden-eval.jsonl` (250 cases) in **Phase A**, immediately after `B01 + B02` and before `B03b synth:full`, so `B03b QG3` can enforce hard disjointness before RunPod GPU spend; then, in **Phase B**, implements `tools/eval` (native `llama-server` runner, deterministic checks, `gemma4` judge, 20-case Playwright `wllama` parity gate) and `apps/cli`, and produces `eval-report.json` + `comparison-summary.md`.
* **`step-b07b-r2-publish` (B07b):** Enforces `eval-report.json` Go/No-Go validation inside `scripts/r2-publish.mjs` before atomically promoting *Smart Brain* (and conditional `Q3_K_M`) in Cloudflare R2 `manifest.json`.
* **`step-b12-qa-cross-device` (B12):** Executes `QA-04` (fresh-clone Headless CLI parity check on 2 clean machines in `< 5 min`) and physical iPhone `QA-05` required to unlock `ios_device_qa_verified` for `Q3_K_M`.
* **`step-b13-submission-release` (B13):** Audits tracked `docs/reports/eval-report-final.json` and `docs/reports/comparison-summary.md`, embeds benchmark comparisons in `README.md` / Devpost, and verifies reproducible CLI execution during `B13-PRE`.