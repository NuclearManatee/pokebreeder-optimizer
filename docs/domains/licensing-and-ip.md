---
id: "domain-licensing-and-ip"
title: "Domain · Licensing, IP & Repository Hygiene"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-schema-gen9-relate"
      relation: "constrains"
    - target: "domain-synthetic-apigen"
      relation: "constrains"
    - target: "domain-ml-training-gguf"
      relation: "constrains"
    - target: "domain-infra-wasm-r2"
      relation: "constrains"
    - target: "domain-ui-decoupling"
      relation: "constrains"
    - target: "domain-ui-design-system"
      relation: "constrains"
  produces_for:
    - "step-b00-repo-compliance"
    - "step-b01-etl-relate"
    - "step-b03a-synth-pilot"
    - "step-b03b-synth-full"
    - "step-b04a-training-pilot"
    - "step-b04b-training-full"
    - "step-b07b-r2-publish"
    - "step-b08a-ui-eyes-mock"
    - "step-b08b-ui-eyes-wasm"
    - "step-b10-voice-tts"
    - "step-b13-submission-release"
elevator_pitch: >
  Defines PokéBreeder's four-tier open-source licensing model, Pokémon IP boundaries, and automated
  repository hygiene gates. It isolates MIT original source code from Apache-2.0 fine-tuned model
  weights, BSD-3-Clause PokéAPI factual data, and ephemeral RunPod training dependencies, while
  excluding copyrighted sprites, artwork, cries, logos, and flavor text. By enforcing pinned
  submodules, zero tracked model binaries, self-hosted R2 legal notices, and deterministic CI checks,
  this framework maintains a compliant, reproducible offline-first RelateDB application ready for
  hackathon evaluation.
---

# Domain · Licensing, IP & Repository Hygiene

## 1. Scope & Normative Invariants

This document is the single source of truth for open-source licensing boundaries, third-party intellectual property (IP) exclusions, AI/data attribution, and Git repository hygiene across the entire **PokéBreeder** (*An Unofficial Offline Breeding-Graph Terminal for Pokémon*) monorepo and its Cloudflare R2 asset bucket.

### Non-Negotiable Invariants
1. **Strict 4-Tier License Separation:** Original source code (`MIT`), neural model weights and fine-tuned derivatives (`Apache-2.0`), structured factual game data (`BSD-3-Clause`), and runtime/training dependencies must never be conflated under a single blanket license claim.
2. **Zero Protected Pokémon Media or Creative Text:** Sprites, official artwork, Pokémon cries/audio, official logos, and *flavor text* (Pokédex descriptions, item/move prose descriptions) are strictly prohibited across Git, ETL outputs (`data/pokedex.rl`, `pokedex-seed*.json.gz`, `catalog.ts`), Cloudflare R2, and the web UI.
3. **Zero Copyleft in Production & Zero Vendored `unsloth*`:** Production runtime dependencies (`apps/*`, `packages/*`) must exclude copyleft licenses (GPL/AGPL/LGPL). Training tools such as `unsloth` and `unsloth-zoo` (LGPL/AGPL) must **never** be vendored or copied into the MIT repository; they are installed dynamically on ephemeral RunPod GPU instances via `ml/requirements-training.txt`.
4. **Permissive-Only Synthetic Generation Stack:** All teacher and judge models invoked by `tools/synth` and `tools/eval` via Ollama Cloud API Pro must use permissive open-weight licenses (`MIT` / `Apache-2.0`). Models with proprietary or restrictive commercial/MaaS clauses (`glm-5.4`, `glm-5.3`) are explicitly excluded.
5. **Pinned Submodule Without Raw Data Commit:** Upstream PokéAPI data resides exclusively in `vendor/pokeapi-api-data/` as a commit-pinned Git submodule configured with `update = none` in `.gitmodules`. Raw upstream JSON files are never committed into the main repository and never auto-fetched on Netlify builds.
6. **Zero Heavy Binaries or Secrets in Git:** Model weights (`*.gguf`, `*.safetensors`, `*.pt`, `*.bin`, `imatrix.dat`, `merged_bf16/`), compressed WASM seeds (`artifacts/db/pokedex-seed*.json.gz`), synthetic datasets (`artifacts/datasets/*`), and credentials (`.env`, `.env.local`, `.env.*.local`) are strictly gitignored. The **only** tracked binary asset in Git is `data/pokedex.rl` (required Devpost persistent RelateDB deliverable).

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 Four-Tier Licensing Architecture

