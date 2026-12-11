---
id: "domain-solver-ranking"
title: "Domain · Deterministic Solver Ranking, Deduplication & Top-1 BRAIN Payload"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-schema-gen9-relate"
      relation: "depends_on"
    - target: "domain-dsl-and-contracts"
      relation: "consumes_ir_from"
    - target: "domain-ui-decoupling"
      relation: "feeds_ui_via"
    - target: "domain-synthetic-apigen"
      relation: "grounds"
  produces_for:
    - "step-b02-core-dsl-solver"
    - "step-b03a-synth-pilot"
    - "step-b03b-synth-full"
    - "step-b05-eval-cli"
    - "step-b08a-ui-eyes-mock"
    - "step-b08b-ui-eyes-wasm"
    - "step-b09a-ui-brain-local"
    - "step-b09b-ui-brain-promotion"
elevator_pitch: >
  Defines PokéBreeder's deterministic deduplication, five-key lexicographic ranking, and Top-1
  BRAIN payload architecture ("Full in MEMORY, Top-1 in BRAIN"). Running identically across RelateDB
  Node and browser WASM runtimes, the TypeScript solver collapses redundant evolutionary lineages,
  ranks all valid breeding chains, evolution paths, and egg bridges without ever relaxing user
  constraints, and exposes the complete sorted set to the MEMORY UI. Simultaneously, it serializes
  at most one action-oriented solution inside a nonce-delimited payload for the 0.8B local LLM,
  preventing entity-mixing hallucinations and keeping WASM prefill latency predictable on
  constrained devices.
---

# Domain · Deterministic Solver Ranking, Deduplication & Top-1 BRAIN Payload

## 1. Scope & Normative Invariants

This document is the frozen specification (`CORE.3-R`) governing evolutionary family deduplication, deterministic lexicographic ranking, empty-result handling, and the **Top-1 (`K = 1`) BRAIN payload contract** inside `packages/core` (isomorphic TypeScript shared across the Browser Worker, Node CLI, Synthetic Execution Checker, and Eval Harness). It permanently supersedes the earlier the frozen domain spec draft (`K = 5`).

### Core Architectural Principle: "Full in MEMORY, Top-1 in BRAIN"
Passing multiple ranked options into a quantized sub-billion model (`Qwen3.5-0.8B` in `Q4_K_M` / `Q3_K_M` via `wllama`) induces cross-option entity mixing, inconsistent prose length during fine-tuning, and context/latency pressure under tight WASM budgets (notably iOS `n_ctx = 768–1024`). Decoupling UI completeness from LLM input resolves all three issues:
1. **RelateDB + TS Solver (`packages/core`)** computes, deduplicates, and deterministically sorts **100%** of valid solutions.
2. **MEMORY (Graph Viewer + Result Cards)** receives the **full ranked list** (`solutions`) and highlights the Top-1 route by default while exposing all valid alternatives.
3. **BRAIN (Task B · `Qwen3.5-0.8B`)** receives **strictly 1 solution (`shown = 1`)** when solutions exist, **`0` solutions (`shown = 0`)** when the result is empty, and is **never invoked** on `intent = "abstain"` (short-circuited by the deterministic static refusal pool).

### Non-Negotiable Invariants
1. **Zero Randomness / Cross-Runtime Determinism:** Identical `(BreederQueryIR, .rl state)` inputs must produce byte-identical ranked arrays and `BrainTop1Payload` outputs across Node (`@relate/relate`), Browser WASM (`@relate/relate-wasm`), Synthetic Pipeline, and Eval Harness. Zero use of `Math.random()`, JS object key iteration order, or unsorted Cypher return order.
2. **No Constraint Relaxation & No Dynamic `pruned` Edges (v1):** If zero solutions satisfy all active constraints (`forbid_trade`, `forbid_evo_items`, `allow_mirror_herb`, `allow_ditto`, `excludedFamilies`, `maxHops`), the solver returns `status: "empty"` (`solutions: []`, `total_solutions: 0`, `shown: 0`) with an explicit `emptyReason`. It never silently drops constraints to fabricate a fallback and does not compute dynamic `pruned` graph edges in v1.
3. **Total Order Guarantee:** Every ranking comparator ends with a strict unique-key tie-breaker (`speciesId`, `slug`, full chain slug tuple) so no two distinct solutions can ever tie.
4. **Honest Deduplicated `total_solutions` Count:** `total_solutions` always equals `solutions.length` (the count of **deduplicated** ranked entries shown in *MEMORY*), never the raw pre-deduplication count of evolutionary stages.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 TypeScript Output Contract (`packages/core/src/contracts/`)

