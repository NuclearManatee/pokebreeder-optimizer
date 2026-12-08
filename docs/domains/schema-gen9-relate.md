---
id: "domain-schema-gen9-relate"
title: "Domain · Strict Gen 9 Breeding Mechanics & RelateDB Graph Schema"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-licensing-and-ip"
      relation: "constrained_by"
    - target: "domain-dsl-and-contracts"
      relation: "informs"
    - target: "domain-solver-ranking"
      relation: "queried_by"
    - target: "domain-infra-wasm-r2"
      relation: "persisted_via"
  produces_for:
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b03-synthetic-apigen"
    - "step-b05-eval-cli"
    - "step-b07a-infra-wasm"
    - "step-b08-ui-eyes"
    - "step-b13-submission-release"
elevator_pitch: >
  Specifies PokéBreeder's Strict Generation 9 (Scarlet & Violet plus DLC) breeding domain and its
  persistent RelateDB graph schema (5 node labels, 4 relationship types). Compiled offline from a
  commit-pinned PokéAPI submodule in English only, the deterministic TypeScript ETL builds both
  data/pokedex.rl for Node/CLI inspection and a compressed OPFS seed for browser @relate/relate-wasm,
  plus a typed entity catalog. It encodes multi-hop Egg Group bridges, gender-ratio constraints, Baby
  Pokémon unlocks, regional Everstone rules, Ditto mechanics, Mirror Herb toggles, Hidden Abilities,
  and Hatch Boosters—enabling exact Cypher 25 graph traversals verified by automated dual-store
  parity tests.
---

# Domain · Strict Gen 9 Breeding Mechanics & RelateDB Graph Schema

## 1. Scope & Normative Invariants

This document is the frozen domain and graph-schema specification (`F0.1`) for **PokéBreeder** under the **Strict Generation 9 (`scarlet-violet`)** perimeter—covering Pokémon Scarlet & Violet plus *The Teal Mask* and *The Indigo Disk* DLC. It serves as the normative contract for `tools/etl`, `data/pokedex.rl`, the browser OPFS seed, `packages/core`, and dual-store validation (`F0.4`).

### Domain Scope & Explicit Exclusions
* **In Scope:**
  * Strict SV playable roster: Pokémon varieties with at least one learnset entry in `version_group == "scarlet-violet"` (typically ~650–730 varieties, including base stages, evolutions, regional forms, functional gender dimorphisms, and `ditto`).
  * Multi-hop classic Egg Move breeding chains across shared `:EggGroup` nodes (up to `maxHops = 3` by default), respecting gender ratios, Baby Pokémon unlock evolutions, and dynamic evolutionary constraints.
  * Special Gen 9 breeding constraints: `allow_ditto` (default `true`), `allow_mirror_herb` (default `false` to preserve multi-hop graph exploration), `forbid_trade`, `forbid_evo_items`, and `excludedFamilies` (DSL key `exclude:`).
  * Constrained `:EVOLVES_TO` traversals, Regular vs. Hidden Ability inheritance semantics, the 3 Gen 9 Hatch Booster abilities, and the 25 Natures with Everstone guidance.
* **Out of Scope:**
  * Base stats, IVs (0–31), EVs, damage calculations, type-effectiveness matrices, and VGC team coverage.
  * Obsolete or post-breeding items: Gen 3–8 Incenses (removed in Gen 9), Destiny Knot, Power Items, Ability Patch/Capsule, and Nature Mints (Mints appear only as a solver note clarifying they do not alter inherited Nature).
  * Non-SV species, Megas, Gigantamax, Terastal, Totem, and temporary in-battle forms; `inGen9Dex` and `maxGeneration` flags are omitted under the Strict SV perimeter.
  * Protected franchise media and creative text (sprites, cries, official artwork, logos, Pokédex *flavor text*), governed by `domain-licensing-and-ip`.

