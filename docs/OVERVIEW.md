---
id: "overview"
title: "PokéBreeder — Architectural & Functional Overview"
kind: "overview"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "steps-graph"
      relation: "decomposes_into"
    - target: "domain-schema-gen9-relate"
      relation: "anchored_on"
    - target: "domain-dsl-and-contracts"
      relation: "standardized_by"
    - target: "domain-solver-ranking"
      relation: "solved_by"
    - target: "domain-infra-wasm-r2"
      relation: "delivered_via"
    - target: "domain-licensing-and-ip"
      relation: "governed_by"
    - target: "domain-ui-design-system"
      relation: "styled_by"
elevator_pitch: >
  PokéBreeder is a 100% client-side, offline-first Pokémon Scarlet & Violet breeding optimizer
  powered by RelateDB and a fine-tuned Qwen3.5-0.8B model. It pairs a persistent RelateDB graph
  (data/pokedex.rl for CLI inspection and @relate/relate-wasm in browser OPFS) with a
  deterministic TypeScript solver and GBNF-constrained flat DSL. Judges and players can explore
  multi-hop Egg Group chains, evolution paths, and constraints immediately via Give me eyes (Graph
  Viewer, Guided Terminal, Cypher Console) before activating Give me brain for natural-language
  planning—backed by reproducible offline ETL, automated 13-metric evaluation, and strict IP
  compliance.
---

# PokéBreeder — System Overview

## 1. Problem & User Experience (Progressive Disclosure)

Optimizing Pokémon breeding in **Generation 9 (*Pokémon Scarlet & Violet* plus *The Teal Mask* and *The Indigo Disk* DLC)** requires navigating multi-hop Egg Group bridges, gender-ratio restrictions, Baby Pokémon unlock evolutions, Ditto pairings, Picnic Mirror Herb transfers, Hidden Ability inheritance, regional Everstone rules, and dynamic evolution constraints (`forbid_trade`, `forbid_evo_items`, species exclusions).

PokéBreeder solves this 100% offline with zero cloud LLM API keys through a **progressive-disclosure retro terminal** (*An Unofficial Offline Breeding-Graph Terminal for Pokémon*):

1. **Give me eyes (Milestone 1 — Zero-LLM Graph Engine):** Hydrates `@relate/relate-wasm` in a dedicated Web Worker from a compressed OPFS seed and unlocks three immediate inspection surfaces:
   * **Graph Viewer:** Interactive typographic/geometric subgraph rendering multi-hop breeding chains and evolution routes.
   * **Guided Terminal:** Declarative form widgets + presets synced to canonical `BreederQueryIR` state, serving both desktop users and mobile devices in `SAFE_GUARD` mode.
   * **Cypher Console:** Direct read-only Cypher 25 execution against the in-browser RelateDB store.
2. **Give me brain (Milestone 2 — Local 0.8B Natural-Language Orchestrator):** Lazy-loads `Qwen/Qwen3.5-0.8B` (`wllama v4.0`, WebGPU-first with WASM SIMD fallback) into a second Web Worker on user click, featuring a live **Silly Brain (base) <-> Brain Plus (fine-tuned)** switch and transparent `DSL -> Cypher -> Subgraph` traces.
3. **Give me voice & Give me ears (Optional Phase 3 Stretch):** Tier-gated browser speech synthesis (`SpeechSynthesis` + procedural Web Audio earcons) and push-to-talk speech recognition (`SpeechRecognition`), governed by strict memory and deadline cut-lines.

### Core Design Principle: "Full in Eyes, Top-1 in Brain"
* The deterministic TypeScript solver deduplicates evolutionary families and sorts **100%** of valid solutions via 4 intent-specific lexicographic comparators (5/4/5/3 keys), exposing the entire ranked set to *Eyes*.
* Task B prose generation receives **at most 1 action-oriented solution (`shown: 0 | 1`)** inside a nonce-delimited `<SOLVER_RESULT>` block (`CORE.3-R`), eliminating cross-option entity mixing on a 0.8B model and keeping WASM prefill latency predictable.
* Impossible constraint bundles return `status: "empty"` (`[]`) with zero silent constraint relaxation; out-of-scope queries (`intent: "abstain"`) short-circuit to a deterministic static refusal pool with zero database or Task B LLM calls.

---

## 2. How It Uses RelateDB

PokéBreeder uses **RelateDB** in a **dual-store parity architecture** backed by standard Cypher 25 / openCypher (zero APOC or GDS plugins):

1. **Persistent File Store (`data/pokedex.rl` via `@relate/relate`):** Committed in Git at `data/pokedex.rl` so hackathon judges and developers can inspect the graph immediately via `apps/cli` (`< 5 min` from `git clone`), and used by `tools/synth` and `tools/eval` for zero-drift ground-truth execution.
2. **In-Browser WASM + OPFS Store (`@relate/relate-wasm`):** Streamed via HTTP `Range: 206` from Cloudflare R2 (`.../db/pokedex-seed-<12-hex>.json.gz`, built locally at `artifacts/db/pokedex-seed-<12-hex>.json.gz`), verified by SHA-256, and hydrated into browser OPFS (`in-memory` fallback for secondary tabs or incognito sessions). Both stores pass an automated 15–20 case Golden Cypher dual-store parity gate (`F0.4`).

