---
id: "step-b01-etl-relate"
title: "B01 · Offline PokéAPI ETL, RelateDB (.rl) & WASM Seed"
kind: "step"
viewer_visibility: "primary"
done: true
okf:
  version: "1.0"
  depends_on:
    - "step-b00-repo-compliance"
  references_domains:
    - "domain-schema-gen9-relate"
    - "domain-licensing-and-ip"
  produces_for:
    - "step-b02-core-dsl-solver"
    - "step-b03a-synth-pilot"
    - "step-b03b-synth-full"
    - "step-b05-eval-cli"
    - "step-b07a1-infra-eyes"
    - "step-b07b-r2-publish"
    - "step-b08a-ui-eyes-mock"
    - "step-b08b-ui-eyes-wasm"
    - "step-b13-submission-release"
elevator_pitch: >
  Builds PokéBreeder's deterministic offline ETL pipeline in Node/TypeScript, compiling Strict
  Generation 9 (Scarlet & Violet plus DLC) breeding data from a commit-pinned PokeAPI/api-data
  submodule into three synchronized outputs: the persistent RelateDB store data/pokedex.rl for
  Node/CLI inspection, a content-addressed compressed seed for browser @relate/relate-wasm OPFS
  hydration, and a typed English entity catalog. Validated by the automated F0.4 suite—including
  15–20 Golden Cypher queries and dual-store parity checks—B01 establishes the verified graph
  foundation consumed by the solver, synthetic data generator, eval harness, and web UI.
---

# B01 · Offline PokéAPI ETL, RelateDB (.rl) & WASM Seed

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Strict Gen 9 domain & RelateDB graph schema spec | `Domain Spec` | `domain-schema-gen9-relate` (`docs/domains/schema-gen9-relate.md` §§1–4) | Read §§1–4; confirm 5 node labels, 4 edge types, overrides, and `F0.4` gate rules. |
| `I2` | Four-tier licensing & IP hygiene constraints | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1–3) | Confirm BSD-3-Clause attribution, zero *flavor text*, and zero media URLs. |
| `I3` | Monorepo scaffold & `npm` workspace scripts | `Artifact` | `step-b00-repo-compliance` (`package.json`, `.gitmodules`, `.gitignore`) | Verify `npm run check:hygiene` passes and `.gitmodules` pins `update = none`. |
| `I4` | Pinned `PokeAPI/api-data` local checkout | `Artifact` | `vendor/pokeapi-api-data/data/api/v2/` & `.../data/schema/` | Run `npm run etl:init-data` (`git submodule update --init --depth 1 --checkout vendor/pokeapi-api-data`). |
| `I5` | RelateDB Node & WASM packages | `Env/Tool` | `@relate/relate` & `@relate/relate-wasm` in `packages/relate-node` / `tools/etl` | Verify `@relate/relate` opens/creates `.rl` files on host OS (or fallback `relate` CLI binary) and run pre-ETL `@relate/relate-wasm` (`^1.5.0`, latest published `1.x` locked in `package-lock.json` during the spike) compatibility spike (`domain-schema-gen9-relate` §4). |

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** `packages/relate-node` (`@relate/relate` Node adapter), `tools/etl/overrides/regional-evolutions.json`, deterministic Node/TS ETL pipeline (`tools/etl/src/*`), `data/pokedex.rl`, `artifacts/db/pokedex-seed-<hash>.json.gz`, `packages/core/src/generated/catalog.ts`, and the `F0.4` automated validation & dual-store parity suite (`tools/etl/validate.test.ts`).
- **Out of Scope (Non-Goals):** Flat DSL syntax, `contracts/dsl.gbnf`, Cypher query compiler, and `CORE.3-R` solver ranking (`B02`); synthetic dataset generation (`B03a`/`B03b`); Cloudflare R2 upload or browser OPFS streaming (`B07a1`/`B07a2`/`B07b`).
- **Hard Invariants:**
  - **Strict Gen 9 (`scarlet-violet`) English-Only Perimeter:** Include only Pokémon varieties with at least one `version_group == "scarlet-violet"` learnset entry and English (`en`) names only (`domain-schema-gen9-relate` §1, §3.2).
  - **100% Offline Determinism:** Zero network requests during `npm run etl:build`; deterministic node/edge ordering so repeated runs emit identical `catalog.ts` and identical `pokedex-seed-<hash>.json.gz` SHA-256 digests.
  - **Zero Protected Media or Creative Text (`domain-licensing-and-ip` §1):** Never extract *flavor text*, sprite paths, official artwork URLs, or audio cries.
  - **Cypher 25 / openCypher Portability:** Use standard Cypher 25 queries and primary-key lookup indexes supported across both `@relate/relate` and `@relate/relate-wasm` (zero APOC/GDS).
  - **Monorepo Isolation:** `packages/relate-node` wraps `@relate/relate` exclusively for Node consumers (`tools/*`, `apps/cli`) and is never imported by `packages/core` or `apps/web`.

### 2.2 Architecture, Data Flow & Integration Notes