### Non-Negotiable Invariants
1. **Cypher 25 / openCypher Portability:** All queries and schema definitions must run on both `@relate/relate` (Node) and `@relate/relate-wasm` (browser OPFS) using standard Cypher 25 without APOC or GDS plugins.
2. **English-Only Offline Determinism:** ETL reads exclusively from the commit-pinned `vendor/pokeapi-api-data` submodule (`update = none`) using English (`en`) names only, with zero network calls during build.
3. **Dual-Store Parity:** `data/pokedex.rl` (`@relate/relate`) and the compressed browser seed (`artifacts/db/pokedex-seed-<hash>.json.gz` loaded into `@relate/relate-wasm`) must produce identical results across the full Golden Cypher suite.
4. **Strict Closed Boundary to Solver & UI:** Ranking, deduplication, and `K = 1` Brain payload serialization are governed by `domain-solver-ranking` (`CORE.3-R`, superseding the earlier `K = 5` draft); DSL syntax and `BreederQueryIR` contracts live in `domain-dsl-and-contracts`.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 RelateDB Node Labels (5)

| Label | Primary Key | Properties (Types) | PokéAPI Origin |
| :--- | :--- | :--- | :--- |
| **`:Pokemon`** | `slug` (`STRING`) | `speciesId` (`INT`), `speciesSlug` (`STRING`), `name` (`STRING`), `introducedInGen` (`INT`), `isDefault` (`BOOL`), `isRegional` (`BOOL`), `region` (`STRING \| NULL`), `requiresEverstoneForForm` (`BOOL`), `genderRate` (`INT`, `-1..8`), `canBeMale` (`BOOL`), `canBeFemale` (`BOOL`), `isGenderless` (`BOOL`), `isDitto` (`BOOL`), `isBaby` (`BOOL`), `isLegendary` (`BOOL`), `isMythical` (`BOOL`), `canBreed` (`BOOL`), `hatchCycles` (`INT`), `baseStageSlug` (`STRING`), `firstBreedableStageSlug` (`STRING \| NULL`), `aliases` (`LIST<STRING>`) | `pokemon-species` + filtered `pokemon` varieties + deterministic post-processing |
| **`:EggGroup`** | `slug` (`STRING`) | `name` (`STRING`, canonical EN display name) | `egg-group` + canonical display map (§2.4) |
| **`:Move`** | `slug` (`STRING`) | `name` (`STRING`), `type` (`STRING`), `category` (`"physical" \| "special" \| "status"`), `power` (`INT \| NULL`) | `move` (filtered to moves referenced by Strict SV `:Pokemon`) |
| **`:Ability`** | `slug` (`STRING`) | `name` (`STRING`), `isHatchBooster` (`BOOL`) | `ability` (filtered to abilities referenced by Strict SV `:Pokemon`) + 3-ability booster flag |
| **`:Nature`** | `slug` (`STRING`) | `name` (`STRING`), `increasedStat` (`STRING \| NULL`), `decreasedStat` (`STRING \| NULL`), `isNeutral` (`BOOL`) | `nature` (all 25) |

### 2.2 RelateDB Relationship Types (4)

