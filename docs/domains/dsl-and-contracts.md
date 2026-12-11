---
id: "domain-dsl-and-contracts"
title: "Domain · Flat DSL, GBNF Grammar & Cross-Boundary Contracts"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-schema-gen9-relate"
      relation: "models_queries_for"
    - target: "domain-solver-ranking"
      relation: "feeds_ir_to"
    - target: "domain-ui-decoupling"
      relation: "shared_with"
    - target: "domain-infra-wasm-r2"
      relation: "pins_manifest_contract"
  produces_for:
    - "step-b02-core-dsl-solver"
    - "step-b03a-synth-pilot"
    - "step-b03b-synth-full"
    - "step-b04a-training-pilot"
    - "step-b04b-training-full"
    - "step-b05-eval-cli"
    - "step-b07a1-infra-eyes"
    - "step-b07a2-infra-brain"
    - "step-b07b-r2-publish"
    - "step-b08a-ui-eyes-mock"
    - "step-b08b-ui-eyes-wasm"
    - "step-b09a-ui-brain-local"
    - "step-b09b-ui-brain-promotion"
    - "step-b13-submission-release"
elevator_pitch: >
  Defines PokéBreeder's flat natural-language DSL, GBNF grammar, stateless Task A/B prompt
  contract, cross-boundary JSON Schemas, and isomorphic TypeScript interfaces inside contracts/
  and packages/core/src/contracts/. Acting strictly as a constrained I/O codec for Qwen3.5-0.8B
  under wllama, the DSL maps deterministically into BreederQueryIR, enforces per-turn overrides
  over session Settings, and short-circuits out-of-scope queries via static abstention templates.
  SHA-256 contract_version pinning across TypeScript, Python training scripts, evaluation reports,
  and Cloudflare R2 manifests eliminates schema drift between offline RelateDB execution and
  browser inference.
---

# Domain · Flat DSL, GBNF Grammar & Cross-Boundary Contracts

## 1. Scope & Normative Invariants

This document is the single source of truth for `CORE.1` (flat DSL syntax, GBNF grammar, stateless prompt contract), the JSON Schema boundary files stored in `contracts/`, and the canonical TypeScript contracts in `packages/core/src/contracts/` shared across the browser app, headless CLI, synthetic pipeline, and eval harness.

### Non-Negotiable Invariants
1. **DSL Is an LLM Codec, Never App State:** The flat DSL exists solely to minimize silent extraction errors on quantized `Qwen3.5-0.8B` under `wllama` GBNF constraints. `packages/core` immediately parses and normalizes it via `parseDsl()` + fuzzy entity matching into the canonical `BreederQueryIR` object that drives the read-only Cypher compiler, deterministic solver, and *Guided Terminal* UI.
2. **Artifact-Driven TS ↔ Python Boundary:** TypeScript (`packages/*`, `apps/*`, `tools/*`, `scripts/*`) and Python (`ml/`) share **zero executable code**. All cross-language coordination flows strictly through static files in `contracts/` validated by Draft 2020-12 JSON Schemas (`Ajv`/Zod in TS, `jsonschema` in Python) and pinned by `contract_version` (`dsl-v1-<12-hex>` derived from the SHA-256 of `contracts/dsl.gbnf`).
3. **Closed 4-Intent Tagged Union & Static Abstention Short-Circuit:** `BreederQueryIR.intent` is strictly one of `breeding_plan | evolution_path | egg_bridge | abstain`. Emitting `abstain` bypasses Cypher compilation, RelateDB execution, and Task B prose generation, returning a deterministic template from a static refusal pool (~12 pre-written English strings).
4. **Override-Only Constraint Emission:** Session defaults live in the Settings modal (`allow_mirror_herb=false`, `allow_ditto=true`, `forbid_trade=false`, `forbid_evo_items=false`, `max_hops=3`). Task A emits **only** constraints explicitly requested or negated by the user as single-turn overrides; omitted fields inherit from `SessionSettings`.
5. **Strict DSL v1 Exclusions:** Maximum **1 target move** per query; zero `maxGeneration` slot (Strict Gen 9 perimeter); zero `maxHops` slot in DSL (Settings-only, 1–3, default `3`); zero implicit constraint relaxation on empty (`[]`) results.
6. **Stateless Dual-Call Inference Parity & Untruncated Prompt Budget:** Both `wllama v4.0` and `llama-server` execute Task A (`dsl`) and Task B (`prose`) as independent single-turn calls with `enable_thinking=False`, `disablePromptCache: true`, `temperature = 0`, and complete, untruncated English-only prompts authored from scratch inside `contracts/prompts.json` during `B02` (never copying truncated draft excerpts).
7. **Context Window Token Budget Gate:** Both `npm run contracts:check` and `ml/01_token_ledger.py` enforce `max_prompt_tokens + max_gen_tokens <= 768` across Task A (`dsl`) and Task B (`prose`), matching `ml/` `max_length = 768` and the iOS `SAFE_GUARD` `n_ctx = 768` floor (`domain-infra-wasm-r2`), with a practical `p95 <= 512` token target.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 SSOT Directory Layout (`contracts/`)

