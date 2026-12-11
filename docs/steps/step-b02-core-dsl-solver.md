---
id: "step-b02-core-dsl-solver"
title: "B02 · Core DSL, Cypher Compiler & Deterministic Solver"
kind: "step"
viewer_visibility: "primary"
done: true
okf:
  version: "1.0"
  depends_on:
    - "step-b00-repo-compliance"
    - "step-b01-etl-relate"
  references_domains:
    - "domain-dsl-and-contracts"
    - "domain-solver-ranking"
    - "domain-schema-gen9-relate"
    - "domain-ui-decoupling"
  produces_for:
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
elevator_pitch: >
  Builds PokéBreeder's pure isomorphic TypeScript core (packages/core) and freezes the shared
  contracts/ SSOT layer. It defines the GBNF-constrained flat DSL codec, entity alias/fuzzy
  resolver, read-only Cypher 25 compiler, and CORE.3-R deterministic solver that deduplicates
  evolutionary families, ranks all valid Gen 9 routes across five lexicographic keys, and
  serializes a strict Top-1 (K = 1) nonce-delimited payload for the 0.8B LLM. By exporting
  BreederEnginePort, geometric GraphScene mappers, and a deterministic MockBreederEngine, B02
  unlocks parallel UI development while guaranteeing identical execution across Node CLI,
  synthetic data generation, evaluation, and browser WASM.
---

# B02 · Core DSL, Cypher Compiler & Deterministic Solver

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Flat DSL, GBNF, prompt & JSON contract spec | `Domain Spec` | `domain-dsl-and-contracts` (`docs/domains/dsl-and-contracts.md` §§1–4) | Read §§1–4; confirm Form A syntax, `contract_version` derivation, and 6 JSON Schemas. |
| `I2` | `CORE.3-R` deduplication, 4-comparator (5/4/5/3-key) ranking & `K = 1` payload spec | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§1–4) | Read §§1–4; confirm comparators, no-relaxation `[]`, and `<SOLVER_RESULT nonce="...">` format. |
| `I3` | Strict Gen 9 RelateDB schema & breeding mechanics | `Domain Spec` | `domain-schema-gen9-relate` (`docs/domains/schema-gen9-relate.md` §§2–3) | Confirm 5 node labels, 4 edge types, Baby Pokémon, regional Everstone, and Light Ball rules. |
| `I4` | UI/DSL decoupling & `BreederEnginePort` contract spec | `Domain Spec` | `domain-ui-decoupling` (`docs/domains/ui-decoupling.md` §§2–3) | Confirm `EngineTurnResult`, `TerminalFieldDescriptor[]`, `GraphScene`, and `MockBreederEngine`. |
| `I5` | Monorepo scaffold & contract validator hook | `Artifact` | `step-b00-repo-compliance` (`package.json`, `tsconfig.base.json`, `scripts/check-contracts.mjs`) | Verify `npm run typecheck` and `npm run contracts:check` pass on scaffold. |
| `I6` | Verified RelateDB store, Node runner & entity catalog | `Artifact` | `step-b01-etl-relate` (`data/pokedex.rl`, `packages/relate-node`, `packages/core/src/generated/catalog.ts`) | Verify `npm run etl:validate` (`F0.4`) passes and `catalog.ts` compiles cleanly. |

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Freezing `contracts/dsl.gbnf`, `contracts/prompts.json`, and all 6 Draft 2020-12 JSON Schemas in `contracts/schemas/*.json`; implementing `packages/core` (`src/contracts/*`, `src/dsl/*`, `src/compiler/*`, `src/solver/*`, `src/schema/*`, `src/ui-mapper/*`, `src/mock/*`); wiring `scripts/check-contracts.mjs`; and running mechanical GBNF smoke verification on base `Qwen3.5-0.8B` (`Q4_K_M`).
- **Out of Scope (Non-Goals):** Modifying ETL or `data/pokedex.rl` (`B01`), authoring `contracts/golden-eval.jsonl` (`B05`), generating synthetic datasets (`B03a`/`B03b`), Python ML training (`B04a`/`B04b`), browser OPFS/Worker orchestration (`B07a1`/`B07a2`), or React UI components (`B08a`–`B09b`).
- **Hard Invariants:**
  - **Pure Isomorphic `packages/core`:** Zero Node built-ins (`fs`, `path`, `crypto`), zero DOM/React imports, and zero `@relate/*` or `wllama` imports inside `packages/core`. All database access runs strictly through the injected `GraphRunner` interface.
  - **Strictly Read-Only Cypher 25 (`domain-dsl-and-contracts` §3.3):** Compiler emits parameterized read-only openCypher (`MATCH`/`OPTIONAL MATCH`/`WHERE`/`WITH`/`RETURN`/`ORDER BY`/`LIMIT`) and throws immediately on any write/schema clause (`CREATE`, `MERGE`, `SET`, `DELETE`, `DETACH`, `DROP`, `REMOVE`).
  - **`CORE.3-R` Top-1 BRAIN & No-Relaxation (`domain-solver-ranking` §1):** Solver returns 100% deduplicated options in `SolveResponse.solutions` for *MEMORY*, caps `BrainTop1Payload.shown` at `0 | 1` with fresh 6-hex nonces, and never relaxes constraints or computes dynamic `pruned` edges on `status === "empty"`.
  - **Deterministic `abstain` Short-Circuit:** `intent === "abstain"` bypasses Cypher compilation, RelateDB execution, and Task B prose generation, resolving directly to the static ~12-template refusal pool.