```cypher
// 1. Egg Group membership (1 or 2 edges per :Pokemon)
(:Pokemon)-[:IN_EGG_GROUP]->(:EggGroup)

// 2. Unified Gen 9 learnset (1 collapsed edge per unique (:Pokemon, :Move) pair)
// methods: non-empty subset of ["level-up", "machine", "tutor", "egg", "light-ball"]
// bestDirectMethod: lowest-cost direct method ("level-up" > "machine" > "tutor"), or null
(:Pokemon)-[:LEARNS_MOVE {
  methods: ["level-up", "egg"],
  isEggMove: true,
  canBeDirectDonor: true,
  bestDirectMethod: "level-up",   // "level-up" | "machine" | "tutor" | null
  learnLevel: 24,                 // min level if "level-up" in methods, else null
  mirrorHerbTransferable: true,   // true iff isEggMove == true and specialItem != "light-ball"
  specialItem: null               // "light-ball" for Pichu Volt Tackle, else null
}]->(:Move)

// 3. Ability slots per variety
(:Pokemon)-[:HAS_ABILITY {
  slot: 1,                        // 1, 2, or 3
  isHidden: false
}]->(:Ability)

// 4. Evolution edges (emitted ONLY when BOTH source and target exist in Strict SV)
(:Pokemon)-[:EVOLVES_TO {
  trigger: "level-up",            // "level-up" | "trade" | "use-item" | "other"
  minLevel: 16,                   // INT | null
  item: null,                     // item slug (evolution stone, held item, or use-item) | null
  requiresTrade: false,
  requiresStone: false,           // true for evolution stones (strict subset of requiresItem)
  requiresItem: false,            // true if ANY evolution stone, use-item, or held item is required
  requiresFriendship: false,
  timeOfDay: null,                // "day" | "night" | "dusk" | null
  genderRequired: null,           // "male" | "female" | null
  conditionNote: null             // short EN note for special SV triggers
}]->(:Pokemon)
```

### 2.3 Indexes & Key Constraints (Cypher 25)
Create primary-key lookup indexes on `slug` for all 5 node labels (`:Pokemon(slug)`, `:EggGroup(slug)`, `:Move(slug)`, `:Ability(slug)`, `:Nature(slug)`), plus secondary indexes on `:Pokemon(canBreed)` and `:Ability(isHatchBooster)` where supported by `@relate/relate`.

### 2.4 Canonical Egg Group Display Map (15 Groups)

| PokéAPI `slug` | Canonical `name` | PokéAPI `slug` | Canonical `name` | PokéAPI `slug` | Canonical `name` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `monster` | `Monster` | `fairy` | `Fairy` | `water2` | `Water 2` |
| `water1` | `Water 1` | `plant` | `Grass` | `ditto` | `Ditto` |
| `bug` | `Bug` | `humanshape` | `Human-Like` | `dragon` | `Dragon` |
| `flying` | `Flying` | `water3` | `Water 3` | `no-eggs` | `Undiscovered` |
| `ground` | `Field` | `mineral` | `Mineral` | `indeterminate` | `Amorphous` |

### 2.5 ETL Build Artifacts (Single Command: `npm run etl:build` -> `npm run etl -w tools/etl`)

| Artifact Path | Git Policy | Consumer / Role |
| :--- | :--- | :--- |
| `data/pokedex.rl` | `tracked` | Persistent RelateDB store via `@relate/relate` (CLI, `tools/synth`, `tools/eval`, Devpost judge inspection). |
| `artifacts/db/pokedex-seed-<12-hex>.json.gz` | `gitignored` (deployed to R2 / RustFS) | Compressed deterministic `{ schemaVersion, nodes, edges }` seed (deterministic gzip `mtime = 0`) streamed into `@relate/relate-wasm` OPFS store; referenced in R2 `manifest.json` (`database.seed`). |
| `packages/core/src/generated/catalog.ts` | `tracked` | Typed canonical entity slugs, display names, and English alias tables for fuzzy matching, UI autocomplete, and anti-hallucination checks without requiring the PokéAPI submodule at web build time. |

### 2.6 Normative Browser Seed Serialization & WASM Hydration Contract

The shared TypeScript interface lives in `packages/core/src/contracts/seed.ts` (written by `B01` `tools/etl/src/build-stores.ts`, read by `B07a` `apps/web/src/infra/workers/relate.worker.ts`):