| Path | Format / Validator | Producer → Consumers | Normative Role |
| :--- | :--- | :--- | :--- |
| `contracts/dsl.gbnf` | GBNF grammar | `B02` → `packages/core`, `tools/synth`, `ml/`, `tools/eval`, `apps/web`, `apps/cli` | Canonical grammar constraining Task A generation in `wllama` and `llama-server`. |
| `contracts/prompts.json` | `contracts/schemas/prompts.schema.json` | `B02` → `tools/synth`, `ml/01_token_ledger.py`, `tools/eval`, `apps/web`, `apps/cli` | Frozen `contract_version`, `dsl_gbnf_sha256`, `sys_dsl`, `sys_prose`, chat-template params, and static `abstain` refusal pool. |
| `contracts/golden-eval.jsonl` | `contracts/schemas/golden-eval.schema.json` | `B05` → `tools/eval` (never in `train`/`val`/`test`) | Fixed 250-case hostile evaluation set (200–300 range) for Go/No-Go gating. |
| `contracts/schemas/golden-eval.schema.json` | JSON Schema 2020-12 | `B02` → `tools/eval`, `npm run contracts:check` | Validates `contracts/golden-eval.jsonl` per-case gold records. |
| `contracts/gate2-probes.json` | JSON (validated by `contracts:check`) | `B02` → `ml/01_token_ledger.py` (`B04a`/`B04b`) | 3 canonical Gate 2 chat-template parity probes (`breeding_plan`, `abstain`, `prose`) stamped with `contract_version`. |
| `contracts/schemas/prompts.schema.json` | JSON Schema 2020-12 | `B00`/`B02` → `npm run contracts:check` | Validates `contracts/prompts.json`. |
| `contracts/schemas/dataset-row.schema.json` | JSON Schema 2020-12 | `B02`/`B03a` → `tools/synth`, `ml/01_token_ledger.py` | Discriminated schema for Task A (`dsl`) and Task B (`prose`) JSONL rows (`train`/`val`/`test`). |
| `contracts/schemas/training-report.schema.json` | JSON Schema 2020-12 | `B04a`/`B04b` → `ml/`, `tools/eval`, `scripts/r2-publish.mjs` | Validates RunPod output (`artifacts/models/training-report.json`): token ledger stats, val losses, GGUF SHA-256 inventory. |
| `contracts/schemas/eval-report.schema.json` | JSON Schema 2020-12 | `B05` → `tools/eval`, `docs/reports/*-final.json` | Validates comparative `silly_brain` vs. `brain_plus` metrics, hostile category breakdown, and `go_no_go` verdict. |
| `contracts/schemas/manifest.schema.json` | JSON Schema 2020-12 | `B02` (schema author) → `B07a1` (`apps/web/src/infra/manifest.ts`), `B07b` (`scripts/r2-publish.mjs`) | Validates atomic R2 `manifest.json` (`contract_version`, `dsl_gbnf_sha256`, `attribution`, `database.seed`, `models.silly_brain`, `models.brain_plus`). |

### 2.2 Flat DSL Grammar Structure (`CORE.1` — Baseline Form A)

*Note: All 5 `CORE.1` micro-choices are **Frozen**: (1) Form A multi-line `key: value` + uniform `allow | forbid`; (2) `ability: hidden`, `hatch_booster: true`, and `nature_up`/`nature_down` (optional individually or paired); (3) 2+ Egg Moves -> `intent: abstain\nreason: multi_move`; (4) `partner: <entity>` added under `breeding_plan` (`target:` branch, mutually exclusive with `move:`); (5) `exclude:` excludes entire evolutionary families via `baseStageSlug`.*

* **Tagged-Union First Line:** `intent:` is always emitted first so GBNF immediately prunes unreachable slots and eliminates cross-intent *Field Spuriousness*.
* **Entity Representation Policy:**
  * **Pokémon, Moves, Abilities:** Natural canonical English names (e.g., `Alolan Vulpix`, `Female Indeedee`, `Dragon Dance`, `Farfetch'd`, `Mr. Mime`, `Rain Dish`), never internal PokéAPI slugs (`ground`, `plant`, `vulpix-alola`). Resolved via `catalog.ts` alias + fuzzy matcher. Never enum-locked in GBNF (~700 Pokémon / ~600 moves would bloat WASM grammar compilation).
  * **Egg Groups (15) & Natures (25):** Closed GBNF enums using canonical English display names (`Water 1`, `Field`, `Human-Like`, `Undiscovered`, `Timid`, `Adamant`, etc.).
* **Constraint Override Syntax (Form A):** Uniform `allow | forbid` polarity across `mirror_herb`, `ditto`, `trade`, and `evo_items`. Omitting a line means "inherit from `SessionSettings`".