`B01` compiles raw PokéAPI JSON trees into a verified dual-store RelateDB graph and lightweight TypeScript catalog (`I1..I5 -> D1..D7`):

1. **Node RelateDB Adapter (`D1` — `packages/relate-node`):**
   - Exposes a thin TypeScript wrapper opening persistent `.rl` stores via `@relate/relate` and implementing the read-only `GraphRunner` contract consumed by `tools/etl`, `tools/synth`, `tools/eval`, and `apps/cli`.
   - Includes the documented fallback path (`domain-schema-gen9-relate` §4) invoking the official `relate` CLI binary via Node `child_process` if a host OS lacks prebuilt native `@relate/relate` bindings, preserving identical `.rl` output.
2. **Schema-Validated Extraction & Post-Processing (`D2`, `D3` — `tools/etl`):**
   - **Stage 1 (Upstream Schema Check):** Validates consumed `vendor/pokeapi-api-data` JSON files against `vendor/pokeapi-api-data/data/schema/` via Ajv/Zod before reading records.
   - **Stage 2 (Strict SV Filtering & Learnset Collapse):** Instantiates `:Pokemon` strictly from `pokemon-species.varieties[]` matching the Strict SV variety and suffix blacklist rules (`domain-schema-gen9-relate` §3.2), collapses `scarlet-violet` learnsets (`level-up`, `machine`, `tutor`, `egg`, preserving `learnLevel = 0` on evolution-learned moves) into single `:LEARNS_MOVE` edges, and injects `pichu -> volt-tackle` (`specialItem: "light-ball"`, `mirrorHerbTransferable: false`).
   - **Stage 3 (Mandatory Domain Overrides):** Applies mono-sex dimorphism `genderRate` fixes (`indeedee-*`, `meowstic-*`, `oinkologne-*`, `basculegion-*`), marks `ursaluna-bloodmoon` `canBreed = false`, enforces `Manaphy/Phione` & `Ditto` rules, binds curated regional/DLC `:EVOLVES_TO` edges (`slowpoke-galar`, `scyther -> kleavor/scizor`, `tandemaus`, `sinistea`, `poltchageist`) and `requiresEverstoneForForm` (`domain-schema-gen9-relate` §3.2) from `tools/etl/overrides/regional-evolutions.json` (`D2`), enforces `requiresStone => requiresItem`, sets special SV `conditionNote` strings (`toxel`, `tyrogue`, etc.), pre-computes `baseStageSlug` / `firstBreedableStageSlug`, and builds English `aliases[]`.
3. **Synchronized Triple Artifact Emission (`D4`, `D5`, `D6`):**
   - `npm run etl:build` (`npm run etl -w tools/etl`, never `"build"` so `build:all` skips ETL) writes all three artifacts in a single deterministic pass:
     - `data/pokedex.rl` (`D4`, tracked in Git) via `packages/relate-node`;
     - `artifacts/db/pokedex-seed-<hash>.json.gz` (`D5`, gitignored, content-addressed by 12-hex SHA-256, `{ schemaVersion, nodes, edges }` JSON with deterministic `mtime = 0` gzip) for browser `@relate/relate-wasm` OPFS hydration;
     - `packages/core/src/generated/catalog.ts` (`D6`, tracked in Git) providing canonical slugs, display names, Egg Groups, Natures, and aliases so `apps/web` and `apps/cli` build cleanly without initializing the PokéAPI submodule.