| Tier | Asset Category | License | Canonical Location / Distribution | Key Compliance Obligations |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 1** | Original repository source code (`apps/`, `packages/`, `tools/`, `scripts/`, `tests/`, `infra/`, `ml/*.py`, `ml/*.sh`) | **MIT** | Root `LICENSE` in Git | Applies strictly to original authored code; excludes vendored dependencies, model weights, and upstream datasets. |
| **Tier 2** | Base & fine-tuned LLM weights (`Qwen/Qwen3.5-0.8B` *Silly Brain* and *Smart Brain* GGUFs) | **Apache-2.0** | Cloudflare R2 (`assets.pokebreeder.app/models/...`) + optional Hugging Face Hub mirror (never in Git) | Ship `LICENSE-APACHE-2.0.txt`, upstream `Qwen/Qwen3.5-0.8B` `NOTICE` (if present upstream), and `MODIFICATIONS.md` alongside distributed weights and link them in R2 `manifest.json`; never relicense weights under MIT. `MODIFICATIONS.md` must document that weights are fine-tuned/quantized derivatives of `Qwen/Qwen3.5-0.8B` via LoRA BF16 + TorchAO late-stage QAT + `llama-imatrix` GGUF quantization (`Q4_K_M`, optional `Q4_K_S` / `Q3_K_M`). **B00 scaffolds `legal/LICENSE-APACHE-2.0.txt` and `legal/MODIFICATIONS.md`; B04a inspects upstream `Qwen/Qwen3.5-0.8B` for `NOTICE`, and B04b populates final run/quantization modification details in `legal/MODIFICATIONS.md` (including standard Apache-2.0 §4(a)–(d) attribution).** |
| **Tier 3** | Structured Pokémon mechanics data (`data/pokedex.rl`, `pokedex-seed*.json.gz`, `packages/core/src/generated/catalog.ts`) | **BSD-3-Clause** (upstream `PokeAPI/api-data`) | Submodule `vendor/pokeapi-api-data/` (`update = none`); compiled outputs in `data/` & `packages/core/src/generated/` | Retain BSD-3-Clause attribution in `THIRD_PARTY_NOTICES.md`, `README.md`, and R2 `manifest.json`; strip all *flavor text* and media URLs during ETL. |
| **Tier 4** | Production/dev npm dependencies, self-hosted fonts & ephemeral ML packages | Permissive prod (`MIT` / `Apache-2.0` / `BSD-2-Clause` / `BSD-3-Clause` / `ISC`, plus `SIL OFL 1.1` for fonts); isolated LGPL/AGPL training only | `package.json` / `package-lock.json`, `THIRD_PARTY_NOTICES.md`, `ml/requirements-training.txt` | Zero copyleft in production bundle enforced via `npm run check:licenses` (`scripts/check-licenses.mjs`: a per-workspace production dependency-tree scan, including hoisted `node_modules`, that rejects any GPL/AGPL/LGPL/CC-BY-NC SPDX token — versioned, `-only`/`-or-later`, legacy, and AND/OR expression forms — conservatively). Verified core licenses: `@relate/relate` & `@relate/relate-wasm` (`Apache-2.0`), `wllama` v4.0 + `llama.cpp` (`MIT`), `Vite`/`React`/`TypeScript`/`Tailwind v4`/`Zod`/`hash-wasm` (`MIT`/`Apache-2.0`/`ISC`), `@xyflow/react` & `@dagrejs/dagre` (`MIT`, non-WebGL Graph Viewer `M1.3`), `@fontsource/chakra-petch` & `@fontsource/ibm-plex-mono` (`SIL OFL 1.1`), `Qwen/Qwen3.5-0.8B` (`Apache-2.0`), `PokeAPI/api-data` (`BSD-3-Clause`), `unsloth` (`Apache-2.0`), `unsloth-zoo` (`LGPL-3.0 / AGPL-3.0`, dynamic RunPod `pip` only), `TorchAO` (`BSD-3-Clause`). **B00/B13 Verification Gate:** Full transitive SPDX verification is enforced automatically via `npm run check:licenses` immediately after `package-lock.json` generation in `B00` and re-verified in `B13-PRE`. |