```text
# 1. breeding_plan — Sub-branch A (Target Plan)
intent: breeding_plan
target: <entity>
[partner: <entity>] # mutually exclusive with move/ability/nature/mirror_herb/exclude
[move: <entity>]
[ability: hidden | <entity>]
[nature: <nature_enum> | [nature_up: <stat_enum>] [nature_down: <stat_enum>]]
[mirror_herb: allow | forbid]
[ditto: allow | forbid]
[trade: allow | forbid]
[evo_items: allow | forbid]
[exclude: <entity_list>]

# 1. breeding_plan — Sub-branch B (Hatch Booster Lookup)
intent: breeding_plan
hatch_booster: true
[trade: allow | forbid]
[evo_items: allow | forbid]
[exclude: <entity_list>]

# 1. breeding_plan — Sub-branch C (Pure Nature Lookup)
intent: breeding_plan
nature: <nature_enum>
# OR:
intent: breeding_plan
[nature_up: <stat_enum>]
[nature_down: <stat_enum>] # at least one of nature_up or nature_down

# 2. evolution_path
intent: evolution_path
[from: <entity>]
[to: <entity>] # at least one of from or to
[trade: allow | forbid]
[evo_items: allow | forbid]
[exclude: <entity_list>]

# 3. egg_bridge
intent: egg_bridge
group_a: <egg_group_enum>
group_b: <egg_group_enum>
[trade: allow | forbid]
[evo_items: allow | forbid]
[exclude: <entity_list>]

# 4. abstain
intent: abstain
reason: battle_stats | unsupported_gen | multi_move | off_topic
```

* **Verified `contracts/dsl.gbnf` Production Rules (frozen contract, zero `{m,n}` quantifiers, right-nested optionals):**
  ```gbnf
  # PokéBreeder Flat DSL Grammar — CORE.1 (Strict Gen 9 scarlet-violet)
  # Compatible with llama.cpp and wllama v4.0 (Qwen3.5-0.8B, enable_thinking=False)

  root ::= "intent: " (
     "breeding_plan\n" breeding-body
   | "evolution_path\n" evolution-body
   | "egg_bridge\n" bridge-body
   | "abstain\n" abstain-body
  )

  breeding-body ::=
     breeding-target
   | breeding-hatch-booster
   | breeding-nature-lookup

  breeding-target ::= "target: " entity (
     "\npartner: " entity opt-ditto opt-trade opt-evo-items
   | opt-move opt-ability opt-nature opt-mirror-herb opt-ditto opt-trade opt-evo-items opt-exclude
  )

  breeding-hatch-booster ::= "hatch_booster: true" opt-trade opt-evo-items opt-exclude

  breeding-nature-lookup ::=
     "nature: " nature-name
   | "nature_up: " stat ("\nnature_down: " stat)?
   | "nature_down: " stat

  evolution-body ::= (
     "from: " entity ("\nto: " entity)?
   | "to: " entity
  ) opt-trade opt-evo-items opt-exclude

  bridge-body ::= "group_a: " egg-group "\ngroup_b: " egg-group opt-trade opt-evo-items opt-exclude

  abstain-body ::= "reason: " abstain-reason
  abstain-reason ::= "battle_stats" | "unsupported_gen" | "multi_move" | "off_topic"

  opt-move        ::= ("\nmove: " entity)?
  opt-ability     ::= ("\nability: " entity)?
  opt-nature      ::= (
     "\nnature: " nature-name
   | "\nnature_up: " stat ("\nnature_down: " stat)?
   | "\nnature_down: " stat
  )?
  opt-mirror-herb ::= ("\nmirror_herb: " policy)?
  opt-ditto       ::= ("\nditto: " policy)?
  opt-trade       ::= ("\ntrade: " policy)?
  opt-evo-items   ::= ("\nevo_items: " policy)?
  opt-exclude     ::= ("\nexclude: " entity-list)?

  policy ::= "allow" | "forbid"
  stat   ::= "attack" | "defense" | "sp_atk" | "sp_def" | "speed"

  egg-group ::=
     "Monster" | "Water 1" | "Bug" | "Flying" | "Field"
   | "Fairy" | "Grass" | "Human-Like" | "Water 3" | "Mineral"
   | "Amorphous" | "Water 2" | "Ditto" | "Dragon" | "Undiscovered"

  nature-name ::=
     "Hardy" | "Lonely" | "Brave" | "Adamant" | "Naughty"
   | "Bold" | "Docile" | "Relaxed" | "Impish" | "Lax"
   | "Timid" | "Hasty" | "Serious" | "Jolly" | "Naive"
   | "Modest" | "Mild" | "Quiet" | "Bashful" | "Rash"
   | "Calm" | "Gentle" | "Sassy" | "Careful" | "Quirky"

  entity-list ::= entity (", " entity (", " entity (", " entity (", " entity)?)?)?)?
  entity ::= word (" " word (" " word (" " word (" " word)?)?)?)?
  word ::= wfirst wtail?
  wfirst ::= [A-Za-z]
  wchar  ::= [A-Za-z0-9'.-]
  wtail  ::= wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar (wchar)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?
  ```
  *(Note: `wtail` expands to 19 nested optional `wchar`s so `word ::= wfirst wtail?` enforces the exact `1..20 chars/word` bound.)*
