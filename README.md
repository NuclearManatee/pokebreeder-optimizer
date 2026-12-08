# PokéBreeder — An Unofficial Offline Breeding-Graph Terminal for Pokémon

## Use Case
PokéBreeder is a 100% client-side, offline-first Pokémon Scarlet & Violet (Generation 9 + DLC) breeding optimizer powered by RelateDB and a fine-tuned `Qwen/Qwen3.5-0.8B` model. Users can explore multi-hop Egg Group chains, evolution paths, Mirror Herb transfers, and breeding constraints immediately through *Give me eyes* (Graph Viewer, Guided Terminal, Cypher Console) and optionally activate *Give me brain* for local natural-language planning.

## How It Uses Relate
- **Mode:** Dual-store parity architecture using standard Cypher 25 / openCypher (zero APOC/GDS plugins).
- **Why:** Deterministic multi-hop graph traversal over Gen 9 breeding rules (`:Pokemon`, `:EggGroup`, `:Move`, `:Ability`, `:Nature` and `[:IN_EGG_GROUP]`, `[:LEARNS_MOVE]`, `[:HAS_ABILITY]`, `[:EVOLVES_TO]`).
- **Graph Model:** Persistent file store at `data/pokedex.rl` (`@relate/relate`) for CLI/offline inspection and compressed browser seed hydrated into OPFS (`@relate/relate-wasm`).

## Setup and Run (`< 5 min`)
Requires Node `>= 22.0.0` and native `npm` (`>= 10.0.0`):
```bash
npm ci
npm run check:all
```

## Where the Data Lives
- `data/pokedex.rl` — Persistent RelateDB graph database (built by `tools/etl` in `B01`).
- `vendor/pokeapi-api-data/` — Commit-pinned `PokeAPI/api-data` submodule (`update = none`).

## Where to Find What

| Path | Purpose |
| :--- | :--- |
| `docs/OVERVIEW.md` | System architecture & progressive disclosure overview |
| `docs/steps/GRAPH.md` | 15-block construction DAG (`B00`–`B13`) |
| `docs/domains/` | Normative technical specifications |
| `contracts/` | Machine-enforced schemas, GBNF grammar, and prompt contracts |
| `packages/core/` | Pure isomorphic TypeScript DSL parser, Cypher compiler, and `CORE.3-R` solver |
| `packages/relate-node/` | Node `@relate/relate` adapter (never imported by `apps/web`) |
| `apps/web/` | React + Vite + Tailwind v4 browser terminal |
| `apps/cli/` | Headless CLI parity runner |
| `ml/` | Ephemeral RunPod Python training/QAT/GGUF scripts |

## License & Attribution
PokéBreeder follows a strict four-tier licensing model (see `THIRD_PARTY_NOTICES.md` and `docs/domains/licensing-and-ip.md`):
- **Original source code:** MIT (`LICENSE`).
- **Model weights (`Qwen/Qwen3.5-0.8B` & fine-tuned GGUFs):** Apache-2.0 (`legal/LICENSE-APACHE-2.0.txt`, `legal/MODIFICATIONS.md`).
- **Structured Pokémon mechanics data (`PokeAPI/api-data`):** BSD-3-Clause (all flavor text and media excluded).
- **Self-hosted fonts (`@fontsource/*`):** SIL OFL 1.1.

## AI & Third-Party Disclosure
Natural-language parsing (Task A) and Top-1 prose explanation (Task B) use local `Qwen/Qwen3.5-0.8B` GGUF weights via `wllama` (`MIT`), fine-tuned on synthetic data generated with permissive open-weight models (`deepseek-v4.1-flash`, `gpt-oss:120b`, `gemma4`).

## Unofficial Project & IP Disclaimer
Unofficial, non-commercial fan project built for educational and hackathon purposes. Pokémon and all related names and trademarks are the property of Nintendo, Creatures Inc., and GAME FREAK inc. This project is not affiliated with, endorsed by, or sponsored by Nintendo or The Pokémon Company. Structured game data is sourced from the community-maintained PokéAPI project.
