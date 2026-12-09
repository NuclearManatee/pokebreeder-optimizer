---
id: "step-b00-repo-compliance"
title: "B00 · Repository Scaffold, Workspaces & Compliance Baseline"
kind: "step"
viewer_visibility: "primary"
done: true
okf:
  version: "1.0"
  depends_on: []
  references_domains:
    - "domain-licensing-and-ip"
  produces_for:
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b06-local-test-lab"
    - "step-b07a1-infra-eyes"
    - "step-b08a-ui-eyes-mock"
elevator_pitch: >
  Bootstraps the PokéBreeder monorepo on native npm workspaces (Node >= 22), enforces
  unidirectional dependency boundaries, and activates the four-tier licensing and IP hygiene
  baseline (B0). It delivers root TypeScript configs, global agent guardrails, the commit-pinned
  PokeAPI/api-data git submodule (update = none), legal notices, and automated compliance gates
  blocking copyleft runtime dependencies, tracked GGUF binaries, vendored unsloth* code, secrets,
  and protected Pokémon assets. Closing B00 unlocks parallel execution across offline RelateDB ETL,
  core solver, Docker test-lab, and frontend tracks on a reproducible foundation.
---

# B00 · Repository Scaffold, Workspaces & Compliance Baseline

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Four-tier licensing, IP exclusions & hygiene spec | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md`) | Read §1–§4 in full; confirm exact 4-tier split, prohibited assets, and CI checks. |
| `I2` | Docs wiki & agent execution protocol | `Domain Spec` | `agents-docs` (`docs/AGENTS.md`) & `steps-graph` (`docs/steps/GRAPH.md`) | Confirm monorepo workspace layout, DAG dependencies, and global script names. |
| `I3` | Local Node.js & Git toolchain | `Env/Tool` | Host environment (`node -v`, `npm -v`, `git --version`) | Verify `node >= 22.0.0`, `npm >= 10.0.0`, and initialized Git repo with clean working tree. |
| `I4` | Upstream `PokeAPI/api-data` commit hash | `Artifact` | `https://github.com/PokeAPI/api-data.git` | Record exact target commit SHA to pin in `vendor/pokeapi-api-data` submodule pointer. |
| `I5` | Human Workstation & External Account Setup Guide | `Prerequisite` | `docs/asset/HUMAN-SETUP.md` | Verify §1 local toolchain prerequisites before scaffolding; downstream blocks verify §§2–6 just-in-time. |

### 1.2 Phased Human Setup Checklist

All human-only actions live here. `[HUMAN]` rows block the agent; the agent halts until the row's `Verify` command succeeds. Full details live in `docs/asset/HUMAN-SETUP.md`.

**Stage A — Immediate Pre-B00 Local Prerequisites (block `B00`–`B02`)**

| # | Owner | Action | When | Verify | ~Time |
| :-: | :-- | :-- | :-- | :-- | :-- |
| A1 | `[HUMAN]` | Install Git, Node `>= 22.0.0`, npm `>= 10.0.0` | Before B00 | `node -v && npm -v && git --version` | 15 min |
| A2 | `[HUMAN]` | On Windows: `git config --global core.autocrlf false`, `core.longpaths true`; confirm Git Bash / WSL2 | Before B00 | `git config --get core.autocrlf` | 5 min |
| A3 | `[HUMAN]` | `git init -b main`; create a public GitHub repo (topic `relate`); `git remote add origin <url>` | Before B00 | `git remote -v` | 10 min |
| A4 | `[HUMAN]` | Approve the upstream `PokeAPI/api-data` commit SHA | Before B00 | `git ls-remote https://github.com/PokeAPI/api-data.git HEAD` | 5 min |
| A5 | `[HUMAN]` | Calendar the hackathon cut-lines (Dec 9 L3, Dec 10 14:00/18:00 CET, Dec 11 22:00 CET, Dec 17 lock) | Before B00 | agreed with the human | 5 min |

**Stage B — Just-in-Time Toolchain & Cloud Accounts (do not block `B00`–`B02`; verify before the consuming block)**