* **Verified `contracts/prompts.json` Metadata & Parameters (frozen contract):**
  * `schema_version: "1.0.0"`, `dsl_gbnf_path: "contracts/dsl.gbnf"`, `model_family: "qwen3.5"`.
  * `chat_template`: `{ enable_thinking: false, disable_prompt_cache: true, assistant_prefix: "<think>\n\n</think>\n\n", stop_sequences: ["<|im_end|>", "<|endoftext|>"] }`.
  * `settings_defaults`: `{ allow_mirror_herb: false, allow_ditto: true, forbid_trade: false, forbid_evo_items: false, max_hops: 3 }`.
  * `tasks.dsl`: `{ use_gbnf: true, temperature: 0, top_p: 1.0, repeat_penalty: 1.0, max_tokens: 96 }`.
  * `tasks.prose`: `{ use_gbnf: false, temperature: 0, top_p: 1.0, repeat_penalty: 1.05, max_tokens: 160, result_wrapper_tag: "SOLVER_RESULT", nonce_pattern: "^[a-f0-9]{6}$", target_token_range: { min: 45, max: 85 } }`.
  * `abstain_pool`: `selection_strategy: "deterministic_fnv1a_mod"` (hashing `user_query.trim().toLowerCase()`), `buckets` keyed by `battle_stats`, `unsupported_gen`, `multi_move`, `off_topic` (3 strings per bucket).
  * **Authoring Rule (`B02`):** Because source PDFs clipped `tasks.dsl.system_prompt`, `tasks.prose.system_prompt`, and `abstain_pool` strings at ~120 chars, `B02` authors clean, unclipped English strings satisfying `prompts.schema.json` length bounds and `max_prompt_tokens + max_gen_tokens <= 768` (hard ceiling matching `ml/` `max_length = 768` and the iOS `SAFE_GUARD` `n_ctx = 768` floor, with a practical `p95 <= 512` token target).

### 2.3 Canonical TypeScript Contracts (`packages/core/src/contracts/`)

All runtime modules in `apps/web`, `apps/cli`, `tools/synth`, and `tools/eval` depend on four isomorphic TypeScript contract modules (zero Node, DOM, or WASM imports):

1. **`query-ir.ts` (Frozen SSOT):** `SettingsDefaults`, `DEFAULT_SETTINGS`, `QueryIntent`, `AbilitySpec`, `BreederQueryIR`:
   ```ts
   export type QueryIntent =
     | "breeding_plan"
     | "evolution_path"
     | "egg_bridge"
     | "abstain";

   export type AbstainReason =
     | "battle_stats"
     | "unsupported_gen"
     | "multi_move"
     | "off_topic";

   export type NatureStat = "attack" | "defense" | "sp_atk" | "sp_def" | "speed";
   export type PolicyOverride = "allow" | "forbid";

   export type AbilitySpec =
     | { kind: "hidden" }
     | { kind: "named"; slug: string };

   export interface SettingsDefaults {
     allowMirrorHerb: boolean; // default: false
     allowDitto: boolean;      // default: true
     forbidTrade: boolean;     // default: false
     forbidEvoItems: boolean;  // default: false
     maxHops: 1 | 2 | 3;       // default: 3 (Settings-only, never in DSL)
   }
   export type SessionSettings = SettingsDefaults;

   export const DEFAULT_SETTINGS: SettingsDefaults = {
     allowMirrorHerb: false,
     allowDitto: true,
     forbidTrade: false,
     forbidEvoItems: false,
     maxHops: 3,
   };

   export interface BreederQueryIR {
     schemaVersion: "ir-v1";
     intent: QueryIntent;
     entities: {
       targetPokemon?: string;
       partnerPokemon?: string;
       move?: string;
       ability?: AbilitySpec;
       nature?: string;
       natureUp?: NatureStat;
       natureDown?: NatureStat;
       hatchBooster?: true;
       fromPokemon?: string;
       toPokemon?: string;
       groupA?: string;
       groupB?: string;
     };
     constraints: {
       allowMirrorHerb: boolean;
       allowDitto: boolean;
       forbidTrade: boolean;
       forbidEvoItems: boolean;
       maxHops: 1 | 2 | 3;
       excludedFamilies: string[]; // baseStageSlug[]
     };
     overrides: Partial<{
       allowMirrorHerb: boolean;
       allowDitto: boolean;
       forbidTrade: boolean;
       forbidEvoItems: boolean;
     }>;
     abstainReason?: AbstainReason;
   }
   ```
2. **`graph-vm.ts`** — `GraphScene`, `GraphNodeVM`, `GraphEdgeVM`, `GraphPathVM`, `GraphAction`:
   * Purely typographic/geometric view-model (zero image/sprite URLs, zero DSL or Cypher property names).
   * On `status: "empty"`, renders target node + clickable active-constraint chips + `emptyReason` with **zero dynamic `pruned` edges in v1**. (Detailed UI mapping in `domain-ui-decoupling`.)
