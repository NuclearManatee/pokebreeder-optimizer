# PokéBreeder — An Unofficial Offline Breeding-Graph Terminal for Pokémon

**Live demo:** <https://pokebreeder-optimizer.cremaschi.dev/> · **Devpost:** <https://devpost.com/software/pokebreeder-optimizer> · **Demo video:** <https://youtu.be/9ZqMnlU3wJU>

## Use case
PokéBreeder is a 100% client-side, offline-first Pokémon Scarlet & Violet (Generation 9 + DLC) breeding optimizer powered by RelateDB and a fine-tuned `Qwen/Qwen3.5-0.8B` model. Users can explore multi-hop Egg Group chains, evolution paths, Mirror Herb transfers, and breeding constraints immediately through *MEMORY* (Graph Viewer, Guided Terminal, Cypher Console) and optionally activate *BRAIN* for local natural-language planning.

## How it uses Relate
- **Mode:** Dual-store parity architecture using standard Cypher 25 / openCypher (zero APOC/GDS plugins).
- **Why:** Deterministic multi-hop graph traversal over Gen 9 breeding rules (`:Pokemon`, `:EggGroup`, `:Move`, `:Ability`, `:Nature` and `[:IN_EGG_GROUP]`, `[:LEARNS_MOVE]`, `[:HAS_ABILITY]`, `[:EVOLVES_TO]`).
- **Graph Model:** Persistent file store at `data/pokedex.rl` (`@relate/relate`) for CLI/offline inspection and compressed browser seed hydrated into OPFS (`@relate/relate-wasm`).

## Setup and run (`< 5 min`)
Requires Node `>= 22.0.0` and native `npm` (`>= 10.0.0`):
```bash
npm ci
npm run check:all
```
The commands above give you the full offline **MEMORY** experience (Graph Viewer, Guided Terminal, Cypher Console) plus the headless CLI — no model download required. To activate the local natural-language **BRAIN** mode, additionally run:

```bash
npm run download-models   # fetches both Brain GGUFs (~1.1 GB) from the published R2 manifest, sha256-verified
```

## Headless CLI (`apps/cli`)
Direct RelateDB inspection needs no model at all:
```bash
npm run cli -- -- cypher "MATCH (n:Pokemon) RETURN n.slug LIMIT 5"
printf 'intent: evolution_path\nfrom: Scyther\nto: Kleavor\n' > plan.dsl
npm run cli -- -- solve --file plan.dsl
```
> **npm ≥ 12 note:** npm ≥ 12 re-parses flags after a single `--`, so pass a *second* separator as shown (`npm run cli -- -- <args>`). The double-`--` form also works unchanged on npm 10/11. On npm ≤ 11 the single-`--` form is fine too; in a Git Bash on Windows, quote arguments carefully (the `npm.cmd` shim can mangle long quoted strings — PowerShell or the double-`--` form are safest).

Serialized solver plans can be run directly, no DSL or model needed:
```bash
printf '{"schemaVersion":"ir-v1","intent":"evolution_path","entities":{"fromPokemon":"scyther","toPokemon":"kleavor"},"constraints":{"allowMirrorHerb":false,"allowDitto":true,"forbidTrade":false,"forbidEvoItems":false,"maxHops":3,"excludedFamilies":[]},"overrides":{}}' > plan.ir.json
npm run cli -- -- solve --ir plan.ir.json
```
(Multi-line DSL must be passed via `--file` — shell escaping and `npm run` drop embedded newlines; write `plan.dsl` with `printf` in Git Bash or any text editor.)
Full natural-language BRAIN loop (Task A + solver + Task B) needs a local `llama-server` (< 2 min setup):
- **Windows:** `winget install ggml.llamacpp` (or a prebuilt `llama.cpp` release)
- **macOS:** `brew install llama.cpp`
- **Linux:** a prebuilt `llama.cpp` release, or Docker (`ghcr.io/ggml-org/llama.cpp`)

Then `npm run cli -- ask "Which Pokemon can bridge Monster and Field?"` auto-spawns `llama-server` from `artifacts/models/*.q4_k_m.gguf` — get those weights with `npm run download-models` (or set `POKEBREEDER_GGUF` to any Qwen3.5-0.8B GGUF) — or pass `--llama-url http://127.0.0.1:8080` to reuse a running server. `repl` is the interactive mode (and the default when no subcommand is passed); a line starting with `intent:` runs direct mode. Every call is stateless (`temperature=0`, `cache_prompt=false`, `enable_thinking=false`, GBNF on Task A only).

## Where the data lives
- `data/pokedex.rl` — Persistent RelateDB graph database, **committed to this repo** as the sole tracked binary (built by `tools/etl` in `B01`). Judges can inspect it immediately with the `cypher` command above — no model download or submodule init required.
- `vendor/pokeapi-api-data/` — Commit-pinned `PokeAPI/api-data` submodule (`update = none`).

## Where to find what

| Path | Purpose |
| :--- | :--- |
| `docs/OVERVIEW.md` | System architecture & progressive disclosure overview |
| `docs/steps/GRAPH.md` | 20-block construction DAG (`B00`–`B13`) |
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

## Model Status Disclaimer (Smart Brain · HACKATHON_GO)
**Smart Brain (`Qwen/Qwen3.5-0.8B` fine-tuned, Q4_K_M) ships as an amended hackathon release.** It is measurably better than Silly Brain on the golden eval but does **not** meet the original Go/No-Go thresholds. Accepted deficits (from `docs/reports/eval-report-final.json`): GBNF format pass rate 0.828 (target 0.99), DSL execution success 0.764 (0.98), exact intent match 0.756 (0.96), graph result equivalence 0.704 (0.88), constraint/negation slot F1 0.773 (0.93), empty-result honesty 0.719 (0.92), abstention precision 0.686 (0.95).
- Replies may be incorrect, malformed, or fail to execute. Verify critical breeding routes against the graph.
- Silly Brain runs the unmodified base model and may hallucinate.

## Unofficial Project & IP Disclaimer
Unofficial, non-commercial fan project built for educational and hackathon purposes. Pokémon and all related names and trademarks are the property of Nintendo, Creatures Inc., and GAME FREAK inc. This project is not affiliated with, endorsed by, or sponsored by Nintendo or The Pokémon Company. Structured game data is sourced from the community-maintained PokéAPI project.