```ts
export interface PokedexSeedPayload {
  schemaVersion: "seed-v1";
  domainPerimeter: "strict-gen9-scarlet-violet";
  generatedFromCommit: string; // 40-hex vendor/pokeapi-api-data commit SHA
  nodes: {
    pokemon: Record<string, unknown>[];
    eggGroups: Record<string, unknown>[];
    moves: Record<string, unknown>[];
    abilities: Record<string, unknown>[];
    natures: Record<string, unknown>[];
  };
  edges: {
    inEggGroup: Array<{ from: string; to: string }>;
    learnsMove: Array<{ from: string; to: string; props: Record<string, unknown> }>;
    hasAbility: Array<{ from: string; to: string; props: Record<string, unknown> }>;
    evolvesTo: Array<{ from: string; to: string; props: Record<string, unknown> }>;
  };
}
```

**Hydration protocol (`relate.worker.ts` & `tools/etl/validate.test.ts`):** Decompress `.json.gz` (gzip `mtime = 0`), parse JSON, assert `schemaVersion === "seed-v1"`, execute deterministic batched `UNWIND` Cypher `CREATE` statements for all 5 node labels (sorted by `slug`) followed by primary-key lookup indexes and all 4 edge types (sorted by `(from, to)`), then write the OPFS `pokedex.seed_hash` marker upon commit.

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Gen 9 Breeding Mechanics (Solver Ground Truth)
1. **Mother's Species Rule & `no-eggs`:** An egg hatches as `baseStageSlug` of the mother's line (or of the non-Ditto parent when paired with `ditto`). Species linked to `no-eggs` (Legendaries, Mythicals, Paradox Pokémon, Unown, and Baby Pokémon such as `pichu`, `riolu`, `munchlax`) have `canBreed = false`. For Baby Pokémon, Egg Moves are resolved on `baseStageSlug` (`pichu`) while breeding requires evolving via `:EVOLVES_TO` to `firstBreedableStageSlug` (`pikachu`).
2. **Classic Egg Move Chains (`allow_mirror_herb = false`, `maxHops = 3`):**
   * **Target (`T`):** `baseStageSlug(T)` has `isEggMove = true` for `M`; `firstBreedableStageSlug(T)` has `canBreed = true` and `canBeFemale = true`.
   * **Source (`A`):** `canBreed = true`, `canBeMale = true`, `canBeDirectDonor = true` for `M` (`level-up`, `machine`, or `tutor` in `scarlet-violet`), sharing at least one `:EggGroup` with the next node.
   * **Intermediate Bridge (`B_i`):** `canBreed = true`, `canBeMale = true`, `canBeFemale = true`, sharing an `:EggGroup` with both neighbors, and holding a `:LEARNS_MOVE` edge to `M` (`isEggMove = true` or `canBeDirectDonor = true`).
   * **Gender Ratios (`genderRate` in eighths):**
     * `-1` (*Genderless*): `canBeMale = false`, `canBeFemale = false` — pairs with `ditto` only; excluded from classic Egg Move chains.
     * `0` (*100% Male*): `canBeMale = true`, `canBeFemale = false` — valid source (`A`), never bridge or classic target.
     * `1..7` (*Mixed*): `canBeMale = true`, `canBeFemale = true` — valid source, bridge, or target.
     * `8` (*100% Female*): `canBeMale = false`, `canBeFemale = true` — valid target (`T`), never source or bridge.
3. **Ditto (`allow_ditto = true` default):** Pairs with any `:Pokemon` where `canBreed = true` and `isDitto = false` (including `genderRate = -1` and `0`). Ditto **never transfers Egg Moves**; it enables eggs for genderless/male-only species, Hidden Ability inheritance from male/genderless parents, and Nature inheritance via Everstone. **`Ditto + Ditto` and `target: ditto` are strictly prohibited** (Ditto cannot hatch Ditto eggs).
   * **Manaphy & Phione Special Lineage:** If present in the Strict SV learnset filter, `manaphy` + `ditto` produces a `phione` egg (not `manaphy`), `phione` does **not** evolve into `manaphy`, and `phione` + `ditto` produces `phione`. Encode this explicitly so the solver never treats `manaphy` as hatchable from `phione` or via an evolution edge.