3. **`terminal-schema.ts`** (and `packages/core/src/schema/`) — `TerminalFieldDescriptor[]`, `TerminalPreset[]`:
   * Supports conditional field visibility per `intent` and `breeding_plan` sub-mode (`target_plan`, `hatch_booster`, `nature_lookup`).
4. **`engine-port.ts`** — `GraphRunner`, `BreederEnginePort`, `EngineTurnResult`, `QueryExecutionTrace`, `ProgressEvent`:
   * `GraphRunner`: minimal read-only Cypher execution interface implemented identically by `packages/relate-node` (`@relate/relate`) and the browser RelateDB Web Worker (`@relate/relate-wasm`).
   * `EngineTurnResult`: application-level discriminated envelope wrapping `CORE.3-R` `SolveResponse` for `apps/web` without polluting the core solver return type:
     * `kind: "solved"` → `solve: SolveResponse`, `graph: GraphScene`, `cards: ResultCard[]`, `trace: QueryExecutionTrace`, optional `prose?: string`
     * `kind: "empty"` → `solve: SolveResponse` (`status: "empty"`), `graph: GraphScene`, `trace: QueryExecutionTrace`, optional `prose?: string`
     * `kind: "abstained"` → `query: BreederQueryIR`, `reason: AbstainReason`, `staticMessage: string` (from static pool), `trace` (no Cypher)
     * `kind: "error"` → typed `errorCode` (e.g., `CONTRACT_VERSION_MISMATCH`, `WASM_TRAP`, `OOM_GUARD`, `ENTITY_UNRESOLVED`)

