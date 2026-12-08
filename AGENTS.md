# AGENTS.md — PokéBreeder Root Guardrails

Read [`docs/AGENTS.md`](docs/AGENTS.md) and [`docs/steps/GRAPH.md`](docs/steps/GRAPH.md) before planning or editing any block (`B00`–`B13`). Never duplicate specs from `docs/domains/` or `contracts/`.

## 1. Toolchain & Monorepo Boundaries
- **Native `npm` only (Node >= 22):** Use `npm workspaces` and a single root `package-lock.json`. Never use `pnpm`, `yarn`, `bun`, `pnpm-workspace.yaml`, or `workspace:*`.
- **Unidirectional DAG:** `packages/core` is pure isomorphic TypeScript (zero Node built-ins, DOM, WASM, or `@relate/*` imports). `apps/web` must never import `packages/relate-node`.
- **Python Exception:** TypeScript is mandatory everywhere across `apps/`, `packages/`, `tools/`, `scripts/`, and `tests/`. **Python is strictly confined to `ml/`** (ephemeral RunPod training/QAT/GGUF scripts only; zero domain logic, zero vendored `unsloth*` code).

## 2. Licensing, IP & Repo Hygiene (`docs/domains/licensing-and-ip.md`)
- **Zero copyleft in production:** `GPL`, `AGPL`, `LGPL`, and `CC-BY-NC` are blocked in runtime dependencies.
- **Zero protected Pokémon assets:** Never commit or emit sprites, official artwork, cries/audio, official logos, or *flavor text*.
- **Zero tracked weights or secrets:** Never stage `.env*` (except `.env.example`), `*.gguf`, `*.safetensors`, `*.pt`, `*.bin`, `imatrix.dat`, or `artifacts/`. `data/pokedex.rl` is the sole tracked binary.
- **Submodule hygiene:** `vendor/pokeapi-api-data` stays commit-pinned with `update = none` in `.gitmodules`.

## 3. Engineering Discipline: TDD & Adversarial Review
- **TDD first:** Write failing unit/integration/negative-case tests before or alongside implementation. Never weaken assertions or lower `QG#` thresholds to force a pass.
- **Adversarial review on major steps:** Before marking any major step (`B00`–`B13`) done, launch a separate reviewer subagent to adversarially audit the diff, tests, and gate outputs against `docs/steps/step-bXX-*.md`, `docs/domains/*.md`, and `contracts/`.

## 4. Spec Drift & Human Escalation
- **Stop on major drift:** If you encounter any major drift from `docs/domains/*.md`, `contracts/*`, or `docs/steps/step-bXX-*.md`, a missing hard spec, or a failed pre-flight/gate check, **STOP** immediately and use `ask_question` (`AskQuestion`) to inform the user of the drift and options before proceeding.
- **Human gates:** Respect `[HUMAN]` prerequisites in `docs/asset/HUMAN-SETUP.md` and `[DISCUSS IT WITH HUMAN]` markers.

## 5. Mandatory Verification Commands
Run before closing any task or step (`npm.cmd` in Windows PowerShell):
- `npm run typecheck` — Global strict TypeScript (`tsc --noEmit`).
- `npm run test` — Vitest unit & negative-case suites.
- `npm run contracts:check` — Validates `contracts/` schemas and `contract_version`.
- `npm run check:hygiene && npm run check:licenses` — Repo hygiene, IP, and SPDX gates.
- `npm run check:all` — Full umbrella verification required for step Definition of Done.
