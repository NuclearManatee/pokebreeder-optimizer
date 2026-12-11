---
id: "domain-synthetic-apigen"
title: "Domain · Synthetic Dataset Pipeline & 3-Stage APIGen Filtering"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-licensing-and-ip"
      relation: "constrained_by"
    - target: "domain-schema-gen9-relate"
      relation: "samples_from"
    - target: "domain-dsl-and-contracts"
      relation: "validates_against"
    - target: "domain-solver-ranking"
      relation: "grounds_prose_with"
    - target: "domain-ml-training-gguf"
      relation: "feeds"
  produces_for:
    - "step-b03a-synth-pilot"
    - "step-b03b-synth-full"
    - "step-b04a-training-pilot"
    - "step-b04b-training-full"
elevator_pitch: >
  Defines PokéBreeder's Program-First synthetic dataset pipeline and three-stage APIGen filtering
  contract (B3 + Patch B3.1) inside tools/synth. By sampling valid and intentionally impossible
  Gen 9 queries directly from data/pokedex.rl, executing them through the real TypeScript RelateDB
  solver, and paraphrasing them via a permissive multi-teacher mix (deepseek-v4.1-flash and
  gpt-oss:120b) audited by a cross-family gemma4 judge, it produces 11,200 stateless Task A/B
  training rows aligned 1:1 with wllama. Built-in UTC off-peak guards, grouped anti-leakage splits,
  and contract-hash pinning keep fine-tuning cost-controlled, compliant, and reproducible.
---

# Domain · Synthetic Dataset Pipeline & 3-Stage APIGen Filtering

## 1. Scope & Normative Invariants

This document is the frozen specification (`SYNTH.1` + `Patch B3.1`) governing synthetic dataset generation, multi-teacher routing, three-stage APIGen verification, off-peak cost protection, and the `TS -> Python` handoff boundary owned by `tools/synth` (Node/TypeScript).

### Non-Negotiable Invariants
1. **Zero Logic Drift (`tools/synth` in Node/TS):** `tools/synth` imports `packages/core` and `@relate/relate` directly to parse DSL, compile read-only Cypher, execute queries against `data/pokedex.rl`, and serialize `BrainTop1Payload`. No Python code participates in dataset sampling or verification.
2. **1:1 Stateless Alignment with `wllama`:** Because `wllama` executes two independent single-turn calls per in-domain turn (`disablePromptCache: true`) and short-circuits `abstain` to a static refusal pool, the dataset consists of two separate single-turn tasks (**Task A `dsl`** and **Task B `prose`**) rather than multi-turn `tool` transcripts.
3. **Permissive Open-Weight Provider Stack Only:** All API calls run over **Ollama Cloud API (Pro plan, single account, official API key, `concurrency <= 3`)** using `deepseek-v4.1-flash` (`MIT`), `gpt-oss:120b` (`Apache-2.0`), and cross-family judge `gemma4` (`Apache-2.0`). Models `glm-5.4` and `glm-5.3` are explicitly excluded.
4. **Override-Only DSL Emission:** Task A is trained to emit **only explicitly stated or negated constraints** as single-turn overrides over Settings modal defaults (`allow_mirror_herb=false`, `allow_ditto=true`, `forbid_trade=false`, `forbid_evo_items=false`), minimizing *Field Spuriousness*.
5. **Strict Contract & Prompt Pinning:** Every emitted JSONL record must validate against `contracts/schemas/dataset-row.schema.json`, carry the active `contract_version` (`dsl-v1-<12-hex>`), and contain a `messages[0].content` system prompt byte-identical to `contracts/prompts.json` (`tasks[task].system_prompt`).
6. **Zero Leakage Across Splits & Golden Eval:** `train`, `val`, and `test` are strictly partitioned by `split_group_key` synchronously across Task A and Task B. Enforce **100% `user_query` text disjointness** (exact + near-duplicate Jaccard/n-gram filter) against `contracts/golden-eval.jsonl`, plus a **~35%–40% unseen entity-pair holdout** (`(target, move)`, `(from, to)`, `(egg_group_a, egg_group_b)` absent from `train.jsonl`), while allowing iconic demo pairs (`Squirtle + Dragon Dance`, `Pichu + Volt Tackle`, `Alolan Vulpix`) in training under distinct paraphrased queries. `imatrix-calib.txt` is sampled exclusively from `train`. `contracts/golden-eval.jsonl` is pre-authored in `B05 Phase A` (after `B01 + B02`) and consumed strictly read-only by `tools/synth` during `B03b` full-dataset export and `QG3` verification.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 Multi-Task Stateless Streams