### 2.4 Boundary JSON Schemas (Draft 2020-12)
* **`manifest.schema.json` (confirmed top-level contract):** `schema_version`, `manifest_version`, `published_at`, `git_sha`, `contract_version`, `dsl_gbnf_sha256`, `attribution` (`upstream_model`, `license`, `license_url`, `notice_url`, `modifications_url`, `data_attribution`), `database.seed` (`url`, `filename`, `sizeBytes`, `sha256`, `compression`, `uncompressedSizeBytes`, `domainPerimeter`), `models.silly_brain` (`variants.q4_k_m`), and `models.brain_plus` (`training_run_id`, `eval_id`, `variants: { q4_k_m, q4_k_s, q3_k_m | null }`), plus an **optional** top-level `audio` (not required; omitted or `null` when `VITE_ENABLE_WASM_AUDIO=false`): `{ piper: AudioAssetSpec | null, moonshine: AudioAssetSpec | null } | null`, where `AudioAssetSpec` requires `url` (`uri`), `filename` (`^[a-z0-9._-]+\.(onnx|bin|json)$`), `sizeBytes`, `sha256`, `license` (enum `["MIT", "Apache-2.0", "CC0-1.0", "CC-BY-4.0"]`), and `notice_url` (`uri`); audio assets are uploaded/rolled back via `scripts/r2-publish.mjs --with-audio` in `B07b`.
* **`dataset-row.schema.json`:** Discriminates `task: "dsl"` (all 4 intents) vs. `task: "prose"` (3 solver intents only, zero `abstain`, includes `<SOLVER_RESULT nonce="<6-hex>">`). Mandatory fields: `id`, `scenario_id`, `task`, `intent`, `category`, `teacher_model`, `contract_version`, `messages`.
* **`gate2-probes.json`:** `{ "schema_version": "1.0.0", "contract_version": "dsl-v1-<12-hex>", "probes": [{ "probe_id": "breeding_plan" | "abstain" | "prose", "task": "dsl" | "prose", "messages": [{ "role": "system" | "user", "content": "..." }], "expected_rendered_prompt": "..." }] }` with exactly 3 probes; validated by `npm run contracts:check` and consumed by `ml/01_token_ledger.py` for token-ID parity.
* **`golden-eval.schema.json` (Draft 2020-12, `additionalProperties: false`):** Per-case gold record mirroring `domain-eval-and-cli` §2.2: `id` (`^gold_[0-9]{3,}$`), `category` (7-value enum), `expected_intent` (4-value enum), `user_query`, `session_settings` (matching `SettingsDefaults`), `gold_dsl`, `gold_ir` (matching `BreederQueryIR`), `expected_status` (`"ok" | "empty" | "abstain"`), `expected_total_solutions` (integer `>= 0`), `expected_top1_signature` (`string | null`), `must_cite_notes` (`string[]`).
* **Verified Draft 2020-12 Schema Property Specifications (frozen contract, all `additionalProperties: false`):**
  * **`prompts.schema.json`:** Root `required`: `schema_version` (`semver`), `contract_version` (`^dsl-v[0-9]+-[a-f0-9]{12}$`), `dsl_gbnf_path` (`const: "contracts/dsl.gbnf"`), `dsl_gbnf_sha256` (`64-hex`), `model_family` (`const: "qwen3.5"`), `chat_template` (`enable_thinking: false`, `disable_prompt_cache: true`, `assistant_prefix: "<think>\n\n</think>\n\n"`, `stop_sequences[]`), `settings_defaults` (`allow_mirror_herb: false`, `allow_ditto: true`, `forbid_trade: false`, `forbid_evo_items: false`, `max_hops` int `1..3`), `tasks.dsl` (`system_prompt` 40..2000, `use_gbnf: true`, `temperature: 0`, `top_p`, `repeat_penalty`, `max_tokens` 32..256), `tasks.prose` (`system_prompt` 40..2000, `use_gbnf: false`, `temperature: 0`, `top_p`, `repeat_penalty`, `max_tokens` 64..320, `result_wrapper_tag: "SOLVER_RESULT"`, `nonce_pattern: "^[a-f0-9]{6}$"`, `target_token_range: { min, max }`), `abstain_pool` (`selection_strategy: "deterministic_fnv1a_mod"`, `buckets` for all 4 `reason`s with `AbstainBucket` 3..5 unique strings 20..240 chars).
  * **`training-report.schema.json`:** Root `required` (16): `schema_version`, `run_id` (`^train-[0-9]{8}T[0-9]{6}Z-[a-z0-9-]+$`), `created_at` (`date-time`), `git_sha` (`40-hex`), `contract_version`, `dsl_gbnf_sha256`, `run_mode` (`"pilot" | "full"`), `base_model`, `dataset` (`train_rows`, `val_rows`, `imatrix_calib_samples`, 3 SHA-256s), `environment` (`gpu_name`, `vram_gb`, `peak_vram_gb`, `cuda_version`, `python_version`, `unsloth_version`, `torchao_version`, `llama_cpp_commit`, `wall_time_sec`), `hyperparameters` (`common`, `stage1_lora_bf16`, `stage2_qat_torchao`), `token_ledger` (`passed`, `max_length`, `truncation_count`, `zero_label_rows`, `eos_in_loss_mask_all`, `contract_version_mismatch_count`, `task_a_tokens`, `task_b_tokens`, `loss_split_warning`, `chat_template_parity`), `val_curves` (`stage1`, `stage2`, `selected_checkpoint`), `merge_and_export` (`nan_or_inf_tensors`, `tokenizer_restored_from_base`, `imatrix_used`, `imatrix_sha256`), `smoke_test` (`passed`, `queries_per_artifact >= 10`, `results_by_quant[]`), `artifacts[]` (1..3 items: `quant`, `filename`, `size_bytes >= 100000000`, `sha256`).
  * **`eval-report.schema.json`:** Root `required` (10): `schema_version`, `eval_id` (`^eval-[0-9]{8}T[0-9]{6}Z-[a-z0-9-]+$`), `created_at`, `git_sha`, `contract_version`, `dsl_gbnf_sha256`, `pokedex_rl_sha256`, `golden_set` (`path` `const: "contracts/golden-eval.jsonl"`, `sha256`, `total_cases >= 200`, `judge_model: "gemma4"`, `inference_params`), `evaluations[]` (`ModelEvaluation`: `model_role`, `quant`, `artifact_filename`, `artifact_sha256`, `training_run_id`, `metrics` [18 fields incl. `browser_wllama_parity`], `category_breakdown` [7 categories], `gate_decision` [`status`, `promotable_to_r2`, `ios_device_qa_verified`, `failed_thresholds`, `notes`], `failed_cases_path`), `comparison_summary_path` (`^docs/reports/[a-z0-9._-]+\\.md$`), plus `allOf` invariants (`silly_brain` -> `training_run_id: null` & `BASELINE_ONLY`; `brain_plus` + `Q3_K_M` + `promotable_to_r2: true` -> `ios_device_qa_verified: true`; `status: "WAIVED_GO"` -> `human_waiver: true`, non-empty `waiver_reason`, and the non-waivable hard safety gates). `gate_decision` carries `human_waiver` (`boolean`, default `false`) and `waiver_reason` (`string | null`), and its `status` enum includes `WAIVED_GO`.

---

## 3. Algorithms, Rules & Thresholds