### Strict Gen 9 Graph Model (5 Node Labels · 4 Relationship Types)
* **Nodes:** `:Pokemon` (Strict SV playable roster with `baseStageSlug`, `firstBreedableStageSlug`, `genderRate`, `hatchCycles`, `requiresEverstoneForForm`, `aliases`), `:EggGroup` (15 canonical groups), `:Move`, `:Ability` (`isHatchBooster`), `:Nature` (all 25).
* **Relationships:** `(:Pokemon)-[:IN_EGG_GROUP]->(:EggGroup)`, `(:Pokemon)-[:LEARNS_MOVE {methods, isEggMove, canBeDirectDonor, bestDirectMethod, learnLevel, mirrorHerbTransferable, specialItem}]->(:Move)`, `(:Pokemon)-[:HAS_ABILITY {slot, isHidden}]->(:Ability)`, and `(:Pokemon)-[:EVOLVES_TO {trigger, minLevel, item, requiresTrade, requiresStone, requiresItem, requiresFriendship, timeOfDay, genderRequired, conditionNote}]->(:Pokemon)`.

---

## 3. High-Level Technical Architecture & Monorepo Boundaries

The repository uses **native `npm` (Node >= 22) and `npm workspaces`** with strict unidirectional dependencies (`TS` everywhere; **Python isolated exclusively inside `ml/`**):

```text
User Query (Chat / Voice) ──► [wllama Worker: Task A + dsl.gbnf] ──► Flat DSL
                                                                        │
Guided Terminal / Presets ──────────────────────► BreederQueryIR (direct, optional formatDsl() trace)
                                                                        │
                                                                        ▼
                                                             BreederQueryIR (packages/core)
                                                                        │
                                              ┌─────────────────────────┴─────────────────────────┐
                                              ▼ (intent == "abstain")                             ▼ (in-domain)
                                  Static Refusal Pool (~12)                      Read-Only Cypher Compiler
                                              │                                                   │
                                              │                                                   ▼
                                              │                           RelateDB (@relate/relate-wasm OPFS OR .rl)
                                              │                                                   │
                                              │                                                   ▼
                                              │                        CORE.3-R Dedup & Rank (5/4/5/3)
                                              │                             │                               │
                                              │                             ▼ (100% solutions)              ▼ (K = 1 Top-1)
                                              │                      Eyes (Graph + Cards)      [wllama Worker: Task B]
                                              │                                                             │
                                              └─────────────────────────────┬───────────────────────────────┘
                                                                            ▼
                                                           Unified EngineTurnResult in UI
```

| Workspace / Directory | Runtime & Owner | Architectural Role & Boundary |
| :--- | :--- | :--- |
| `contracts/` | Static SSOT (`B02`, `B05`) | `dsl.gbnf`, `prompts.json` (`contract_version`), `golden-eval.jsonl` (250 cases), and 6 Draft 2020-12 JSON Schemas. |
| `legal/` | Tracked Apache-2.0 weight legal pack (`B00`/`B07b`) | `LICENSE-APACHE-2.0.txt` and `MODIFICATIONS.md`, uploaded to R2 by `scripts/r2-publish.mjs`. |
| `data/pokedex.rl` | Tracked RelateDB binary (`B01`) | Sole tracked binary in Git; persistent store for CLI, offline pipelines, and judge inspection. |
| `vendor/pokeapi-api-data/` | Commit-pinned Git submodule (`B00`/`B01`) | `update = none`; supplies offline PokéAPI JSONs strictly to `tools/etl`. |
| `packages/core` | Pure isomorphic TS (`B02`) | Zero Node/DOM/WASM imports: contracts (`BreederQueryIR`, `BreederEnginePort`, `GraphScene`, `TerminalSchema`), `catalog.ts`, `parseDsl()`, read-only Cypher compiler, `CORE.3-R` solver, `MockBreederEngine`. |
| `packages/relate-node` | Node/TS adapter (`B01`/`B02`) | Thin wrapper over `@relate/relate` implementing `GraphRunner` for CLI, ETL, Synth, and Eval. Never imported by `apps/web`. |
| `apps/web` | React + Vite + Tailwind v4 (`B07a`–`B11`) | Static frontend deployed on Netlify (`COOP: same-origin`, `COEP: require-corp`), streaming WASM seed + GGUFs from Cloudflare R2 Custom Domain into OPFS. |
| `apps/cli` | Node/TS CLI (`B05`) | Headless CLI (`@relate/relate` + local `llama-server`) delivering `< 5 min` reproducible parity with the Web App. |
| `tools/etl`, `tools/synth`, `tools/eval` | Node/TS offline pipelines (`B01`, `B03`, `B05`) | Offline PokéAPI submodule ETL (`update = none`), Program-First + 3-stage APIGen synthetic pipeline (`deepseek-v4.1-flash` + `gpt-oss:120b` + `gemma4`), and 13-metric Golden Eval harness. |
| `infra/local-test-lab` & `scripts/` | Docker + Node ops (`B00`, `B06`, `B07a`, `B07b`, `B13`) | RustFS + Toxiproxy + Caddy TLS + Playwright chaos lab, R2 atomic publisher, deploy header auditor, and repo hygiene/license gates. |
| `tests/e2e/` | Playwright suites (`B06`–`B09`) | Chaos (`infra-chaos.spec.ts`) and Eyes/Brain end-to-end verification. |
| `ml/` | Ephemeral Python on RunPod (`B04`) | Sole Python zone (`01_token_ledger.py`, `02_train_lora_qat.py`, `03_export_gguf.sh`); zero domain logic, zero vendored `unsloth*` code, zero tracked weights. |