| # | Owner | Action | When | Verify | ~Time |
| :-: | :-- | :-- | :-- | :-- | :-- |
| B1 | `[HUMAN]` | Install and start Docker Desktop + WSL2; `npx playwright install chromium` | Before `B06` | `docker compose version && docker run --rm hello-world` | 30 min |
| B2 | `[HUMAN]` | Ollama Cloud **Pro** account + API key; confirm access to `deepseek-v4.1-flash`, `gpt-oss:120b`, `gemma4` | Before `B03` | documented `curl` | 10 min |
| B3 | `[HUMAN]` | RunPod account + credits + SSH/API key (test pod → `nvidia-smi` → **Terminate**); optional HF token if `Qwen/Qwen3.5-0.8B` is gated | Before `B04` | `nvidia-smi`, pod terminated | 20 min |
| B4 | `[HUMAN]` | Install `llama.cpp` (`llama-server` / `llama-cli`) | Before `B05` | `llama-server --version` | 10 min |
| B5a | `[HUMAN]` | Cloudflare R2 bucket + CORS + bucket-scoped S3 token (needed by `B04` staging upload) | Before `B04` | `aws s3 ls --endpoint-url $R2_ENDPOINT` | 20 min |
| B5b | `[HUMAN]` | R2 Custom Domain + **CORP Transform Rule**; Netlify account + repo import | Before `B07a1`/`B07b` | `curl -I https://<r2-domain>` shows `CORP: cross-origin`, `npx netlify status` | 25 min |
| B6 | `[HUMAN]` | Devpost account + Relate hackathon registration; reserve test devices (iPhone, Android/WebView, macOS Safari, clean second laptop) | Before `B12`/`B13` | registration + device calendar | 10 min |
| B7 | `[HUMAN]` | Copy `.env.example` → `.env.local`, fill every key | As keys arrive | `git check-ignore .env.local` and clean `git status --short` | 5 min |

**Stage C — Mandatory 30-minute pre-flight spike (agent-run, before `B01`/`B04`):** verify (a) live Ollama Cloud model IDs and `format` JSON Schema support; (b) `wllama` loading base `Qwen3.5-0.8B Q4_K_M` with `contracts/dsl.gbnf` in Chromium; (c) `@relate/relate-wasm` Cypher 25 support under `COEP: require-corp`; (d) host `llama-server` version compatibility with RunPod's pinned `llama.cpp` commit. Record the observed versions/limits in the `B00` DoD notes; a failed check is an escalation, not a guess.

### 1.3 `.env.example` Key Inventory & Secrets Lifecycle

`.env.example` is tracked; `.env.local` is gitignored and never committed. Never paste real secrets into `.env.example`, `README.md`, or any tracked file.

```bash
OLLAMA_API_KEY=
RUNPOD_API_KEY=
HF_TOKEN=                # optional
R2_ENDPOINT=
R2_BUCKET=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_STAGING_PREFIX=staging
VITE_R2_PUBLIC_URL=
VITE_ENABLE_PHASE3_VOICE=false
VITE_ENABLE_PHASE3_EARS=false
VITE_ENABLE_WASM_AUDIO=false
```

`R2_PUBLIC_BASE_URL` is an internal Docker-only variable for `scripts/docker-seed-r2.mjs` (`B06`), not a production secret; do not add it to `.env.example`.

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Root monorepo directory scaffold (`packages/*`, `apps/*`, `tools/*`, `contracts/`, `data/`, `scripts/`, `infra/local-test-lab/`, `tests/e2e/`, `ml/`, `docs/reports/.gitkeep`, `legal/`, `vendor/`, `artifacts/`), native `npm workspaces` root `package.json` + `package-lock.json`, shared `tsconfig.base.json`, workspace stub manifests/configs (`@pokebreeder/core` including `GraphRunner` + `packages/core/src/contracts/` scaffold with `seed.ts` (`PokedexSeedPayload`), `@pokebreeder/relate-node`, etc.), root `AGENTS.md`, root `LICENSE`, `THIRD_PARTY_NOTICES.md`, initial compliance sections in `README.md`, `.gitignore`, `.gitmodules` (`update = none`), `.env.example`, `contracts/schemas/*.json` scaffold, and automated hygiene/contract check scripts (`scripts/check-repo-hygiene.mjs`, `scripts/check-contracts.mjs`).
- **Out of Scope (Non-Goals):** Implementing ETL ingestion or generating `data/pokedex.rl` (`B01`), authoring `contracts/dsl.gbnf` / `contracts/prompts.json` / TS domain contracts (`B02`), configuring Docker Test Lab containers (`B06`), authoring `netlify.toml` / R2 deploy scripts (`B07a1`/`B07a2`/`B07b`), or writing React, CLI, or Python ML code (`B04`, `B05`, `B08`–`B11`).
- **Hard Invariants:**
  - **Native `npm` Only:** Use Node >= 22 and `npm workspaces` with a single root `package-lock.json`. Never introduce `pnpm`, `yarn`, `bun`, `pnpm-workspace.yaml`, or `workspace:*` version syntax; reference internal packages via `"0.1.0"` or `"*"` and declare every direct import in the consuming workspace's `package.json`.
  - **Unidirectional Dependency DAG:** `packages/core` remains pure isomorphic TypeScript (zero Node built-ins, DOM, WASM, or `@relate/*` imports); `packages/relate-node` is never imported by `apps/web`; Python is confined strictly to `ml/`.
  - **B0 Licensing & IP Compliance (`domain-licensing-and-ip` §1–§3):** Zero copyleft (`GPL`, `AGPL`, `LGPL`, `CC-BY-NC`) in production dependencies; zero vendored `unsloth*` code; zero tracked heavy binaries or secrets; zero sprites, artwork, cries, logos, or *flavor text*; `vendor/pokeapi-api-data` configured strictly as a pinned submodule with `update = none`.