### 3.1 `contract_version` Derivation & Cross-Boundary Pinning
* Compute `dsl_gbnf_sha256 = sha256(contracts/dsl.gbnf)` (UTF-8, LF normalized).
* Derive `contract_version = "dsl-v1-" + dsl_gbnf_sha256.slice(0, 12)` (derived from the GBNF hash; `scripts/check-contracts.mjs` validates `prompts.json` schema and text independently).
* Every artifact across the pipeline (`contracts/prompts.json`, every JSONL row from `tools/synth`, `training-report.json` from `ml/`, `eval-report.json` from `tools/eval`, and R2 `manifest.json`) must stamp and verify an identical `contract_version`.
* Root validation command: **`npm run contracts:check`** (native `npm`, Node >= 22) validates all 6 JSON Schemas, verifies `dsl_gbnf_sha256` ↔ `contract_version` alignment, and checks prompt parity. **Cross-Validation Gate Matrix (frozen contract §6):**
  * **CI (`npm run contracts:check`):** Recomputes `sha256(contracts/dsl.gbnf)` vs. `prompts.json.dsl_gbnf_sha256` and `contract_version` (`dsl-v1-<12-hex>`); validates all `.schema.json` files via Ajv + Python `jsonschema` and validates `contracts/gate2-probes.json` (exactly 3 probes covering `breeding_plan`, `abstain`, `prose`, matching `contract_version`); **On failure: exit `1` blocking CI**.
  * **`tools/synth` (`B03a`/`B03b`):** Validates every emitted row against `dataset-row.schema.json`, asserts `messages[0].content` is byte-identical to `prompts.json.tasks[task].system_prompt`, and enforces zero `split_group_key` overlap across `train`/`val`/`test`; **On failure: discards row or aborts batch**.
  * **`ml/01_token_ledger.py` (`B04a`/`B04b` Gates 1–2):** Validates `prompts.json` and `train`/`val.jsonl`; asserts 100% `contract_version` match, `truncation_count == 0`, `zero_label_rows == 0`, `eos_in_loss_mask_all == true`, and `<think>\n\n</think>\n\n` token-ID parity; **On failure: exit `1` before RunPod GPU allocation**.
  * **`ml/03_export_gguf.sh` (`B04a`/`B04b` Gate 3):** Verifies `nan_or_inf_tensors == 0`, base tokenizer restoration from `Qwen/Qwen3.5-0.8B`, `smoke_test.passed == true` (10/10 GBNF smoke queries), and `training-report.json` schema validation; **On failure: blocks R2 staging upload**.
  * **`scripts/r2-publish.mjs` (`B07b`):** Verifies identical `contract_version` and `dsl_gbnf_sha256` across `training-report.json`, `eval-report.json`, and `prompts.json`; requires `gate_decision.promotable_to_r2 == true` for `brain_plus.q4_k_m` (forcing `NO_GO` variants such as `q3_k_m` to `null`); checks HTTP `200`/`206` + `Accept-Ranges` + `CORP: cross-origin`; **On failure: aborts atomic `manifest.json` publish**.
  * **`apps/web/src/infra/manifest.ts` (Browser Runtime):** Validates downloaded `manifest.json` against `manifest.schema.json`, verifies `manifest.contract_version === BUILD_CONTRACT_VERSION`, and verifies streaming SHA-256 before OPFS commit; **On failure: blocks *Smart Brain* activation and degrades to *MEMORY* / compatible *Silly Brain* without corrupting OPFS**.

### 3.2 Precedence Merge & Parsing Pipeline (`parseDsl` / `formatDsl`)
1. **Parse:** `parseDsl(dslText)` validates syntax against the Form A grammar and extracts `(intent, rawEntities, overridePatch, abstainReason)`.
2. **Entity Resolution:** Normalize natural English strings against `packages/core/src/generated/catalog.ts` in 3 deterministic steps: (a) exact canonical name (case-insensitive, diacritics stripped), (b) exact `aliases[]` lookup (e.g., `"Alolan Vulpix" -> "vulpix-alola"`), and (c) deterministic fuzzy matcher (Levenshtein edit distance `<= 2` for tokens of length `>= 5`; ties or unresolved entities fail fast with a typed `DslParseError`, never guessing).
3. **Settings Merge:** Construct effective `BreederQueryIR.constraints` by overlaying `overridePatch` onto `SessionSettings`; store the partial turn-override map in `BreederQueryIR.overrides` and expose the overridden key names as `QueryExecutionTrace.activeOverrides` (`(keyof BreederQueryIR["overrides"])[]`) so *Guided Terminal* can display `"Turn override"` badges without mutating `localStorage` `SessionSettings`.
4. **Round-Trip Formatting & Gold Test Suite:** `formatDsl(ir, sessionSettings)` serializes a `BreederQueryIR` back into canonical flat DSL emitting only keys that differ from `sessionSettings`, enabling trace display in *MEMORY* and deterministic round-trip unit tests across **20+ fixtures** spanning all 4 intents, all 3 `breeding_plan` sub-modes, overrides, aliases, and negative syntax rejections plus negative invalid-shape rejection tests (duplicate keys, `partner`+`move`, `maxHops` in DSL, unknown intent, trailing garbage, L884).