```ts
export interface SolveResponse {
  intent: "breeding_plan" | "evolution_path" | "egg_bridge";
  status: "ok" | "empty";
  total_solutions: number;          // deduplicated count (= solutions.length)
  solutions: RankedSolution[];      // FULL ranked list -> MEMORY (Graph + Cards)
  brainPayload: BrainTop1Payload;   // STRICTLY 0 or 1 solution -> Task B LLM
  emptyReason?: string;             // populated iff status === "empty"
}

export interface BrainTop1Payload {
  intent: "breeding_plan" | "evolution_path" | "egg_bridge";
  status: "ok" | "empty";
  total_solutions: number;          // count of deduplicated options in MEMORY
  shown: 0 | 1;                     // ALWAYS 1 when status === "ok", 0 when "empty"
  active_constraints: string[];     // e.g. ["forbid_trade=true", "allow_mirror_herb=false"]
  top_solution: ActionSolution | null;
  notes: string[];                  // deterministic domain rules (HA, Nature/Everstone, Hatch steps)
  empty_reason: string | null;
}
```

### 2.2 Action-Oriented Serialization for Task B (`Qwen3.5-0.8B`)

To eliminate `donor <-> target` role-inversion hallucinations on a 0.8B model, `brainPayload` is serialized into compact **action-oriented text** enclosed in dynamic anti-injection nonce delimiters (`<SOLVER_RESULT nonce="<6-hex>">...</SOLVER_RESULT>`) rather than an abstract column table.

**Example A — `status: "ok"`, `total_solutions: 14`, `shown: 1` (1-hop classic chain):**
```text
<SOLVER_RESULT nonce="a7f3c9">
INTENT: breeding_plan
STATUS: ok
TOTAL_SOLUTIONS: 14 (showing best 1; remaining 13 available in Eyes)
ACTIVE_CONSTRAINTS: allow_mirror_herb=false, allow_ditto=true, forbid_trade=true
BEST_OPTION [1-hop, level-up]:
  STEP 1 (Donor): Male Horsea (learns Dragon Dance at lv 30)  # or `(learns <Move> on evolution)` when learnLevel === 0 (never "at lv 0")
  STEP 2 (Breed): Male Horsea + Female Squirtle [Egg Group: Water 1] -> Egg: Squirtle (Dragon Dance)
NOTES:
  - Hatch time: ~5,120 steps (2,560 steps with a Flame Body / Magma Armor / Steam Engine Pokémon in party).
</SOLVER_RESULT>
```

**Example B — `status: "ok"`, `total_solutions: 3`, `shown: 1` (2-hop chain + Hidden Ability + Nature):**
```text
<SOLVER_RESULT nonce="d41e08">
INTENT: breeding_plan
STATUS: ok
TOTAL_SOLUTIONS: 3 (showing best 1; remaining 2 available in Eyes)
ACTIVE_CONSTRAINTS: allow_mirror_herb=false, allow_ditto=true, target_ability=rain-dish (hidden), target_nature=modest
BEST_OPTION [2-hop, level-up]:
  STEP 1 (Donor): Male Axew (learns Dragon Dance at lv 36)
  STEP 2 (Bridge): Male Axew + Female Horsea [Egg Group: Dragon] -> Egg: Male Horsea (Dragon Dance)
  STEP 3 (Final Breed): Male Horsea (Dragon Dance) + Female Squirtle (Hidden Ability: Rain Dish) [Egg Group: Water 1] -> Egg: Squirtle (Dragon Dance, 60% Rain Dish)
NOTES:
  - Hidden Ability rule: Mother Squirtle (or non-Ditto parent paired with Ditto) must already have Rain Dish (60% pass rate).
  - Nature rule: Give an Everstone to the parent (or Ditto) with Modest nature; Nature Mints do not change inherited nature.
</SOLVER_RESULT>
```

**Example C — `status: "empty"`, `total_solutions: 0`, `shown: 0`:**
```text
<SOLVER_RESULT nonce="9b22f1">
INTENT: breeding_plan
STATUS: empty
TOTAL_SOLUTIONS: 0 (showing 0)
ACTIVE_CONSTRAINTS: allow_mirror_herb=false, forbid_trade=true, forbid_evo_items=true
EMPTY_REASON: No valid breeding chain satisfies all active constraints within 3 hops (Pikachu/Raichu line requires Light Ball for Volt Tackle; Mirror Herb cannot transfer Volt Tackle).
</SOLVER_RESULT>
```