### 2.2 Architecture, Data Flow & Integration Notes

`B02` transforms raw user or LLM text into verified graph solutions and UI view-models through four layered modules (`I1..I6 -> D1..D7`):

1. **SSOT Contracts & Schema Pinning (`D1`, `D2` — `contracts/` & `scripts/check-contracts.mjs`):**
   - Freezes `contracts/dsl.gbnf` (`domain-dsl-and-contracts` §2.2; all 5 `CORE.1` micro-choices are frozen and `wtail` expands to 19 nested `wchar`s for `1..20 chars/word`) and computes `contract_version = "dsl-v1-" + sha256(dsl.gbnf).slice(0, 12)`.
   - Publishes complete, untruncated `contracts/prompts.json` (`sys_dsl`, `sys_prose`, `enable_thinking: false`, `disablePromptCache: true`, `temperature: 0`, and ~12 static `abstain` refusal templates authored from scratch within the `<= 768` context budget, `domain-dsl-and-contracts` §§2.1, 3.3) alongside all 6 Draft 2020-12 schemas (`prompts.schema.json`, `dataset-row.schema.json`, `golden-eval.schema.json`, `training-report.schema.json`, `eval-report.schema.json`, `manifest.schema.json`), enforced by `npm run contracts:check`.
2. **DSL Codec, Entity Resolver & Settings Merge (`D3` — `packages/core/src/dsl/`):**
   - `parseDsl(dslText)` validates Form A syntax and extracts `(intent, rawEntities, overridePatch, abstainReason)` per `domain-dsl-and-contracts` §3.2 (`breeding_plan` sub-modes are derived from `entities.hatchBooster` / `entities.targetPokemon`).
   - The entity resolver maps canonical English names and natural regional/gender aliases against `packages/core/src/generated/catalog.ts` (`"Alolan Vulpix" -> "vulpix-alola"`, `"Female Indeedee" -> "indeedee-female"`), falling back to deterministic fuzzy matching.
   - `mergeQueryWithSettings(overridePatch, sessionSettings)` populates `BreederQueryIR.overrides` (partial override map) and exposes overridden key names in `QueryExecutionTrace.activeOverrides` without mutating `SessionSettings`. `formatDsl(ir, sessionSettings)` round-trips `BreederQueryIR` back into minimal override DSL text for trace display and testing.
3. **Read-Only Cypher Compiler & `CORE.3-R` Solver (`D4`, `D5` — `packages/core/src/compiler/`, `src/solver/`):**
   - `compileQueryToCypher(ir)` dispatches across `breeding_plan` (`target_plan`, `hatch_booster`, `nature_lookup`), `evolution_path`, and `egg_bridge` (`domain-schema-gen9-relate` §3.1), handling Baby Pokémon (`baseStageSlug` vs. `firstBreedableStageSlug`), Ditto, Mirror Herb vs. `volt-tackle` (`specialItem: "light-ball"`), and read-only guard assertions.
   - `solveAndRank(ir, runner)` executes parameterized Cypher via `GraphRunner`, performs evolutionary family deduplication (`domain-solver-ranking` §3.1), applies 4 intent-specific ascending lexicographic comparators (5/4/5/3 keys) with unique tie-breakers (§3.2–§3.3), and serializes `BrainTop1Payload` with action-oriented steps, domain `NOTES` (HA 60% rule, Everstone/Mints, non-Paldea regional Everstone, hatch steps), and a random 6-hex `<SOLVER_RESULT nonce="...">` wrapper.