### 3.3 Quantitative Efficiency & Compliance Targets (`CORE.1` / `B05`)
* **Task A Token Length:** Mean $\le 35$ tokens, p95 $\le 60$ tokens; total `max_prompt_tokens + max_gen_tokens <= 768` (`p95 <= 512` across Task A and Task B to match iOS `SAFE_GUARD` `n_ctx = 768`).
* **GBNF Structural Pass Rate:** $\ge 99\%$ valid parse with zero infinite loops or WASM traps in `wllama`.
* **Field Spuriousness:** $\le 3\%$ (no unrequested constraints or hallucinated slots emitted).
* **Task B Prose Length:** Target ~45–85 tokens per response.
* **Read-Only Cypher Compiler (`CORE.2`):** Emits strictly read-only parameterized openCypher (`MATCH`/`OPTIONAL MATCH`/`WHERE`/`WITH`/`RETURN`/`ORDER BY`/`LIMIT`); rejects any write/schema clause (`CREATE`, `MERGE`, `SET`, `DELETE`, `DETACH`, `DROP`, `REMOVE`).

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Optional Boolean Silent Errors on Sub-Billion Models:** On quantized $\le 1\text{B}$ models, implicit boolean flags (`forbid_trade=true`) produce high silent-error rates around negations. Guardrail: use explicit natural polarity pairs (`trade: forbid` / `trade: allow`, `mirror_herb: allow` / `mirror_herb: forbid`) and omit non-mentioned fields.
* **`enable_thinking=False` Generation Boundary on `Qwen3.5-0.8B`:** When thinking mode is disabled, generation starts immediately after `</think>\n\n`; stray leading whitespace or unclosed newlines can trap strict GBNF grammars. Guardrail: pin exact chat-template formatting in `contracts/prompts.json` and run mechanical GBNF smoke tests in both `llama-cli`/`llama-server` and `wllama`.
* **Named Ability vs. Generic `ability: hidden`:** If a user asks *"Squirtle with its Hidden Ability"* without naming `Rain Dish`, the 0.8B model must not guess species-specific HA names from memory; it emits `ability: hidden` and the compiler resolves `:HAS_ABILITY {isHidden: true}`. When the user names an ability explicitly, the named form always takes precedence so no two DSL forms compete.
* **Special Characters in Canonical Entity Names:** Pokémon and move names contain spaces, hyphens, periods, and apostrophes (`Alolan Vulpix`, `Dragon Dance`, `Farfetch'd`, `Mr. Mime`, `Ho-Oh`, `Freeze-Dry`). Guardrail: GBNF `<entity>` rules must explicitly allow these characters while bounding maximum token/character length to prevent runaway generation.
* **Contract Drift Between Web App and R2 Model Weights:** Loading a fine-tuned GGUF trained on an older DSL revision causes silent parse failures or GBNF deadlocks. Guardrail: `apps/web/src/infra/manifest.ts` compares R2 `manifest.json`'s `contract_version` and `dsl_gbnf_sha256` against the bundled `contracts/prompts.json`; any mismatch surfaces `EngineTurnResult` with `kind: "error", errorCode: "CONTRACT_VERSION_MISMATCH"` rather than running incompatible inference.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b02-core-dsl-solver` (B02):** Freezes `contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/schemas/*.json`, and implements `packages/core/src/contracts/*`, `parseDsl()`, `formatDsl()`, fuzzy matcher, and read-only Cypher compiler (`CORE.1` + `CORE.2`).
* **`step-b03a-synth-pilot` / `step-b03b-synth-full` (B03a / B03b):** Generate and Stage-1 validate Task A/B JSONL datasets against `contracts/dsl.gbnf`, `contracts/prompts.json`, and `contracts/schemas/dataset-row.schema.json`.
* **`step-b04a-training-pilot` / `step-b04b-training-full` (B04a / B04b):** Read `contracts/prompts.json` and `contracts/dsl.gbnf` inside `ml/` for chat-template parity and smoke tests, and emit `training-report.json` matching `training-report.schema.json`.
* **`step-b05-eval-cli` (B05):** Authors `contracts/golden-eval.jsonl`, runs `tools/eval` emitting `eval-report.json` (`eval-report.schema.json`), and exposes `apps/cli` over `BreederQueryIR` + `GraphRunner`.
* **`step-b07a1-infra-eyes` / `step-b07a2-infra-brain` (B07a1 / B07a2):** Consume `manifest.schema.json` and `contracts/prompts.json` for the browser MEMORY and BRAIN runtimes respectively.
* **`step-b07b-r2-publish` (B07b):** Publishes and validates R2 `manifest.json` against `manifest.schema.json`, enforcing `contract_version` and `dsl_gbnf_sha256` parity.
* **`step-b08a-ui-eyes-mock` / `step-b08b-ui-eyes-wasm` (B08a / B08b):** Consume `packages/core/src/contracts/` (`BreederEnginePort`, `EngineTurnResult`, `TerminalFieldDescriptor[]`, `GraphScene`) and `MockBreederEngine` to build *MEMORY* independently of `CORE.2`/`CORE.3`, then bind to the real worker.
* **`step-b09a-ui-brain-local` / `step-b09b-ui-brain-promotion` (B09a / B09b):** Integrate `contracts/dsl.gbnf`, `contracts/prompts.json`, and the static `abstain` pool into the `wllama` orchestrator and chat UI, first against the pilot substitute and then the promoted weights.
* **`step-b13-submission-release` (B13):** Runs `npm run contracts:check` and promotes verified `docs/reports/eval-report-final.json` prior to submission freeze.