| Task | Prompt Structure | Intents Covered | Full Target | Pilot 5% | Balancing Purpose |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **Task A (`task: "dsl"`)** | `[sys_dsl, user_query] -> flat DSL string` | All 4 closed intents (`breeding_plan`, `evolution_path`, `egg_bridge`, `abstain`) | **8,000** | **400** | Full scenario coverage across entities, negations, slang, `[]`, and abstentions. |
| **Task B (`task: "prose"`)** | `[sys_prose, user_query + serialized BrainTop1Payload] -> concise English prose` (~45–85 tokens) | 3 solver intents only (`status: "ok"` with `shown = 1` and `status: "empty"` with `shown = 0`); **0 `abstain` rows** | **3,200** | **160** | Strategic subsampling keeps assistant loss roughly ~50/50 between DSL and prose while cutting redundant teacher/judge spend. |
| **Combined Output** | Aligned JSONL streams split 90% / 5% / 5% | Synchronized by `scenario_id` & `split_group_key` | **11,200** | **560** | Yields ~10,080 `train` / ~560 `val` / ~560 `test` full rows (504 / 28 / 28 pilot). |

### 2.2 Scenario Stratification & Teacher Allocation Mix (Task A)

The **5% Pilot Run** (`400` Task A + `160` Task B) runs **`100% deepseek-v4.1-flash`** to isolate prompt, GBNF, and micro-training diagnostics under a single generator variable. The **Full Run** (`8,000` Task A + `3,200` Task B) applies a weighted **`~85% deepseek-v4.1-flash` / `~15% gpt-oss:120b`** mix concentrated on high-lexical-variance categories to prevent single-teacher syntactic tics on `Qwen3.5-0.8B`:

| Category (Task A) | Share | Full Target | Pilot 5% | `deepseek-v4.1-flash` (Full) | `gpt-oss:120b` (Full) | Primary Training Objective |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **1. Direct queries (0–1 simple constraint)** | 22% | 1,760 | 88 | 90% (1,584) | 10% (176) | Clean entity extraction with minimal *Field Spuriousness*. |
| **2. Multi-constraint, negations & special items** | 28% | 2,240 | 112 | 85% (1,904) | 15% (336) | `forbid_trade`, `forbid_evo_items`, `excludedFamilies`, Mirror Herb, Ditto, Ability/HA + Nature overrides. |
| **3. Colloquial phrasing, slang & mild typos** | 16% | 1,280 | 64 | 75% (960) | 25% (320) | Player shorthand (*"DDance"*, *"picnic pass"*, *"no trade evo"*, regional aliases) aligned to TS fuzzy matcher. |
| **4. Impossible constraints / empty results (`[]`)** | 12% | 960 | 48 | 85% (816) | 15% (144) | Keep all constraints without relaxation in DSL; report empty result honestly in prose. |
| **5. Out-of-scope abstentions (`abstain`)** | 12% | 960 | 48 | 75% (720) | 25% (240) | 50% *near-boundary* (IV/EV, damage math, base stats, VGC, pre-Gen 9/Megas) + 50% *hard out-of-scope*. |
| **6. Multi-hop (2–3 hop), Baby Pokémon & regional Everstone** | 5% | 400 | 20 | 100% (400) | 0% (0) | Hard relational topologies prone to donor/bridge/target inversions or missing Everstone notes. |
| **7. In-domain utility & stylistic variety** | 5% | 400 | 20 | 100% (400) | 0% (0) | Lightweight utility queries (Hatch Boosters, Nature lookup, Egg Group checks) preserving natural Pokédex English. |
| **Total Task A** | **100%** | **8,000** | **400** | **~84.8% (6,784)** | **~15.2% (1,216)** | |

### 2.3 Closed Intent Distribution (Task A) & Task B Subsampling

| Closed Intent | Share | Full Task A | Pilot Task A |
| :--- | :---: | :---: | :---: |
| **`breeding_plan`** | 64% | 5,120 | 256 |
| **`evolution_path`** | 14% | 1,120 | 56 |
| **`egg_bridge`** | 10% | 800 | 40 |
| **`abstain`** | 12% | 960 | 48 |