### 2.2 Architecture, Data Flow & Integration Notes

`B00` establishes the structural and compliance spine consumed by every downstream block (`I1..I4 -> D1..D7`):

1. **Workspace Topology & TypeScript Isolation (`D1`, `D2`):**
   - Root `package.json` declares `"workspaces": ["packages/*", "apps/*", "tools/*"]` (internal packages `@pokebreeder/core`, `@pokebreeder/relate-node`, etc.) and exposes the root command facade (`dev`, `build`, `build:all`, `preview`, `cli`, `typecheck`, `test`, `contracts:check`, `etl:init-data`, `etl:build` -> `npm run etl -w tools/etl` so `build:all` never triggers offline ETL, `etl:validate`, `synth:pilot`, `synth:full`, `eval:run`, `lab:test`, `lab:down`, `r2:publish`, `verify:headers`, `check:hygiene`, `check:licenses`, `check:all`). Root `devDependencies` pin `typescript`, `vitest`, and `license-checker-rseidelsohn` (no runtime `npx` downloads). Required script bodies (single approach: per-workspace `tsc --noEmit`, orchestrated by the root): root `"typecheck": "npm run typecheck --workspaces --if-present"` and every workspace `"typecheck": "tsc --noEmit"`, `"test": "vitest run"` (backed by `scripts/check-repo-hygiene.test.mjs`), `"check:hygiene": "node scripts/check-repo-hygiene.mjs"`, `"check:licenses": "node scripts/check-licenses.mjs" (per-workspace production SPDX gate rejecting GPL/AGPL/LGPL/CC-BY-NC in any declared form)`, `"check:all": "npm run typecheck && npm run test && npm run contracts:check && npm run check:hygiene && npm run check:licenses"`.
   - `tsconfig.base.json` sets `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `lib: ["ES2022"]`, `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: false`, `isolatedModules: true`, `verbatimModuleSyntax: true`, `skipLibCheck: true`, `resolveJsonModule: true`, `declaration: true`, `declarationMap: true`, `sourceMap: true` (excluding `node_modules`, `dist`, `artifacts`, `vendor`, `ml`), while `apps/web/tsconfig.json` adds `"lib": ["ES2022", "DOM", "DOM.Iterable"]` and `"jsx": "react-jsx"`.
   - Separating `packages/core` from `packages/relate-node` at scaffold time—and placing the minimal `GraphRunner` interface + `packages/core/src/contracts/` + `contracts/schemas/*.json` scaffold in `B00`—prevents Vite/Rollup in `apps/web` from touching native `@relate/relate` Node bindings while unblocking `B01`, `B02`, and `B06` in parallel.
2. **Guardrails & Legal Pack (`D3`, `D4`):**
   - Root `AGENTS.md` (~50 lines) encodes package-manager rules, DAG boundaries, B0 exclusions, and mandatory verification commands, pointing coding agents to `docs/AGENTS.md` for full wiki navigation.
   - `LICENSE` (MIT for original code only), `THIRD_PARTY_NOTICES.md` (consolidating Relate, `wllama`/`llama.cpp`, `Qwen/Qwen3.5-0.8B`, `PokeAPI/api-data`, and SIL OFL 1.1 font notices per `domain-licensing-and-ip` §2.1–§2.2), and `README.md` (initial compliance placeholders for *License & Attribution*, *AI & Third-Party Disclosure*, and *Unofficial Project & IP Disclaimer*) lock legal surfaces from Day 0.
3. **Submodule & Secret Hygiene (`D5`):**
   - `.gitmodules` registers `vendor/pokeapi-api-data` with `update = none` so fresh clones and Netlify builds skip upstream JSON fetching; `npm run etl:init-data` performs a shallow checkout (`git submodule update --init --depth 1 --checkout vendor/pokeapi-api-data`) on demand.
   - One-time setup keeps the working tree empty: `git submodule add https://github.com/PokeAPI/api-data.git vendor/pokeapi-api-data && git config --file .gitmodules submodule.vendor/pokeapi-api-data.update none && git submodule deinit -f vendor/pokeapi-api-data`; commit the resulting `160000 <approved-SHA>` gitlink.
   - `.gitignore` enforces the exclusion matrix in `domain-licensing-and-ip` §2.4 (`artifacts/`, `*.gguf`, `*.safetensors`, `*.pt`, `*.bin`, `imatrix.dat`, `.env*`, `.venv/`, `dist/`, `.netlify/`, `playwright-report/`). `.gitattributes` enforces `eol=lf` for `*.sh`, `*.gbnf`, `*.json`, `*.ts`, `*.tsx`, `*.mjs`, `*.py`, `*.md` (Docker/RunPod and `contract_version` SHA-256 parity across Windows and Linux). On Windows run `.sh` scripts via Git Bash or WSL2 and use `npm` (or `npm.cmd` in PowerShell). `.env.example` documents placeholder keys only; the full tracked inventory lives in §1.3.
4. **Automated Gate Scripts (`D6`, `D7`):**
   - `scripts/check-repo-hygiene.mjs` executes deterministic repo assertions (existence of `LICENSE` and `THIRD_PARTY_NOTICES.md`, `.gitmodules` `update = none`, zero raw PokéAPI JSONs, zero tracked weight/media/secret files, zero vendored `unsloth*` code, and zero prohibited *flavor text* keys in tracked outputs).
   - `scripts/check-contracts.mjs` provides the `npm run contracts:check` entry point (pass-ready scaffold on empty `contracts/schemas/`, strictly validating SHA-256 `contract_version` and Draft 2020-12 schemas as soon as `B02` populates `contracts/`).

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `package.json`, `package-lock.json` | Root | `tracked` | Native `npm workspaces` root manifest, Node >= 22 engines, unified script facade, single lockfile. | `QG1`, `QG3` |
| `D2` | `tsconfig.base.json` + workspace stubs (`@pokebreeder/core`, `@pokebreeder/relate-node`, `apps/web`, `apps/cli`, `tools/etl`, `tools/synth`, `tools/eval`) + `docs/reports/.gitkeep` | Root & Workspaces | `tracked` | Shared strict TS config excluding `vendor/`/`artifacts/`/`ml/` + minimal compilable workspace skeletons. | `QG1` |
| `D3` | `AGENTS.md` | Root | `tracked` | Short (~50-line) global guardrails enforcing `npm`, DAG direction, B0 exclusions, linking `docs/AGENTS.md`. | `QG2` |
| `D4` | `LICENSE`, `THIRD_PARTY_NOTICES.md`, `README.md` (compliance skeleton), `legal/LICENSE-APACHE-2.0.txt`, `legal/MODIFICATIONS.md` | Root & `legal/` | `tracked` | Four-tier MIT/Apache-2.0/BSD-3-Clause/OFL legal pack & mandatory non-affiliation/AI disclosure sections (`domain-licensing-and-ip` §2.1–§2.2); `legal/` files are uploaded to R2 by `scripts/r2-publish.mjs`. | `QG2`, `QG3` |
| `D5` | `.gitignore`, `.gitattributes`, `.gitmodules`, `.env.example` | Root | `tracked` | Submodule `vendor/pokeapi-api-data` pinned (`update = none`), artifact/secret ignores, LF normalization, and the full §1.3 env placeholder inventory. | `QG2` |
| `D6` | `scripts/check-repo-hygiene.mjs`, `scripts/check-repo-hygiene.test.mjs` | Root (`scripts/`) | `tracked` | Automated repository hygiene & IP exclusion gate wired to `npm run check:hygiene` (`domain-licensing-and-ip` §3.2). | `QG2`, `QG3` |
| `D7` | `contracts/` scaffold + `scripts/check-contracts.mjs` | Root (`contracts/`, `scripts/`) | `tracked` | Contract SSOT directory (`contracts/schemas/`) and `npm run contracts:check` validator hook for `B02`+. | `QG1`, `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Workspace & lockfile install | `npm ci && npm query .workspace` | Exit `0`; all 7 workspaces resolve; zero `pnpm-lock.yaml` or `workspace:*` references in tree. |
| `D2` | Global strict TypeScript check | `npm run typecheck` | Exit `0` across all workspaces; `vendor/`, `artifacts/`, and `ml/` excluded from compilation. |
| `D3` | Guardrail & cross-link audit | Manual + `scripts/check-repo-hygiene.mjs` | Root `AGENTS.md` exists, references `docs/AGENTS.md`, and documents all DAG & B0 rules. |
| `D4` | Legal notice completeness | `npm run check:hygiene` | `LICENSE` (MIT) and `THIRD_PARTY_NOTICES.md` non-empty; `README.md` contains 4-tier license & IP disclaimer sections. |
| `D5` | Submodule & ignore verification | `git config --file .gitmodules --get submodule.vendor/pokeapi-api-data.update && git check-ignore -v artifacts/models/test.gguf .env.local` | Prints `none` for submodule update; both `test.gguf` and `.env.local` match `.gitignore` rules. |
| `D6` | Negative-case hygiene test | Unit test / fixture check against `scripts/check-repo-hygiene.mjs` | Returns exit `0` on clean repo and non-zero exit when fed simulated `.gguf`, `.env.local`, or vendored `unsloth` fixture. |
| `D7` | Contract validator hook | `npm run contracts:check` | Exits `0` cleanly on scaffold and validates schema loader wiring. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Clean Monorepo Toolchain & Typecheck Gate:**
  - **Covers:** `D1`, `D2`, `D7`
  - **Command / Procedure:** `npm ci && npm run typecheck && npm run test && npm run contracts:check`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; single root `package-lock.json` only; zero TypeScript errors or phantom workspace dependencies.
- **`QG2` · Repository Hygiene & Submodule Isolation Gate:**
  - **Covers:** `D3`, `D4`, `D5`, `D6`
  - **Command / Procedure:** `npm run check:hygiene`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `.gitmodules` has `update = none`; zero tracked binaries, secrets, raw PokéAPI JSONs, vendored `unsloth*` files, or protected franchise assets.
- **`QG3` · Production License & Umbrella Compliance Gate:**
  - **Covers:** `D1`, `D4`, `D6`, `D7`
  - **Command / Procedure:** `npm run check:licenses && npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `scripts/check-licenses.mjs` reports zero prohibited licenses across every workspace's production dependency tree (GPL/AGPL/LGPL/CC-BY-NC SPDX IDs — versioned, `-only`/`-or-later`, legacy, and AND/OR expression forms — are rejected conservatively; unresolvable required dependencies fail closed).

---

## 5. Definition of Done (Max 250 words)

- [x] All deliverables `D1..D7` created at their exact paths and workspace owners respecting `Git Policy` (zero secrets, binaries, or raw PokéAPI JSONs staged).
- [x] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0`.
- [x] Global umbrella command `npm run check:all` passes cleanly on a fresh `npm ci` install under Node >= 22.
- [x] Zero violations of Section 2.1 *Hard Invariants* (native `npm` only, strict DAG direction, `vendor/pokeapi-api-data` pinned with `update = none`, full `domain-licensing-and-ip` compliance).
- [x] Section 1.2 Stage A human setup is complete and verified (Git repo + remote, toolchain, PokeAPI SHA approved); Stage B items are tracked and verified before their consuming blocks.
- [x] `legal/LICENSE-APACHE-2.0.txt` and `legal/MODIFICATIONS.md` exist; root `typecheck`, `test`, `check:hygiene`, `check:licenses`, and `check:all` scripts are defined and pass.
- [x] Handover ready to unblock parallel execution of `step-b01-etl-relate`, `step-b02-core-dsl-solver`, `step-b06-local-test-lab`, `step-b07a1-infra-eyes`, and `step-b08a-ui-eyes-mock`.