4. **Mirror Herb & Light Ball:**
   * When `allow_mirror_herb = true` and `T` (`baseStageSlug`) has `mirrorHerbTransferable = true` for `M`, **any** Strict SV `:Pokemon` with `canBeDirectDonor = true` for `M` (respecting active exclusion/evolution constraints) is a valid 0-breeding-hop Picnic donor—ignoring Egg Groups, gender, and `no-eggs` on the donor.
   * **Light Ball Exception:** `pichu -> volt-tackle` is tagged `methods: ["light-ball"]`, `mirrorHerbTransferable: false`, `specialItem: "light-ball"` (cannot use Mirror Herb; requires a Pikachu/Raichu parent holding a Light Ball).
5. **Abilities, Hatch Boosters & Natures:**
   * Standard abilities pass from the mother (or non-Ditto parent) at ~80%. Hidden Abilities (`isHidden = true`) pass at 60% **only** from the mother or from a male/genderless parent paired with `ditto` (0% from a male paired with a non-HA female). Male cross-species Egg Move donors do not need the HA.
   * Exactly 3 abilities carry `isHatchBooster = true`: `flame-body`, `magma-armor`, and `steam-engine`. Estimated hatch steps are `hatchCycles * 128` (halved with a Hatch Booster in party).
   * All 25 `:Nature` nodes are species-independent. Everstone is not a standalone DSL boolean; the solver automatically advises equipping Everstone when a target Nature is requested (noting Mints do not change inherited Nature) or when `T.requiresEverstoneForForm = true`.
   * *Gen 9 Picnic Terminology Note:* Generation 9 breeding takes place at a **Picnic Basket** (accelerated by *Egg Power* sandwiches) rather than a legacy Day Care / Nursery, so solver notes and UI copy remain accurate for Gen 9 players without bloating Task B prompts.

### 3.2 Deterministic ETL Pipeline Rules (`tools/etl`)
1. **Variety Inclusion Filter:**
   * Discard `pokemon-form` as graph nodes; instantiate `:Pokemon` exclusively from `pokemon-species.varieties[]`.
   * Retain a variety iff **both** conditions hold:
     1. `is_default == true`, **or** its primary `pokemon-form` has `is_battle_only == false && is_mega == false` AND its slug does not match the non-permanent/event suffix blacklist: `-gmax`, `-totem`, `-cap`, `-cosplay`, `-starter`, `-eternamax`, `-terastal`, `-stellar`, `-busted`, `-zen`, `-school`, `-meteor`, `-ash`, `-build`, `-mode`.
     2. Its `moves[]` contains at least one `version_group_details` entry with `version_group.name == "scarlet-violet"`.
