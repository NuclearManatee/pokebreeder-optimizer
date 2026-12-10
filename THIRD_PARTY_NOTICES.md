# Third-Party Notices & Attributions

PokéBreeder separates original MIT-licensed source code (`LICENSE`) from third-party libraries, neural model weights (`Apache-2.0`), structured factual game data (`BSD-3-Clause`), and self-hosted fonts (`SIL OFL 1.1`).

---

## 1. RelateDB (`@relate/relate`, `@relate/relate-wasm`)
- **License:** Apache-2.0
- **Source:** Neo4j / RelateDB
- **Usage:** Persistent file-backed RelateDB store (`data/pokedex.rl`) and in-browser WASM + OPFS Cypher 25 engine.

## 2. `wllama` & `llama.cpp`
- **Package:** `@wllama/wllama` (pinned `4.0.0`, MIT) — in-browser WebGPU / WASM SIMD local LLM inference runtime (`wllama` v4.0) and GGUF quantization/CLI tooling (`llama.cpp`).

## 3. `Qwen/Qwen3.5-0.8B` (Base & Fine-Tuned GGUF Derivatives)
- **License:** Apache-2.0
- **Upstream:** `Qwen/Qwen3.5-0.8B`
- **Usage:** Base ("Silly Brain") and fine-tuned ("Brain Plus") 0.8B GGUF weights served from Cloudflare R2 (`legal/LICENSE-APACHE-2.0.txt`, `legal/MODIFICATIONS.md`).

## 4. `PokeAPI/api-data`
- **License:** BSD-3-Clause
- **Upstream:** `https://github.com/PokeAPI/api-data` (commit-pinned submodule at `vendor/pokeapi-api-data` with `update = none`)
- **Usage:** Structured Generation 9 Pokémon mechanics data (species, egg groups, moves, abilities, natures, evolution chains) compiled into `data/pokedex.rl` and `packages/core/src/generated/catalog.ts`, with all flavor text and media URLs stripped.

## 5. Self-Hosted Typography
- **`@fontsource/chakra-petch`** — SIL Open Font License 1.1 (SIL OFL 1.1)
- **`@fontsource/ibm-plex-mono`** — SIL Open Font License 1.1 (SIL OFL 1.1)

## 6. Core Runtime & Build Dependencies
- React, Vite, Tailwind CSS v4, TypeScript, Zod, `ajv`, `ajv-formats`, `p-limit`, `hash-wasm`, `@xyflow/react`, `@dagrejs/dagre` — permissive licenses (`MIT` / `Apache-2.0` / `ISC`), verified via `npm run check:licenses`.