### 2.2 Mandatory Legal & Attribution Surfaces

| Surface | Path / URL | Normative Content |
| :--- | :--- | :--- |
| **Root Source License** | `/LICENSE` | Standard MIT license scoped to original repository code. |
| **Third-Party Notices** | `/THIRD_PARTY_NOTICES.md` & `https://assets.pokebreeder.app/legal/THIRD_PARTY_NOTICES.md` | Full attributions and license texts/links for Relate, `wllama`, `Qwen/Qwen3.5-0.8B`, `PokeAPI/api-data`, and self-hosted fonts. |
| **Apache-2.0 Weight Legal Pack** | `https://assets.pokebreeder.app/legal/LICENSE-APACHE-2.0.txt` & `.../MODIFICATIONS.md` | Upstream Apache-2.0 text and summary of LoRA BF16 + TorchAO QAT + GGUF modifications applied to `Qwen/Qwen3.5-0.8B`. |
| **R2 Manifest Attribution Object** | `manifest.json` (`contracts/schemas/manifest.schema.json`) | Machine-readable `attribution` object linking upstream model, license, legal URLs, and PokéAPI/fan-project disclaimer. |
| **UI Branding & Disclaimer SSOT** | `apps/web/src/config/branding.ts` | Centralized `APP_NAME` (`PokéBreeder`) and disclaimer copy rendered across: (1) **Hero / Header Utility Bar**: `PokéBreeder — An Unofficial Offline Breeding-Graph Terminal for Pokémon`, clickable `LOCAL-ONLY · OPFS` badge opening the `"Local-Only & Storage"` modal with `"Clear local cache / OPFS"` button, and `About / Tech Stack` (`?diag=1`); (2) **Persistent Footer Nameplate**: links (`GitHub`, `Relate Hackathon`, `RelateDB`, `PokéAPI`, `Licenses & Credits` modal, `Clear OPFS Cache`) + verbatim disclaimer: *"Unofficial, non-commercial fan project built for educational and hackathon purposes. Pokémon and all related names and trademarks are the property of Nintendo, Creatures Inc., and GAME FREAK inc. This project is not affiliated with, endorsed by, or sponsored by Nintendo or The Pokémon Company. Structured game data is sourced from the community-maintained PokéAPI project."*; (3) **Shell & Brand Rules**: original 90s benchtop terminal (no classic red Pokédex + blue lens + 3 LEDs; hardware labeled `HatchDeck`/`Field Unit`/`BREEDER UNIT MK-I`), zero ads/donations/trackers, and unmodified Relate/Neo4j logo if displayed. |
| **Repository & Devpost Disclosure** | `/README.md` | Project overview, AI/synthetic dataset transparency disclosure, and IP disclaimer. |

**Standing ownership policy:** every construction block that adds a production dependency or font updates `THIRD_PARTY_NOTICES.md` in the same PR/step (enforced during `B08a` for `@xyflow/react`, `@dagrejs/dagre`, `@fontsource/*`, and audited in `B13-PRE`).

### 2.3 Canonical R2 `manifest.json` Attribution Block
```json
{
  "attribution": {
    "upstream_model": "Qwen/Qwen3.5-0.8B",
    "license": "Apache-2.0",
    "license_url": "https://assets.pokebreeder.app/legal/LICENSE-APACHE-2.0.txt",
    "notice_url": "https://assets.pokebreeder.app/legal/THIRD_PARTY_NOTICES.md",
    "modifications_url": "https://assets.pokebreeder.app/legal/MODIFICATIONS.md",
    "data_attribution": "Structured Pokémon data compiled from PokeAPI/api-data (BSD-3-Clause); unofficial fan project not affiliated with Nintendo, Creatures Inc., GAME FREAK inc., or The Pokémon Company."
  }
}
```