**Example D — `evolution_path` (`status: "ok"`):**
```text
<SOLVER_RESULT nonce="3c8a10">
INTENT: evolution_path
STATUS: ok
TOTAL_SOLUTIONS: 2 (showing best 1; remaining 1 available in Eyes)
ACTIVE_CONSTRAINTS: forbid_trade=true, forbid_evo_items=false
BEST_OPTION [1 step, item]:
  STEP 1 (Evolve): Scyther -> Kleavor (use Black Augurite; no trade required)
NOTES:
  - Trade evolutions are excluded by active constraints.
</SOLVER_RESULT>
```

**Example E — `egg_bridge` (`status: "ok"`):**
```text
<SOLVER_RESULT nonce="7e4b21">
INTENT: egg_bridge
STATUS: ok
TOTAL_SOLUTIONS: 9 (showing best 1; remaining 8 available in Eyes)
ACTIVE_CONSTRAINTS: forbid_trade=false, forbid_evo_items=false
BEST_OPTION [bidirectional, 50/50 gender]:
  BRIDGE: Squirtle [Egg Groups: Monster, Water 1] (base stage, ~5,120 hatch steps)
NOTES:
  - Bidirectional bridge: can act as female to receive an Egg Move from Monster, then male offspring passes it into Water 1.
</SOLVER_RESULT>
```

**Example F — `breeding_plan` Hatch Booster (`hatch_booster: true`):**
```text
<SOLVER_RESULT nonce="5a19f0">
INTENT: breeding_plan
STATUS: ok
TOTAL_SOLUTIONS: 12 (showing best 1; remaining 11 available in Eyes)
ACTIVE_CONSTRAINTS: forbid_trade=false, forbid_evo_items=false
BEST_OPTION [standard ability, base stage]:
  HATCH_BOOSTER: Fletchinder (Ability: Flame Body — standard slot, halves egg hatch steps in party)
NOTES:
  - Keep one Flame Body, Magma Armor, or Steam Engine Pokémon in your party while hatching (effect does not stack).
</SOLVER_RESULT>
```

**Example G — `breeding_plan` Nature Lookup (`nature_up` / `nature_down` / `nature`):**
```text
<SOLVER_RESULT nonce="1f9d44">
INTENT: breeding_plan
STATUS: ok
TOTAL_SOLUTIONS: 1 (showing best 1)
ACTIVE_CONSTRAINTS: none
BEST_OPTION [nature]:
  NATURE: Jolly (+Speed, -Sp. Atk)
NOTES:
  - Equip an Everstone on a parent (or Ditto) with Jolly nature to pass it 100%; Nature Mints do not change inherited nature.
</SOLVER_RESULT>
```

**Example H — `breeding_plan` Compatibility / `partner:` (`status: "ok"`):**
```text
<SOLVER_RESULT nonce="8b0e52">
INTENT: breeding_plan
STATUS: ok
TOTAL_SOLUTIONS: 1 (showing best 1)
ACTIVE_CONSTRAINTS: allow_ditto=true
BEST_OPTION [compatible pair]:
  PAIR: Horsea + Squirtle [Shared Egg Group: Water 1] -> Offspring species follows the female parent
NOTES:
  - Both parents must have opposite genders (or pair one with Ditto).
</SOLVER_RESULT>
```

*Note: In `packages/core/src/solver/brain-payload.ts`, generate 6-hex nonces strictly via isomorphic Web Crypto `globalThis.crypto.getRandomValues` (never `node:crypto`).*

### 2.3 Task B Prose Contract
* **`status == "ok"` and `total_solutions == 1`:** Explain `BEST_OPTION` and relevant `NOTES` concisely (target ~45–80 tokens).
* **`status == "ok"` and `total_solutions > 1`:** Present `BEST_OPTION` as the recommended route and append a brief closing cue referencing `total_solutions` (e.g., *"This is the top option out of 14 valid routes—open the MEMORY panel to inspect the rest."*).
* **`status == "empty"`:** State clearly that no valid route satisfies all active constraints, cite `EMPTY_REASON`, and **never** invent unverified donors or silently relax constraints.
* **`intent == "abstain"`:** Bypass solver and Task B entirely; return a deterministic entry from the static refusal pool (~12 pre-written templates).

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Evolutionary Family Deduplication