| Task B (`prose`) Subset | Full Target | Pilot 5% | Inclusion Rule |
| :--- | :---: | :---: | :--- |
| **Empty results (`status: "empty"`, `shown = 0`)** | 960 | 48 | Include 100% of Category 4 scenarios to suppress hallucinated donors on `[]`. |
| **Multi-hop, Baby Pokémon & regional Everstone** | 400 | 20 | Include 100% of Category 6 scenarios to lock step ordering and role faithfulness. |
| **Stratified positive scenarios (`status: "ok"`, `shown = 1`)** | 1,840 | 92 | Stratified across `breeding_plan` (1-hop, Mirror Herb, Ditto, HA, Nature, Hatch Boosters; `total_solutions == 1` and `> 1`), `evolution_path`, and `egg_bridge`. |
| **`abstain` scenarios** | 0 | 0 | Bypassed at runtime by deterministic static refusal pool. |
| **Total Task B** | **3,200** | **160** | Full-run teacher mix: `~85% deepseek-v4.1-flash` (~2,720) / `~15% gpt-oss:120b` (~480). |

### 2.4 Boundary Files & JSONL Record Contract (`TS -> Python`)

`tools/synth` writes three split/calibration artifacts (plus `test.jsonl` for local evaluation) under `artifacts/datasets/{pilot,full}/` consumed read-only by RunPod (`ml/`):
* `train.jsonl` (~10,080 full / 504 pilot), `val.jsonl` (~560 / 28), `test.jsonl` (~560 / 28)
* `imatrix-calib.txt` (~250 full / 80 pilot representative Task A + Task B samples drawn **strictly from `train` only**)

```json
{
  "id": "scn_00412_dsl",
  "scenario_id": "scn_00412",
  "task": "dsl",
  "intent": "breeding_plan",
  "category": "multi_constraint",
  "teacher_model": "deepseek-v4.1-flash",
  "contract_version": "dsl-v1-<12-hex>",
  "messages": [
    { "role": "system", "content": "<exact content from contracts/prompts.json>" },
    { "role": "user", "content": "How do I breed Dragon Dance onto Squirtle without trade evolutions?" },
    { "role": "assistant", "content": "<flat DSL string>" }
  ]
}
```
*Note:* `"teacher_model"` (`"deepseek-v4.1-flash" | "gpt-oss:120b"`) is retained for split balancing and Stage 3 quality telemetry, and ignored by `ml/` training scripts. Every row must also satisfy `contracts/schemas/dataset-row.schema.json` (`additionalProperties: false`) with a `trace` (`TraceMeta`) object containing: `split_group_key` (for `partner:` grouped symmetrically as `(min(target, partner), max(target, partner))`; for `abstain` as `"abstain::<reason>::<id>"`), `style_register` (`"direct" | "gamer_slang" | "terse_terminal" | "uncertain_indirect" | "mild_typo"`), `apigen_judge_model: "gemma4"`, `apigen_verdict: "PASS"`, and on Task B `nonce` (`^[a-f0-9]{6}$`), `solver_status` (`"ok" | "empty"`), `total_solutions`, and `shown` (`1` for `"ok"`, `0` for `"empty"`).

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Program-First vs. Query-First Generation
1. **Program-First (In-Domain Intents: `breeding_plan`, `evolution_path`, `egg_bridge`):**
   * Deterministically sample valid `BreederQueryIR` + gold DSL strings directly from `data/pokedex.rl` (including deliberately impossible constraint bundles for Category 4).
   * Execute them in-process via `packages/core` + `@relate/relate` to produce verified `SolveResponse` and `BrainTop1Payload` at zero API cost.
   * Prompt the routed teacher (`deepseek-v4.1-flash` on pilot; §2.2 weighted `85/15` split on full run) to synthesize a natural English `user_query` using a rotated **style register matrix** (`direct`, `gamer_slang`, `terse_terminal`, `uncertain_indirect`, `mild_typo`).
   * For rows selected into Task B, prompt the routed teacher to synthesize concise English prose (**target 45–85 tokens**) grounded strictly in `BrainTop1Payload` (including a natural cue to open *MEMORY* whenever `total_solutions > 1`).
2. **Query-First (`abstain` — Category 5):**
   * Prompt the routed teacher (`100%` DeepSeek on pilot; `75/25` split with `gpt-oss:120b` on full run) to synthesize diverse *near-boundary* and *hard out-of-scope* English user prompts paired with gold `intent = abstain`.
3. **Deduplication & Dynamic Nonces:**
   * Strip exact duplicate `user_query` strings and apply per-category n-gram/Jaccard near-duplicate filtering in TypeScript.
   * Inject a fresh random 6-hex `nonce` into `<SOLVER_RESULT nonce="...">` on every Task B record so the fine-tuned model does not overfit to a fixed delimiter.
4. **Resumable Execution & Over-Generation:**
   * Expect roughly **~1.4×–1.6×** raw over-generation to meet clean quotas. Run with `p-limit` (`concurrency <= 3`), exponential backoff, and append-only JSONL checkpoints so interrupted runs resume cleanly.