2. **Learnset Collapse & `volt-tackle` Injection:** Extract only `version_group.name == "scarlet-violet"` entries with `move_learn_method.name` in `{"level-up", "machine", "tutor", "egg"}`; collapse into a single `:LEARNS_MOVE` edge per `(pokemon, move)` pair. For evolution-learned moves (`level_learned_at === 0` in PokéAPI), retain `"level-up"` in `methods`, keep `canBeDirectDonor = true` and `bestDirectMethod = "level-up"`, and store **`learnLevel = 0`** (distinct from `null`, which applies only when `"level-up"` is absent). Inject `pichu -> volt-tackle` with `methods: ["light-ball"]`, `isEggMove: true`, `canBeDirectDonor: false`, `mirrorHerbTransferable: false`, `specialItem: "light-ball"`.
3. **Mandatory Post-Processing Overrides:**
   * **Mono-Sex Dimorphisms & `ursaluna-bloodmoon`:** Override `genderRate = 0` (`canBeMale = true, canBeFemale = false`) on `indeedee-male`, `meowstic-male`, `oinkologne-male`, `basculegion-male`; override `genderRate = 8` (`canBeMale = false, canBeFemale = true`) on `indeedee-female`, `meowstic-female`, `oinkologne-female`, `basculegion-female`. Set **`canBreed = false`** (with `no-eggs` semantics) on **`ursaluna-bloodmoon`**, because PokéAPI stores `egg_groups` at species level (`ursaluna` = `Field`) and would otherwise falsely mark Bloodmoon Ursaluna breedable.
   * **Regional Evolutions (`tools/etl/overrides/regional-evolutions.json`, curated Strict SV overrides derived against `vendor/pokeapi-api-data`):** Bind regional `:EVOLVES_TO` edges (`meowth-galar -> perrserker`, `wooper-paldea -> clodsire`, `vulpix-alola -> ninetales-alola`, `qwilfish-hisui -> overqwil`, `basculin-white-striped -> basculegion-male/female`, `slowpoke-galar -> slowbro-galar` via `galarica-cuff` [`requiresItem: true`], `slowpoke-galar -> slowking-galar` via `galarica-wreath` [`requiresItem: true`], `scyther -> kleavor` via `black-augurite` [`requiresItem: true, requiresTrade: false`] vs. `scyther -> scizor` via `metal-coat` [`requiresTrade: true, requiresItem: true`], and genderless Ditto-only form lines `tandemaus -> maushold`, `sinistea -> polteageist`, `poltchageist -> sinistcha`) and set `isRegional = true`, `region`, and `requiresEverstoneForForm = true` on regional forms whose `baseStageSlug` is itself non-Paldea regional (`alola`, `galar`, `hisui`)—excluding evolved-only regional forms from non-regional base stages (`raichu-alola`, `goodra-hisui`, `lilligant-hisui`, `decidueye-hisui`, `avalugg-hisui`), which hatch as the standard base stage even with Everstone. Frozen file schema:

     ```ts
     interface RegionalOverridesFile {
       schemaVersion: "overrides-v1";
       evolutionEdges: Array<{
         from: string;
         to: string;
         trigger: "level-up" | "trade" | "use-item" | "other";
         minLevel?: number | null;
         item?: string | null;
         requiresTrade: boolean;
         requiresStone: boolean;
         requiresItem: boolean;
         requiresFriendship?: boolean;
         timeOfDay?: "day" | "night" | "dusk" | null;
         genderRequired?: "male" | "female" | null;
         conditionNote?: string | null;
       }>;
       formFlags: Array<{
         slug: string;
         isRegional: boolean;
         region: "alola" | "galar" | "hisui" | "paldea";
         requiresEverstoneForForm: boolean;
       }>;
     }
     ```
   * **Strict SV Evolution Integrity & Special Notes:** Emit `:EVOLVES_TO` only if both endpoints survived the Strict SV filter. Set `requiresStone = true => requiresItem = true` (so `forbid_evo_items` filters cleanly on `requiresItem = false`). Populate concise English `conditionNote` strings for special SV evolutions (*Pawmo*, *Bramblin*, *Rellor*, *Finizen*, *Bisharp -> Kingambit*, *Primeape -> Annihilape*, *Gimmighoul -> Gholdengo*, *Dipplin -> Hydrapple*, *Toxel -> Toxtricity* [nature-dependent form], *Tyrogue -> Hitmonlee / Hitmonchan / Hitmontop* [Attack vs. Defense stat comparison]).
   * **Lineage Pre-Computation & Aliases:** Compute `baseStageSlug` and `firstBreedableStageSlug` for every `:Pokemon`; populate English `aliases[]` covering natural regional/gender word orders (`"Alolan Vulpix"` -> `vulpix-alola`, `"Paldean Wooper"` -> `wooper-paldea`, `"Galarian Meowth"` -> `meowth-galar`, `"Hisuian Growlithe"` -> `growlithe-hisui`, `"Female Indeedee"` -> `indeedee-female`).