Before building *MEMORY* cards or extracting `top_solution`, redundant evolutionary stages from the same lineage are collapsed using the pre-computed `baseStageSlug` property from `domain-schema-gen9-relate`. Because regional forms carry distinct `baseStageSlug` values (e.g., `vulpix` vs. `vulpix-alola`, `wooper` vs. `wooper-paldea`), regional lineages remain independent candidate families.

| Intent / Query Subtype | Deduplication Key | Retention Rule |
| :--- | :--- | :--- |
| **`breeding_plan` (Egg Move chain / Mirror Herb)** | `baseStageSlug(sourceDonor)` | Among all valid paths starting from the same donor family (e.g., `horsea`, `seadra`, `kingdra`, or alternate bridges from the same donor line), retain **only the single highest-ranked path** per §3.3.1. |
| **`breeding_plan` (Hatch Booster lookup — no target move)** | `baseStageSlug(pokemon)` | Among stages in the same family with `isHatchBooster == true`, retain **only the single easiest-to-obtain stage** per §3.3.4. |
| **`breeding_plan` (Direct Nature / Ability / Ditto / `partner:` plan — no Egg Move)** | `target.slug` (or `target.slug + partner.slug` for `partner:`) | Single resolved plan (`total_solutions = 1` if compatible/valid, `0` with `EMPTY_REASON` if invalid/incompatible). |
| **`evolution_path`** | Canonical ordered slug tuple `path.map(n => n.slug).join(">")` | Retain all distinct valid evolution paths between source and target (or reachable stages), ranked per §3.3.2. |
| **`egg_bridge`** | `baseStageSlug(pokemon)` | Among stages in the same family belonging to both `:EggGroup` nodes, retain **only the single highest-ranked breedable stage** per §3.3.3. |

### 3.2 Shared Helper: Evolutionary Edge Friction (`edgeFriction`)

Evaluated across **every** `:EVOLVES_TO` edge required in a solution—source donor unlock, intermediate bridge unlocks, and `firstBreedableStageSlug(target)` unlock when the target is a Baby Pokémon:

| Friction Score | Condition on `:EVOLVES_TO` |
| :---: | :--- |
| `0` | No evolution required (stage is already `baseStageSlug` or directly obtainable base stage) |
| `1` | Plain level-up (`trigger == "level-up"`, no friendship, time-of-day, gender, item, trade, or special `conditionNote`) |
| `2` | Conditional evolution (`requiresFriendship == true`, `timeOfDay != null`, `genderRequired != null`, or `trigger == "other"` / non-null `conditionNote`) |
| `3` | Item or Stone evolution (`requiresItem == true`, including `requiresStone == true`, when `forbid_evo_items == false`) |
| `4` | Trade evolution (`requiresTrade == true`, when `forbid_trade == false`) |

Aggregate chain evolutionary friction is represented by the ascending tuple `(maxEdgeFriction, totalEvoSteps)`.

### 3.3 Deterministic Lexicographic Comparators (All Ascending)

#### 3.3.1 `breeding_plan` — Egg Move Chains & Mirror Herb Transfer (5-Key Tuple)
For each candidate path $P = [N_0\text{ (donor)}, N_1\text{ (bridge}_1\text{)}, \dots, N_k\text{ (target)}]$:

1. **Key 1 — Breeding Hop Count (`hopCount`):**
   * `0`: Native learnset on the target's line **or** Mirror Herb Picnic transfer (`allow_mirror_herb == true` and `mirrorHerbTransferable == true`).
   * `1`: Direct classic breeding ($A \to T$, shared `:EggGroup`).
   * `2`: Classic chain with 1 intermediate bridge ($A \to B_1 \to T$).
   * `3`: Classic chain with 2 intermediate bridges ($A \to B_1 \to B_2 \to T$, bounded by `maxHops`, default `3`).
2. **Key 2 — Donor Learn Method Cost (`donorMethodRank`):**
   Derived from `(:Pokemon)-[:LEARNS_MOVE]->(:Move)` on source donor $N_0$:
   * `0`: `bestDirectMethod == "level-up"`
   * `1`: `bestDirectMethod == "machine"` (SV TM)
   * `2`: `bestDirectMethod == "tutor"`
   * `3`: `specialItem != null` (e.g., `"light-ball"` for `pichu -> volt-tackle`)
3. **Key 3 — Chain Evolutionary Friction (`(maxEdgeFriction, totalEvoSteps)`):**
   Computed via §3.2 across all `:EVOLVES_TO` steps required for $N_0$, every bridge $B_i$, and `firstBreedableStageSlug(target)`.