---

## 4. Domain Map & Reading Path

All technical specifications are normalized into 11 single-source-of-truth domain documents under `docs/domains/` and orchestrated across 15 execution blocks (B00–B06, B07a, B07b, B08–B13) in `docs/steps/GRAPH.md`:

| Domain ID (`okf`) | File | Normative Scope |
| :--- | :--- | :--- |
| `domain-licensing-and-ip` | `docs/domains/licensing-and-ip.md` | 4-tier open-source licenses (`MIT` / `Apache-2.0` / `BSD-3-Clause` / `OFL`), IP exclusions, repo hygiene. |
| `domain-schema-gen9-relate` | `docs/domains/schema-gen9-relate.md` | Strict Gen 9 breeding rules, 5-node / 4-edge `.rl` schema, ETL rules, `F0.4` dual-store parity. |
| `domain-dsl-and-contracts` | `docs/domains/dsl-and-contracts.md` | Flat DSL syntax, `contracts/dsl.gbnf`, `contracts/prompts.json`, `contract_version`, JSON & TS contracts. |
| `domain-solver-ranking` | `docs/domains/solver-ranking.md` | `CORE.3-R` family deduplication, deterministic lexicographic ranking (5/4/5/3 keys by intent), `[]` no-relaxation, `BrainTop1Payload` (`K = 1`). |
| `domain-synthetic-apigen` | `docs/domains/synthetic-apigen.md` | Program-First generation, 85/15 teacher mix, UTC off-peak guard, 3-stage APIGen filtering (`B3` + `B3.1`). |
| `domain-ml-training-gguf` | `docs/domains/ml-training-gguf.md` | RunPod Token Ledger, chat-template parity, LoRA BF16 + TorchAO QAT, `imatrix`, K-quant GGUF export. |
| `domain-eval-and-cli` | `docs/domains/eval-and-cli.md` | 250-case Golden Eval Set, 13 Go/No-Go metrics, `wllama` parity gate, headless CLI (`apps/cli`). |
| `domain-infra-wasm-r2` | `docs/domains/domain-infra-wasm-r2.md` | `COOP`/`COEP`, R2 atomic `manifest.json`, OPFS `Range: 206`, Crash-Sentinel, `LOCAL-TEST-LAB`. |
| `domain-ui-decoupling` | `docs/domains/ui-decoupling.md` | `BreederQueryIR`, `TerminalSchema`, geometric `GraphScene`, `BreederEnginePort`, `MockBreederEngine`. |
| `domain-ui-design-system` | `docs/domains/ui-design-system.md` | Visual design tokens (Tailwind CSS v4 `@theme` cyan/cobalt workbench), COEP-safe self-hosted typography, 3-breakpoint responsive grid, non-WebGL Graph Viewer (`M1.3`), ARIA 1.2 Guided Breeder UX, runtime error/recovery UI states, WCAG 2.2 AA accessibility, and Phase 3 *Voice*/*Ears* controls (paired with `docs/asset/ui-mock.html`). |
| `domain-audio-voice-ears` | `docs/domains/domain-audio-voice-ears.md` | Optional Phase 3 TTS/STT adapters, procedural Web Audio earcons, `AudioCoordinator`, cut-line. |

* **Recommended Reading Path for Hackathon Judges:** `docs/OVERVIEW.md` -> `docs/steps/GRAPH.md` -> `docs/domains/schema-gen9-relate.md` -> `docs/domains/solver-ranking.md` -> `docs/domains/eval-and-cli.md`.
* **Recommended Execution Path for Coding Agents:** Read `docs/AGENTS.md` and `docs/steps/GRAPH.md`, then execute `docs/steps/step-b00-repo-compliance.md` through `docs/steps/step-b13-submission-release.md` in topological order.