### 3.3 Mandatory Ingestion Validation & Quality Gates (`F0.4` — `tools/etl/validate.test.ts`)
1. **Upstream Schema Validation:** Validate consumed `PokeAPI/api-data` JSON files against `data/schema/` (Ajv/Zod) before transformation.
2. **Structural Counts & Referential Integrity:**
   * Store opens cleanly via `@relate/relate`; zero duplicate `slug` keys across all 5 labels.
   * Exact counts: **`15`** `:EggGroup`, **`25`** `:Nature`, **`3`** `:Ability` with `isHatchBooster = true`, **`1`** `:Pokemon` with `isDitto = true`.
   * Zero orphan `:Pokemon` without `:IN_EGG_GROUP`, zero `:EVOLVES_TO` pointing outside Strict SV, zero non-English strings, zero prohibited IP/flavor-text properties.
3. **Domain Invariant Property Checks:**
   * `canBreed == false` iff linked to `no-eggs`.
   * `canBeMale`, `canBeFemale`, and `isGenderless` strictly match `genderRate` (including verified dimorphism overrides).
   * `requiresStone == true` implies `requiresItem == true` on every `:EVOLVES_TO`.
   * `mirrorHerbTransferable == false` on `pichu -> volt-tackle` and `true` on all other `isEggMove == true` edges.
   * Every `:Pokemon` has `hatchCycles > 0` and a valid `baseStageSlug` referencing an existing `:Pokemon`.
   * All Strict SV Baby Pokémon (`pichu`, `azurill`, `chingling`, `bonsly`, `happiny`, `munchlax`, `riolu`, etc.) resolve to a valid `baseStageSlug` and `firstBreedableStageSlug` with **zero Incense item dependencies** (Incenses removed in Gen 9).
   * `ursaluna-bloodmoon` has `canBreed === false`; `ditto` cannot target itself; `manaphy`/`phione` (if in roster) carry zero `phione -> manaphy` `:EVOLVES_TO` edges.