4. **Key 4 — Practical Breeding Ergonomics (`(genderPenalty, formEverstoneCount, avgHatchCycles)`):**
   * **`genderPenalty`** (`0` for `hopCount == 0` Mirror Herb or Ditto-only steps):
     * Classic donor $N_0$ (must be male): `0` if `genderRate <= 4` ($\ge 50\%$ male), `1` if `genderRate == 6` ($25\%$ male), `2` if `genderRate == 7` ($12.5\%$ male).
     * Each intermediate bridge $B_i$ (must act as female to receive, then male to pass on): `0` if `genderRate == 4` (50/50), `1` if `genderRate in {2, 6}`, `2` if `genderRate in {1, 7}`.
     * Sum across donor + all bridges.
   * **`formEverstoneCount`:** Count of donor/bridge nodes where `requiresEverstoneForForm == true` (prefers native lines that avoid needing an extra Everstone mid-chain).
   * **`avgHatchCycles`:** Mean `hatchCycles` across breeding stages in the chain (lower = faster hatching).
5. **Key 5 — Strict Deterministic Tie-Breaker:**
   `(donorLearnLevel ?? 999, donor.speciesId, donor.slug, chainSlugTuple)` — must use nullish coalescing (`??`), never logical OR (`||`), so `learnLevel === 0` (evolution-learned) remains `0` rather than degrading to `999`.

#### 3.3.2 `evolution_path` (4-Key Tuple)
Evaluated on valid `:EVOLVES_TO` paths pre-filtered by `forbid_trade`, `forbid_evo_items`, and `excludedFamilies`:
1. **Step Count:** `edges.length`
2. **Evolutionary Friction:** `(maxEdgeFriction, sumEdgeFriction)`
3. **Level Cost:** `sum(edge.minLevel ?? 999)`
4. **Tie-Breaker:** `(target.speciesId, pathSlugTuple)`

#### 3.3.3 `egg_bridge` (5-Key Tuple)
Evaluated on breedable Pokémon sharing both requested `:EggGroup` nodes (deduplicated by `baseStageSlug`):
1. **Bidirectional Utility:** `0` if `canBeMale && canBeFemale`, else `1` (mono-sex, one-way bridge only)
2. **Gender Balance:** `Math.abs(genderRate - 4)` (`4` = 50/50 preferred)
3. **Evolutionary Friction:** `(maxEdgeFriction, totalEvoSteps)`
4. **Hatch Speed:** `hatchCycles`
5. **Tie-Breaker:** `(speciesId, slug)`

#### 3.3.4 `breeding_plan` — Hatch Booster Subtype (`isHatchBooster == true`, 3-Key Tuple)
Evaluated on Pokémon with `flame-body`, `magma-armor`, or `steam-engine` (deduplicated by `baseStageSlug`):
1. **Ability Accessibility:** `0` if `isHidden == false` (standard slot 1/2), else `1` (Hidden Ability)
2. **Evolutionary Friction:** `(maxEdgeFriction, totalEvoSteps)`
3. **Tie-Breaker:** `(speciesId, slug)`

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Plural / List Queries (`egg_bridge`, Hatch Boosters) under Strict `K = 1`:** Uniform `K = 1` applies across **all** solver intents so Task B maintains a single predictable output shape. On plural questions (e.g., *"Which Pokémon bridge Monster and Field?"*), `BrainTop1Payload` passes the single best bridge plus `total_solutions`, instructing Task B to name the top bridge and cue the user to open *MEMORY* for the remaining `total_solutions - 1` lines.
* **Whole-Chain Friction & Baby Pokémon Targets:** Ranking must never inspect only the source donor. When targeting a Baby Pokémon (`pichu`, `riolu`, `munchlax`) or traversing a 2–3 hop chain, evolutionary friction and gender skew must incorporate all intermediate bridges and the unlock edge to `firstBreedableStageSlug(target)`.
* **Special Non-Mirror-Herb Moves & Evolved-Stage Mirror Herb:** Moves gated by `specialItem != null` (notably `pichu -> volt-tackle` with `specialItem: "light-ball"`, `mirrorHerbTransferable: false`) cannot take the `hopCount = 0` Mirror Herb shortcut and sort into `donorMethodRank = 3`. Conversely, when `allow_mirror_herb === true` and the user queries an evolved stage (`Raichu`, `Blastoise`, `Lucario`), `isEggMove` and `mirrorHerbTransferable` are resolved via `baseStageSlug(target)` (keeping `pichu -> volt-tackle` excluded via `mirrorHerbTransferable === false`).
* **`Ditto + Ditto` / `target: ditto` & `Manaphy / Phione` Rules:**
  * Queries requesting `target: ditto` (or `Ditto + Ditto` on `partner:`) return `status: "empty"` with explicit `emptyReason`: `"Ditto cannot produce Ditto eggs (Ditto + Ditto breeding is not possible in Scarlet & Violet)."`
  * When `target` is `manaphy` (if in roster), return `status: "empty"`: `"Manaphy cannot be hatched from eggs; breeding Manaphy with Ditto hatches Phione, which does not evolve into Manaphy."`