### 2.4 Repository Versioning & Git Policy Matrix

| Category / Path | Git Policy | Rationale |
| :--- | :--- | :--- |
| Source code (`apps/`, `packages/`, `tools/`, `scripts/`, `tests/`, `infra/`, `ml/*.py`, `ml/*.sh`, `ml/requirements-training.txt`) | **Tracked** | Covered by root `LICENSE` (MIT); zero vendored `unsloth*` files. |
| SSOT contracts (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/golden-eval.jsonl`, `contracts/schemas/*.json`) | **Tracked** | Shared read-only contract across TS, Python, and judge verification. |
| Persistent RelateDB store (`data/pokedex.rl`) | **Tracked** | Sole tracked binary; mandatory Devpost deliverable for headless CLI and judge inspection. |
| Deterministic generated catalog (`packages/core/src/generated/catalog.ts`) | **Tracked** | Lightweight TS module enabling Netlify, web, and CLI builds without initializing the PokéAPI submodule. |
| Curated ETL overrides (`tools/etl/overrides/regional-evolutions.json`) | **Tracked** | Deterministic reproduction of Strict Gen 9 regional evolution rules. |
| Documentation, promoted reports & R2 legal pack (`docs/`, `docs/reports/{training-report-final.json,eval-report-final.json}`, `legal/{LICENSE-APACHE-2.0.txt,MODIFICATIONS.md}`) | **Tracked** | Architectural SSOT, audited benchmark proofs, and source-controlled Apache-2.0 legal pack uploaded by `scripts/r2-publish.mjs`. |
| Upstream PokéAPI (`vendor/pokeapi-api-data/`) | **Submodule pointer only** | Commit-pinned with `update = none` in `.gitmodules`. |
| Compressed WASM seed (`artifacts/db/pokedex-seed*.json.gz`) | **Gitignored** | Regenerated via `npm run etl:build`; deployed to R2 (prod) or RustFS (`LOCAL-TEST-LAB`). |
| ML weights & intermediates (`*.gguf`, `*.safetensors`, `*.pt`, `*.bin`, `imatrix.dat`, `merged_bf16/`) | **Gitignored** | Heavy binaries governed by Apache-2.0; distributed via R2 / optional HF Hub. |
| Synthetic datasets & iterative evals (`artifacts/datasets/*.jsonl`, `imatrix-calib.txt`, `artifacts/eval/*`) | **Gitignored** | Large regenerable intermediates transferred directly to RunPod during B04a/B04b. |
| Secrets & local env (`.env`, `.env.local`, `.env.*.local`) | **Gitignored** | Only `.env.example` placeholders are committed. |
| Build, test & Python env outputs (`node_modules/`, `dist/`, `.netlify/`, `playwright-report/`, `.venv/`, `__pycache__/`) | **Gitignored** | Ephemeral local artifacts. |
| Protected IP assets (sprites, artwork, cries, logos, *flavor text*) | **Prohibited everywhere** | Hard IP exclusion enforced by ETL and hygiene gates. |

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Approved vs. Excluded Model & API Licensing Policy
* **Target Base Model:** `Qwen/Qwen3.5-0.8B` (`Apache-2.0`) — approved for LoRA BF16 + TorchAO QAT fine-tuning and GGUF redistribution with Apache-2.0 notices.
* **Synthetic Pipeline & Eval Stack (Ollama Cloud API Pro — single account, official API key):**
  * `deepseek-v4.1-flash` (`MIT`) — approved teacher (100% pilot, 85% full run, off-peak UTC guard).
  * `gpt-oss:120b` (`Apache-2.0`) — approved secondary teacher (15% full run).
  * `gemma4` (`Apache-2.0`) — approved cross-family hostile judge (`tools/synth` Stage 3 and `tools/eval`).
  * `glm-5.4` (proprietary) and `glm-5.3` (custom commercial/MaaS clauses) — **prohibited**.

### 3.2 Automated Hygiene Gate (`scripts/check-repo-hygiene.mjs`)
Executed locally and before release (`B00`, `B13-PRE`) as part of the root verification script (`npm run check:all`). The gate exits with a non-zero status code if any of the following conditions trigger:
1. Any tracked file matches banned binary/weight extensions (`*.gguf`, `*.safetensors`, `*.pt`, `*.bin`, `*.dat`) or unapproved binary paths outside `data/pokedex.rl`.
2. Any tracked file matches banned media/IP extensions (sprites, artwork, audio cries) or contains prohibited *flavor text* keys/strings in ETL outputs (`packages/core/src/generated/catalog.ts`, fixtures, or seed exports).
3. Any tracked file contains vendored `unsloth` / `unsloth-zoo` source code or banned license headers inside the MIT source tree.
4. Any tracked secret file (`.env*` other than `.env.example`) or credential pattern (R2 secret keys, Ollama/RunPod API keys) is detected.
5. `.gitmodules` is missing `update = none` on `vendor/pokeapi-api-data/`.
6. **Exact Repository Hygiene Assertions & Automated npm SPDX Gate:**
   * **Blocking npm SPDX License Check (`npm run check:licenses`):** `node scripts/check-licenses.mjs` walks every workspace's production dependency tree (including hoisted `node_modules`) and exits non-zero if any package declares a GPL/AGPL/LGPL/CC-BY-NC license in any SPDX form (exit `0` across all production workspaces on the clean tree).
   * **Exact Assertions:** (a) `LICENSE` (MIT) and `THIRD_PARTY_NOTICES.md` exist and are non-empty at repo root; (b) `.gitmodules` pins `PokeAPI/api-data` with `update = none` and zero raw PokéAPI JSON files are tracked; (c) zero `.gguf`, `.safetensors`, `*.imatrix`, `imatrix.dat`, `*.pt`, `*.pth`, or `*.bin` files exist in tracked/staged Git files (`git ls-files` / `git diff --cached`) or Git commit history (`git rev-list`); gitignored local directories (`artifacts/`, `node_modules/`, `vendor/`, `.venv/`) are explicitly excluded from the file scan so `B04`–`B07` local GGUF workflows do not break `npm run check:all`; `scripts/check-repo-hygiene.mjs` also confirms `git check-ignore` matches `artifacts/models/*.gguf` and `.env.local` so untracked artifacts cannot accidentally enter `git status`; (d) `ml/` contains only original scripts + `requirements-training.txt` (zero vendored `unsloth*` directories); (e) ETL outputs (`data/pokedex.rl` + browser seed) contain zero `flavor_text`, `sprite`, `artwork`, or `cry` properties.
   * Maximum tracked file-size threshold: **512 KB** per tracked file (with `data/pokedex.rl` explicitly allowlisted).

### 3.3 UI Visual & Typography Compliance Rule
* `apps/web` renders the interactive Graph Viewer (`GraphNodeVM`) using purely typographic and geometric styling (shapes, badges, colors, labels) with **zero** image URLs, sprites, or external CDN font/asset requests (which also preserves `COEP: require-corp` isolation).
* Any bundled retro/terminal font must be self-hosted via npm (`@fontsource/chakra-petch` and `@fontsource/ibm-plex-mono`, bundled by Vite from gitignored `node_modules/`, never committed as `.woff2` binaries in Git) under `SIL OFL 1.1` and attributed in `THIRD_PARTY_NOTICES.md`.
* **Trade-Dress Guardrails (`domain-ui-design-system` §1):** Red hinged Pokédex chassis designs (including superseded exploration image `page-13-img-10.png`) are prohibited; shipped UI must use the original cyan/cobalt **`BREEDER UNIT MK-I`** laboratory workbench trade dress.
* **Zero Monetization & Relate Brand Rule:** 100% free with zero ads, sponsorships, donation buttons (e.g., Buy Me a Coffee, Patreon), or analytics/tracking; official Relate/Neo4j logos or mascots, if displayed in `README.md`, UI, or Devpost, must remain completely unmodified.
* **Mandatory `README.md` Judge Structure (judge-facing structure):** Include `Use case`, `How it uses Relate` (Mode / Why / Graph model), `Setup and run` (`< 5 min`), `Where the data lives` (`data/pokedex.rl`), `License & Attribution`, `AI & Third-Party Disclosure`, `Unofficial Project & IP Disclaimer`, and a concise *"Where to find what"* navigation table.

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Netlify Submodule Fetch Failure:** If `.gitmodules` omits `update = none`, Netlify CI may attempt to clone `PokeAPI/api-data` (large upstream repo), slowing or failing deploys. Guardrail: pin `update = none` and keep `packages/core/src/generated/catalog.ts` tracked in Git so `apps/web` builds cleanly with an empty `vendor/pokeapi-api-data/` directory.
* **Accidental Copyleft Contamination via `ml/`:** Copying helper functions from `unsloth` or `unsloth-zoo` into `ml/*.py` introduces LGPL/AGPL obligations into an MIT repository. Guardrail: write `ml/01_token_ledger.py` and `ml/02_train_lora_qat.py` from scratch, referencing external packages only via `import` statements backed by `ml/requirements-training.txt`.
* **Missing Legal Files on R2 Manifest Publish:** Publishing a `Smart Brain` GGUF to R2 without accompanying Apache-2.0 legal URLs violates license redistribution terms and fails `contracts/schemas/manifest.schema.json` validation. Guardrail: `scripts/r2-publish.mjs` verifies that `attribution` legal URLs (`LICENSE-APACHE-2.0.txt`, `THIRD_PARTY_NOTICES.md`, `MODIFICATIONS.md`) are uploaded and reachable before atomically updating `manifest.json`.
* **Untracked Credential Scope Creep:** Using an over-privileged global Cloudflare API key or GitHub PAT increases blast radius. Guardrail: use R2 S3 tokens scoped strictly to the single target bucket and GitHub App integration on Netlify (no personal access tokens).
* **Flavor Text Leakage in Fixtures or Mock Data:** Even small UI fixtures (`packages/core/src/mock/`) or Golden Eval cases must avoid copying official Pokédex descriptions. Guardrail: fixtures contain only canonical slugs, stats/mechanics flags (`hatchCycles`, `genderRate`, `isHatchBooster`), move/ability/nature names, and original authored prompts.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b00-repo-compliance` (B00):** Scaffolds `LICENSE`, `THIRD_PARTY_NOTICES.md`, `.gitignore`, `.gitmodules` (`update = none`), `.env.example`, and `scripts/check-repo-hygiene.mjs`.
* **`step-b01-etl-relate` (B01):** Enforces `PokeAPI/api-data` BSD-3-Clause ingestion rules, zero *flavor text* / protected media extraction, and tracked vs. gitignored split (`data/pokedex.rl` + `catalog.ts` vs. `artifacts/db/pokedex-seed*.json.gz`).
* **`step-b03a-synth-pilot` / `step-b03b-synth-full` (B03a / B03b):** Restrict teacher/judge API calls to permissive models (`deepseek-v4.1-flash`, `gpt-oss:120b`, `gemma4`) and exclude `glm-5.4` / `glm-5.3`.
* **`step-b04a-training-pilot` / `step-b04b-training-full` (B04a / B04b):** Isolate `unsloth*` inside ephemeral RunPod installs (`ml/requirements-training.txt`), keep GGUFs out of Git, and populate Apache-2.0 weight attribution metadata.
* **`step-b07b-r2-publish` (B07b):** Enforces `manifest.json` `attribution` schema compliance, self-hosted R2 legal notices, and bucket-scoped R2 credentials.
* **`step-b08a-ui-eyes-mock` / `step-b08b-ui-eyes-wasm` (B08a / B08b):** Enforce zero-sprite typographic Graph Viewer rendering, self-hosted permissive fonts, and centralized disclaimers via `apps/web/src/config/branding.ts` across both the mock and real-WASM builds.
* **`step-b10-voice-tts` (B10):** Enforces zero Pokémon cries/game audio rips, procedural Web Audio synthesis, and permissive-only licenses for any optional Level 3 WASM voice assets.
* **`step-b13-submission-release` (B13):** Runs final B13-PRE compliance audit (`scripts/check-repo-hygiene.mjs`), verifies live R2 legal URLs, and includes required AI/IP disclosures in `README.md` and Devpost submission.