4. **UI Contracts, View-Model Mapper & `MockBreederEngine` (`D6`, `D7`):**
   - Exports `packages/core/src/contracts/*` (`query-ir.ts`, `graph-vm.ts`, `terminal-schema.ts`, `engine-port.ts`), declarative `TerminalFieldDescriptor[]` + `TerminalPreset[]` (`src/schema/`), and `mapSolveToTurnResult()` (`src/ui-mapper/`) producing purely typographic/geometric `GraphScene` + `ResultCard[]` (`domain-ui-decoupling` §2).
   - Implements `MockBreederEngine` (`src/mock/`, ~15–20 Gen 9 fixtures) simulating *Silly Brain* vs. *Smart Brain*, `ProgressBus` heartbeats, `abstain` static templates, `[]` empty states, and iOS `SAFE_GUARD` profiles so `B08a` can execute immediately in parallel.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/gate2-probes.json` | Root (`contracts/`) | `tracked` | Frozen Task A GBNF grammar, `contract_version`, `sys_dsl`, `sys_prose`, ~12 static `abstain` templates, and 3 canonical Gate 2 chat-template parity probes (`breeding_plan`, `abstain`, `prose`) stamped with `contract_version`. | `QG1`, `QG4` |
| `D2` | `contracts/schemas/*.json` (`prompts`, `dataset-row`, `golden-eval`, `training-report`, `eval-report`, `manifest`) + `scripts/check-contracts.mjs` | Root (`contracts/`, `scripts/`) | `tracked` | Draft 2020-12 cross-boundary JSON Schemas & `npm run contracts:check` validator. | `QG1` |
| `D3` | `packages/core/src/dsl/*` (`parser.ts`, `formatter.ts`, `entity-resolver.ts`, `merge-settings.ts`, `dsl.test.ts`) | `packages/core` | `tracked` | Flat DSL parser/formatter, `catalog.ts` alias/fuzzy matcher, `SettingsDefaults` override merge, 28 canonical gold round-trips + negative tests. | `QG2` |
| `D4` | `packages/core/src/compiler/*` (`cypher-compiler.ts`, `read-only-guard.ts`, `compiler.test.ts`) | `packages/core` | `tracked` | Parameterized read-only Cypher 25 compiler across all 3 solver intents & sub-modes + write-clause rejection tests. | `QG2`, `QG3` |
| `D5` | `packages/core/src/solver/*` (`dedup.ts`, `ranking.ts`, `brain-payload.ts`, `solver.ts`, `ranking.test.ts`) | `packages/core` | `tracked` | `CORE.3-R` family deduplication, 4 intent-specific lexicographic comparators (5/4/5/3 keys), `[]` no-relaxation, `BrainTop1Payload` (`K = 1`) + 5 mandatory ranking invariants. | `QG2`, `QG3` |
| `D6` | `packages/core/src/contracts/*` (`query-ir.ts`, `graph-vm.ts`, `terminal-schema.ts`, `engine-port.ts`; consumes `seed.ts` read-only), `src/schema/*`, `src/ui-mapper/*` | `packages/core` | `tracked` | Isomorphic TS interfaces (`BreederQueryIR`, `BreederEnginePort`, `EngineTurnResult`, `ProgressBus` interface), `TerminalFieldDescriptor[]`, `GraphScene` mapper, and Gate 2 probes for `B04a`/`B04b`. | `QG1`, `QG2` |
| `D7` | `packages/core/src/mock/*` (`fixtures.ts`, `mock-engine.ts`, `mock-engine.test.ts`) | `packages/core` | `tracked` | Deterministic `MockBreederEngine` (~15–20 Gen 9 species, `ProgressBus`, *Silly Brain*/*Smart Brain*, `SAFE_GUARD`, `[]`, `abstain`) unblocking `B08a`. | `QG2` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2` | Schema & SHA-256 `contract_version` check | `npm run contracts:check` | Exit `0`; `dsl_gbnf_sha256` matches `contracts/dsl.gbnf`; all 6 Draft 2020-12 schemas compile cleanly. |
| `D3` | DSL round-trip, override & fuzzy match tests | `npm run test -w packages/core -- src/dsl` | 20+ canonical cases pass `parseDsl -> BreederQueryIR -> formatDsl`; regional/gender aliases resolve 100%; `SessionSettings` stay immutable. |
| `D4` | Read-only Cypher guard & query compilation tests | `npm run test -w packages/core -- src/compiler` | Rejects `CREATE`/`MERGE`/`SET`/`DELETE`/`DROP` payloads; generates valid parameterized Cypher 25 for all intents/sub-modes. |
| `D5` | `CORE.3-R` 5-invariant ranking & `Top-1` tests | `npm run test -w packages/core -- src/solver/ranking.test.ts` | Order invariance, `shown === (ok ? 1 : 0)`, family dedup, comparator priority, `[]` no-relaxation, `Ditto`/`Manaphy`/`learnLevel===0`/HA-less/regular-80-20/evolved-Mirror-Herb edge cases (`domain-solver-ranking` §4) pass. |
| `D6` | Isomorphic boundary & typecheck verification | `npm run typecheck` | Exit `0`; static import audit confirms zero `fs`/`path`/`crypto`/DOM/`@relate/*`/`wllama` imports in `packages/core`. |
| `D7` | `MockBreederEngine` contract conformance | `npm run test -w packages/core -- src/mock` | Exercises `solved`, `empty`, `abstained`, `error`, `ProgressBus` heartbeats, and `SAFE_GUARD` profile cleanly. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Contract Freeze & Isomorphic Boundary Gate:**
  - **Covers:** `D1`, `D2`, `D6`
  - **Command / Procedure:** `npm run contracts:check && npm run typecheck` + import-boundary check on `packages/core/src/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `contract_version` (`dsl-v1-<12-hex>`) locked; complete untruncated `contracts/prompts.json` passes `max_prompt_tokens + max_gen_tokens <= 768`; zero Node/DOM/WASM/RelateDB runtime imports inside `packages/core`.
- **`QG2` · Full `packages/core` Unit & Solver Suite Gate:**
  - **Covers:** `D3`, `D4`, `D5`, `D6`, `D7`
  - **Command / Procedure:** `npm run test -w packages/core`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass across DSL round-trips, read-only Cypher guard, all `CORE.3-R` ranking & §4 edge-case assertions, UI view-model mapping, and `MockBreederEngine`.
- **`QG3` · Real `data/pokedex.rl` Integration & Edge-Case Gate:**
  - **Covers:** `D3`, `D4`, `D5`
  - **Command / Procedure:** Integration test executing compiled `BreederQueryIR` queries via `packages/relate-node` against `data/pokedex.rl` (1-hop, 2–3 hop, Baby Pokémon `pichu`/`riolu`, `volt-tackle` `light-ball`, regional Everstone `wooper-paldea`/`vulpix-alola`, `ditto`, Mirror Herb, HA, Hatch Boosters, and impossible `[]` bundles).
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; deterministic ranked `SolveResponse` and nonce-wrapped `BrainTop1Payload` verified on real RelateDB data with zero constraint relaxation on `[]`.
- **`QG4` · Offline GBNF Grammar Syntax & Parser Round-Trip Gate:**
  - **Covers:** `D1`
  - **Command / Procedure:** Validate `contracts/dsl.gbnf` deterministically (no undefined non-terminals, valid GBNF EBNF productions), run `parseDsl(formatDsl(ir))` round-trip across 20+ canonical fixtures spanning all 4 intents and edge cases, and assert zero `<thinking` tags in `contracts/prompts.json`. No base GGUF is executed here; the live `llama-cli` GBNF runtime smoke against `qwen3.5-0.8b-base.q4_k_m.gguf` runs in `B04a`/`B04b` `QG3` once `ml/03_export_gguf.sh` exports the base snapshot.
  - **Blocking Threshold (Pass/Fail):** `100%` grammar parses with zero undefined non-terminals, every fixture round-trips to an equivalent `BreederQueryIR`, and `contracts/prompts.json` contains zero `<think>` tags; `parseDsl()` parses every fixture without syntax errors.

---

## 5. Definition of Done (Max 250 words)

- [x] All deliverables `D1..D7` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git).
- [x] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG4` pass with exit code `0`.
- [x] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [x] Zero violations of Section 2.1 *Hard Invariants* (pure isomorphic `packages/core`, strictly read-only Cypher 25, `CORE.3-R` `K = 1` BRAIN payload, zero constraint relaxation or dynamic `pruned` edges on `[]`, deterministic `abstain` short-circuit).
- [x] Handover ready to unblock `step-b03a-synth-pilot`, `step-b03b-synth-full`, `step-b04a-training-pilot`, `step-b04b-training-full`, `step-b05-eval-cli`, `step-b07a1-infra-eyes`, `step-b07a2-infra-brain`, `step-b07b-r2-publish`, `step-b08a-ui-eyes-mock`, `step-b08b-ui-eyes-wasm`, `step-b09a-ui-brain-local`, and `step-b09b-ui-brain-promotion`.