4. **Hop-Distance Distribution Report:** Compute and log the exact histogram of minimum classic breeding hops (`1-hop`, `2-hop`, `3-hop`, `4+-hop`, `Mirror-Herb-only`, `unreachable`) across all Strict SV `(Pokemon, EggMove)` pairs to empirically validate coverage under `maxHops = 3`.
5. **Golden Cypher Suite (15–20 Fixed Cases) & Dual-Store Parity:** Execute 15–20 deterministic Cypher cases covering 1-hop and 2–3-hop chains, `forbid_trade` / `forbid_evo_items` pruning, Baby Pokémon (`pichu`, `riolu`), regional Everstone forms (`wooper-paldea` vs. `wooper`, `vulpix-alola`), `ditto` with genderless/male-only targets, Mirror Herb vs. `volt-tackle`, Hidden Abilities, Hatch Boosters, Nature lookup, and intentional empty (`[]`) bundles—asserting identical result sets between `data/pokedex.rl` (`@relate/relate`) and `pokedex-seed-<12-hex>.json.gz` loaded into `@relate/relate-wasm` (in-memory `new RelateDb()` in Node Vitest `validate.test.ts`; `opfs://` parity verified in browser Playwright during `B07a`/`B08`).

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Single-Writer Lock Collision:** `@relate/relate` allows one writable open per `.rl` file. Query consumers (`B03`, `B05`, `apps/cli`, `B02` integration tests) must open `data/pokedex.rl` in **read-only mode** through `packages/relate-node`; write access is reserved strictly to `tools/etl` (`B01`). Guardrail: a second writable open fails fast with a typed error instead of hanging.
* **PokéAPI Species-Level Gender Quirk:** Because `pokemon-species` assigns `gender_rate: 4` (50/50) to dimorphic lines (`indeedee`, `meowstic`, `oinkologne`, `basculegion`), skipping the ETL gender override would allow female-only varieties as male donors or male-only varieties as mothers. Guardrail: enforce explicit overrides in ETL and verify them inside `F0.4` property tests.
* **Cross-Dexit Ghost Evolution Edges:** PokéAPI `evolution_chain` trees contain regional branches whose target evolutions do not exist in Scarlet & Violet. Guardrail: emit `:EVOLVES_TO` strictly when **both** endpoints pass the Strict SV learnset filter and verify zero dangling endpoints in `validate.test.ts`.
* **Baby Pokémon Egg Move Resolution Split:** Egg Moves belong to the baby stage (`pichu`, `riolu`, `munchlax`), which is in `no-eggs` (`canBreed = false`), while actual breeding occurs on `firstBreedableStageSlug` (`pikachu`, `lucario`, `snorlax`). Guardrail: always read `isEggMove` on `baseStageSlug` and validate `canBreed` / `canBeFemale` / `:IN_EGG_GROUP` on `firstBreedableStageSlug`.
* **Native Prebuilt Binary Fallback for `@relate/relate`:** If a local or Docker OS lacks a prebuilt `@relate/relate` native binding during ETL spike testing, fall back without introducing Python by invoking the official `relate` CLI binary via Node `child_process` while preserving identical `.rl` output and parity tests.
* **Pre-ETL `@relate/relate-wasm` (`^1.5.0`, latest published `1.x` locked in `package-lock.json` during the `B01` spike) Verification Spike:** Before finalizing `tools/etl` and `packages/core` Cypher templates, execute a lightweight compatibility spike on `@relate/relate-wasm` verifying bundle size, Vite `?url` loading under `COEP: require-corp`, `RelateDb.open("opfs://...")` inside a Web Worker, and Cypher 25 feature support (`OPTIONAL MATCH`, variable-length paths, `UNWIND`, `LIST<STRING>`, and primary-key indexes). Fallback: if the WASM build lacks variable-length paths, `LIST<STRING>` indexing, or `opfs://`, `packages/core/src/compiler/` expands paths explicitly into fixed-hop unions (1-hop / 2-hop / 3-hop) and the spike records the limitation; `B01`/`B02` must not stall.
* **Non-Paldea Regional Form Hatching Trap:** Hatching an Alolan, Galarian, or Hisuian parent in Paldea without an Everstone produces the native Paldean/base species instead of the regional form. Guardrail: set `requiresEverstoneForForm = true` on non-Paldea regional varieties whose `baseStageSlug` is itself non-Paldea regional in ETL (excluding evolved-only regional forms from non-regional base stages such as `raichu-alola` or `goodra-hisui`, per §3.2) so `packages/core` automatically injects the Everstone rule into solver `NOTES`.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b01-etl-relate` (B01):** Implements `tools/etl`, `tools/etl/overrides/regional-evolutions.json`, `npm run etl:build`, and the `F0.4` validation & dual-store parity suite (`tools/etl/validate.test.ts`).
* **`step-b02-core-dsl-solver` (B02):** Consumes `packages/core/src/generated/catalog.ts` and compiles read-only Cypher 25 queries against the 5-node / 4-edge schema.
* **`step-b03-synthetic-apigen` (B03):** Samples valid and intentionally impossible Gen 9 queries directly from `data/pokedex.rl` during Program-First generation and Stage 2 APIGen execution checks.
* **`step-b05-eval-cli` (B05):** Runs headless CLI queries and Golden Eval execution equivalence checks against `data/pokedex.rl` via `packages/relate-node`.
* **`step-b07a-infra-wasm` (B07a):** Publishes `artifacts/db/pokedex-seed-<12-hex>.json.gz` to R2/RustFS under `manifest.json` (`database.seed`) and hydrates `@relate/relate-wasm` in OPFS.
* **`step-b08-ui-eyes` (B08):** Queries the hydrated WASM store via `BreederEnginePort` / Cypher Console and uses `catalog.ts` for Guided Terminal autocomplete.
* **`step-b13-submission-release` (B13):** Re-runs offline ETL and `tools/etl/validate.test.ts` during `B13-PRE` to certify reproducibility and persistent `data/pokedex.rl` delivery.