* **Species Without Hidden Ability & Regular Ability Slot 1/2 Mechanics:**
  * When `ability === "hidden"` is requested on a species with zero `:HAS_ABILITY {isHidden: true}` edges (e.g., `Gengar`, `Hydreigon`, `Mimikyu`), return `status: "empty"` with dedicated `emptyReason`: `"<Species> has no Hidden Ability in Scarlet & Violet."`
  * When a regular (non-hidden) ability is requested, include a concise deterministic rule in `NOTES`: the mother (or non-Ditto parent paired with Ditto) passes its regular ability slot at **~80%** (with ~20% chance for the species' alternate regular slot, if one exists).
* **Empty Result (`[]`) UI & BRAIN Alignment:** On `status == "empty"`, the solver emits `solutions: []`, `shown: 0`, and a specific `emptyReason`. The *MEMORY* Graph Viewer renders the target node, active constraint chips (clickable to re-run manually from *Guided Terminal*), and `emptyReason` without computing discarded `pruned` paths.
* **Dynamic Nonce Delimiter Hygiene:** Both runtime orchestration and synthetic dataset generation (`tools/synth`) must emit a fresh random 6-hex `nonce` per `<SOLVER_RESULT nonce="...">` block so the fine-tuned 0.8B model never overfits to a static delimiter and remains resistant to prompt injection inside user queries.
* **Mandatory Verification Suite (`packages/core/src/solver/ranking.test.ts`):** Every modification to solver ranking or deduplication must pass five deterministic Vitest assertions:
  1. **Order Invariance:** Shuffling raw Cypher rows before `rankAndDeduplicate()` yields deep-equal `solutions` and identical `brainPayload`.
  2. **Strict Top-1 Cap:** `brainPayload.shown === (status === "ok" ? 1 : 0)` and `brainPayload.top_solution` matches `solutions[0] ?? null` across 100% of fixtures.
  3. **Family Deduplication Integrity:** Zero duplicate deduplication keys in `solutions`; regional forms (`vulpix` vs. `vulpix-alola`) remain separate entries.
  4. **Lexicographic Priority Ordering:** Verified ordering for `0-hop < 1-hop < 2-hop < 3-hop`, `level-up < machine < tutor < specialItem`, `no-evo < level-up < conditional < item < trade`, and balanced gender ratio beating 12.5% male donors on ties.
  5. **No-Relaxation Empty Contract:** Impossible constraint bundles always return `status: "empty"`, `shown: 0`, `total_solutions: 0`, and a non-empty `emptyReason`.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b02-core-dsl-solver` (B02):** Implements `rankAndDeduplicate()`, all four comparator suites, `BrainTop1Payload` serialization, and `packages/core/src/solver/ranking.test.ts`.
* **`step-b03a-synth-pilot` / `step-b03b-synth-full` (B03a / B03b):** Execute the real solver during Program-First generation and Stage 2 APIGen verification to produce ground-truth `BrainTop1Payload` prompts for Task B prose training.
* **`step-b05-eval-cli` (B05):** Evaluates `Graph Result Equivalence` and `Empty-Result Honesty` against deterministic `SolveResponse` outputs and uses the exact same `BrainTop1Payload` serializer in `apps/cli` and `tools/eval`.
* **`step-b08a-ui-eyes-mock` / `step-b08b-ui-eyes-wasm` (B08a / B08b):** Render the complete deduplicated `solutions` array in Result Cards and highlight `solutions[0]` in the Graph Viewer, plus target + active-constraint chips + `emptyReason` on `[]`, first on the mock and then on the real RelateDB seed.
* **`step-b09a-ui-brain-local` / `step-b09b-ui-brain-promotion` (B09a / B09b):** Feed serialized `brainPayload` (strictly `K = 1` or `0`) into Task B `wllama` generation and enforce the `abstain` static-pool short-circuit, first on the pilot substitute and then on the promoted weights.