### 3.2 Mandatory Off-Peak Runtime Guard (`deepseek-v4.1-flash`)
Because `deepseek-v4.1-flash` runs at off-peak pricing outside **Monday–Friday, 12:00–18:00 UTC** (weekends are always off-peak), `tools/synth` enforces a default runtime guard:
1. **Strict UTC Window with Safety Buffer:** Block **`Mon–Fri 11:50–18:05 UTC`** (10-minute pre-peak + 5-minute post-peak buffer). Compute exclusively via UTC clock (`getUTCDay()`, `getUTCHours()`, `getUTCMinutes()`); never read local host timezone.
2. **Dual Enforcement (Pre-Flight + Per-Task Dequeue):**
   * **Pre-Flight:** Refuse to launch a `deepseek-v4.1-flash` batch inside the blocked window.
   * **Per-Task Dequeue:** Re-evaluate UTC time before dequeuing every request. If `11:50 UTC` arrives mid-batch, stop enqueueing new DeepSeek calls, await completion of the `<= 3` in-flight calls, flush the append-only JSONL checkpoint, and exit cleanly with a dedicated exit code (or auto-pause until `18:05 UTC` when invoked with `--wait-offpeak`).
3. **Model-Scoped Blocking:** Applies **only to `deepseek-v4.1-flash`** (with an explicit disabled-by-default escape hatch `--allow-peak`). Requests to `gpt-oss:120b`, Stage 3 `gemma4`, and B5 eval remain unblocked during weekday peak hours.

### 3.3 Three-Stage APIGen Filtering Pipeline
Deterministic TypeScript gates run first so `gemma4` API budget is spent strictly on structurally and relationally valid candidates:

| Stage | Executor & Cost | Task A (`dsl`) Verification | Task B (`prose`) Verification |
| :--- | :--- | :--- | :--- |
| **Stage 1 · Format & Entity Checker** | Deterministic TS (`$0`) | Parses under `contracts/dsl.gbnf` and `parseDsl()`; all entities resolve in `catalog.ts`; zero out-of-schema flags or duplicate keys. | Non-empty text within soft word/char bounds; every catalog entity (Pokémon, Move, Ability, Nature, Egg Group) in prose exists in `BrainTop1Payload` or `user_query`; zero donor species/pairings introduced on `status == "empty"`. |
| **Stage 2 · Real Execution Checker** | Deterministic TS + `data/pokedex.rl` (`$0`) | Compiles gold DSL to read-only Cypher and runs `packages/core` solver; asserts `status == "ok"` for positive categories, `status == "empty"` for Category 4, and valid multi-hop/Baby/regional metadata for Category 6. | Confirms bound `BrainTop1Payload` matches deterministic solver output for the linked `scenario_id`. |
| **Stage 3 · Hostile Judge** | `gemma4` via Ollama Cloud (`PASS \| FAIL + reason_code`) | **Paraphrase ↔ Gold DSL Equivalence:** confirms `user_query` implies all and only the slots/constraints of the gold DSL (including negations and Mirror Herb/Ditto overrides) without ambiguity. | **Prose ↔ `BrainTop1Payload` Faithfulness:** confirms `donor -> bridge -> target` direction, accurate active constraints and `NOTES`, honest `[]` reporting with zero workaround inventions, concise tone, and *MEMORY* cue when `total_solutions > 1`. |

#### Ollama Cloud API & Stage 3 `gemma4` Judge Contract

* **Transport & Auth:** Use the official `ollama` JS/TS client or `POST https://ollama.com/api/chat` with `Authorization: Bearer ${process.env.OLLAMA_API_KEY}`, `stream: false`, `options: { temperature: 0 }` for judge calls, `format: <JSON Schema>` structured output, concurrency capped via `p-limit(3)`, and exponential backoff with jitter on HTTP `429` / `5xx` (max 5 retries before persisting a checkpoint and aborting the batch on fatal `401`/`403`/quota exhaustion).
* **Judge Structured Output Schema (shared with `B05` `tools/eval`):**
  ```json
  {
    "verdict": "PASS | FAIL",
    "reason_code": "OK | SLOT_MISMATCH | NEGATION_FLIP | SPURIOUS_CONSTRAINT | ROLE_INVERSION | EMPTY_HALLUCINATION | NOTE_OMISSION | FORMAT_OR_LENGTH",
    "notes": "Short <= 160-char diagnostic explanation"
  }
  ```
* Require `verdict === "PASS"` iff `reason_code === "OK"`; reject malformed judge responses after 2 retries and log per-teacher `reason_code` histograms.