4. **Automated `F0.4` Verification & Dual-Store Parity (`D7`):**
   - `tools/etl/validate.test.ts` (`npm run etl:validate`) enforces all 5 `F0.4` gates (`domain-schema-gen9-relate` §3.3): schema validity, exact structural counts, domain invariants, hop-distance distribution telemetry, 15–20 Golden Cypher cases, and exact result-set parity between `data/pokedex.rl` (`@relate/relate`) and `pokedex-seed-<hash>.json.gz` loaded into `@relate/relate-wasm` (`new RelateDb()` in-memory in Node; `opfs://` tested in browser Playwright `B07a1`/`B08b`).

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `packages/relate-node/src/{index.ts,index.test.ts}` (+ `package.json`) | `packages/relate-node` | `tracked` | Node/TS `@relate/relate` adapter & read-only `GraphRunner` (with `relate` CLI fallback); `data/pokedex.rl` is opened read-only for all query consumers, write access reserved to `tools/etl`. | `QG2`, `QG3` |
| `D2` | `tools/etl/overrides/regional-evolutions.json` | `tools/etl` | `tracked` | Curated Strict SV regional evolution & `requiresEverstoneForForm` override table (schema per `domain-schema-gen9-relate` §3.2). | `QG1`, `QG2` |
| `D3` | `tools/etl/src/*` (`schema-validator.ts`, `extract.ts`, `postprocess.ts`, `build-stores.ts`, `cli.ts`) | `tools/etl` | `tracked` | Deterministic offline ETL wired to `npm run etl:build` (`domain-schema-gen9-relate` §3.2). | `QG1`, `QG2` |
| `D4` | `data/pokedex.rl` | Root (`data/`) | `tracked` | Persistent RelateDB graph store (5 labels, 4 edges, indexes) committed for CLI & judges. | `QG1`, `QG2`, `QG3` |
| `D5` | `artifacts/db/pokedex-seed-<hash>.json.gz` | Root (`artifacts/db/`) | `gitignored` | Content-addressed compressed deterministic seed for `@relate/relate-wasm` OPFS store, conforming to the normative `PokedexSeedPayload` (`seed-v1`, `packages/core/src/contracts/seed.ts`, scaffolded in `B00`). | `QG1`, `QG2`, `QG3` |
| `D6` | `packages/core/src/generated/catalog.ts` | `packages/core` | `tracked` | Typed canonical entity slugs, display names, Egg Groups, Natures & English aliases. | `QG1`, `QG2`, `QG3` |
| `D7` | `tools/etl/validate.test.ts` | `tools/etl` | `tracked` | Automated `F0.4` Vitest suite (counts, invariants, hop report, 15–20 Golden Cypher, dual-store parity). | `QG2` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Node store open & read-only query smoke | `npm run test -w packages/relate-node` | Opens `data/pokedex.rl` cleanly and executes parameterized Cypher 25 read queries. |
| `D2` | Override schema & endpoint integrity | `npm run etl:validate` | Every entry in `regional-evolutions.json` maps valid Strict SV `:Pokemon` endpoints. |
| `D3` | Upstream PokéAPI JSON Schema check | `npm run etl:build` | Ajv/Zod validates all consumed `vendor/pokeapi-api-data` files with zero errors and zero network calls. |
| `D4` | Persistent `.rl` structural & index check | `npm run etl:validate` | `data/pokedex.rl` exists, opens via `@relate/relate`, contains zero duplicate `slug` keys or orphan nodes. |
| `D5` | Compressed seed integrity & WASM load | `npm run etl:validate` | Gzip decompresses cleanly and hydrates `@relate/relate-wasm` in-memory (`new RelateDb()`) without Cypher errors. |
| `D6` | Typecheck & build without submodule | Clean-worktree `npm run typecheck && npm run build` (prior to `I4` or uninitialized submodule) | `packages/core` and `apps/web` compile with `catalog.ts` even when `vendor/pokeapi-api-data` is uninitialized. |
| `D7` | `F0.4` invariant, Golden Cypher & parity suite | `npm run etl:validate` | Exit `0`; all 5 `F0.4` test groups green; hop-distance histogram logged cleanly. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Offline Reproducibility & Determinism Gate:**
  - **Covers:** `D2`, `D3`, `D4`, `D5`, `D6`
  - **Command / Procedure:** Run `npm run etl:build` twice consecutively with network disabled; compare SHA-256 of `packages/core/src/generated/catalog.ts`, filename/SHA-256 of `artifacts/db/pokedex-seed-<hash>.json.gz`, and node/edge counts of `data/pokedex.rl`.
  - **Blocking Threshold (Pass/Fail):** 100% identical hashes and counts across runs; zero network calls; single command emits all 3 artifacts.
- **`QG2` · `F0.4` Domain Invariant & Dual-Store Parity Gate:**
  - **Covers:** `D1`, `D4`, `D5`, `D6`, `D7`
  - **Command / Procedure:** `npm run etl:validate`
  - **Blocking Threshold (Pass/Fail):** Exit `0`; exact counts (`15` `:EggGroup`, `25` `:Nature`, `3` Hatch Boosters, `1` Ditto); verified dimorphism, `ursaluna-bloodmoon`, `Manaphy/Phione`, `Ditto`, Gen 9 Baby no-Incense, and Light Ball invariants; all 15–20 Golden Cypher cases return identical result sets on `data/pokedex.rl` (`@relate/relate`) and `pokedex-seed-<hash>.json.gz` (`@relate/relate-wasm`).
- **`QG3` · IP Hygiene & Boundary Compliance Gate:**
  - **Covers:** `D1`, `D4`, `D5`, `D6`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit `0`; zero *flavor text*, sprites, artwork, cries, or non-English strings in generated artifacts; `data/pokedex.rl` and `catalog.ts` tracked while `artifacts/db/*.json.gz` stays gitignored.

---

## 5. Definition of Done (Max 250 words)

- [x] All deliverables `D1..D7` created at their exact paths and workspace owners respecting `Git Policy` (`data/pokedex.rl` and `catalog.ts` tracked; `artifacts/db/pokedex-seed-<hash>.json.gz` gitignored).
- [x] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0`.
- [x] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [x] Zero violations of Section 2.1 *Hard Invariants* (Strict Gen 9 English-only scope, zero network dependency during build, zero protected Pokémon media or *flavor text*, strict `packages/relate-node` isolation from `apps/web`).
- [x] Handover ready to unblock `step-b02-core-dsl-solver`, `step-b03a-synth-pilot`, `step-b03b-synth-full`, `step-b05-eval-cli`, `step-b07a1-infra-eyes`, `step-b07b-r2-publish`, `step-b08a-ui-eyes-mock`, `step-b08b-ui-eyes-wasm`, and `step-b13-submission-release`.