### 3.4 Synchronized Grouped Split (90% / 5% / 5%) & Pilot Unlock Gate
* **Grouping Keys (`split_group_key`):** Group by `(target_pokemon, move)` for `breeding_plan`, `(from_pokemon, to_pokemon)` for `evolution_path`, and `(egg_group_a, egg_group_b)` for `egg_bridge`, holding out unseen subsets across `val` and `test` with minority-intent budget caps (`egg_bridge <= 20%`).
* **Cross-Task Synchronization & Teacher Balance:** Apply the exact same split assignment to Task A and Task B; verify `teacher_model` ratios remain balanced across `train`, `val`, and `test`; log Stage 3 `gemma4` pass rates separately per `teacher_model`.
* **Pilot Unlock Gate (Mandatory Before Full Generation):**
  1. Overall APIGen pass rate on the 5% pilot (`400` Task A + `160` Task B) is stable (target **$\ge 75\%$**) with no category collapsing.
  2. Manual human audit of 30–50 random passing and failing pilot rows confirms zero systematic prompt or DSL flaws and establishes **`>= 90%` human-vs-`gemma4` calibration agreement** using this 3-point disagreement rubric (single human author sign-off; no second reviewer required):
     1. **Role / Polarity Inversion:** `donor <-> target` swap or flipped negation (`forbid_trade`, `exclude`, `allow_ditto`).
     2. **Entity / Mechanic Fabrication:** unlisted Pokémon, move, ability, or an impossible Gen 9 rule injected into DSL or prose.
     3. **Empty `[]` Dishonesty:** relaxing constraints or claiming a valid route when `status === "empty"` (or missing required `NOTES`).
  3. `B04a` pilot dry run (`B03a -> B04a -> B03b -> B04b`: Unsloth -> GGUF -> Gate 3 on pilot data) validates chat-template parity and end-to-end RunPod mechanics before launching `B03b` (`synth:full`).

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Local Timezone Misconfiguration on Off-Peak Guard:** Running `tools/synth` from CET/CEST or other non-UTC hosts using local `getHours()` would misfire around DST transitions and incur weekday peak DeepSeek fees. Guardrail: UTC-only clock methods (`getUTCDay()`, `getUTCHours()`, `getUTCMinutes()`) plus unit tests mocking boundary timestamps (`11:49`, `11:50`, `18:04`, `18:05` UTC and Saturday `14:00` UTC).
* **Silent Cross-Teacher Quality Regression:** `gpt-oss:120b` may produce more verbose slang or miss subtle negation constraints compared to `deepseek-v4.1-flash`. Guardrail: log Stage 1/2/3 pass rates and `reason_code` histograms separately by `teacher_model` so bad teacher prompts are fixed before completing the full batch.
* **Prompt/Contract Drift Between B2, B3, and B4:** Editing `contracts/dsl.gbnf` or `contracts/prompts.json` after generating pilot rows invalidates `contract_version` and breaks `ml/01_token_ledger.py`. Guardrail: stamp every row with `contract_version`, assert byte-identical `messages[0].content` against `contracts/prompts.json`, and reject mixed-version merges before writing final splits.
* **Cross-Task Data Leakage:** Splitting Task A and Task B independently would leak a scenario's `user_query` from `train` into `val` across tasks. Guardrail: assign splits strictly at the `split_group_key` level first, then emit both Task A and Task B rows for each `scenario_id` into the same partition, validated by the automated set-intersection assertion (`train ∩ val = ∅`).
* **Imbalanced Loss Collapse:** Including Task B prose for all 7,040 in-domain rows would weight assistant token loss 3×–5× toward prose over DSL. Guardrail: enforce the 3,200-row Task B subsampling cap (§2.3) and verify ~45%–55% assistant token balance in `ml/01_token_ledger.py`.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b03a-synth-pilot` (B03a):** Implements `tools/synth` (Program-First sampler, teacher router, UTC off-peak guard, 3-stage APIGen pipeline, grouped `90/5/5` splitter) and executes + audits the 5% pilot (`400` Task A + `160` Task B).
* **`step-b03b-synth-full` (B03b):** Runs after `B04a` pilot validation and `B05 Phase A` (`contracts/golden-eval.jsonl`), generating the full 11,200-row dataset + `imatrix-calib.txt` under strict Golden Eval disjointness.
* **`step-b04a-training-pilot` / `step-b04b-training-full` (B04a / B04b):** Consume `train.jsonl`, `val.jsonl`, and `imatrix-calib.txt` read-only inside RunPod (`ml/01_token_ledger.py`, `ml/02_train_lora_qat.py`, `ml/03_export_gguf.sh`) for the 5% pilot dry run (`B04a`) and full training (`B04b`).