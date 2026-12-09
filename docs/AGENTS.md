---
id: "agents-docs"
title: "Docs Wiki Operational Manual for Coding Agents"
kind: "agents"
viewer_visibility: "hidden"
okf:
  version: "1.0"
  related_to:
    - target: "overview"
      relation: "indexes"
    - target: "steps-graph"
      relation: "governs"
elevator_pitch: >
  Internal operational manual for coding agents working on PokéBreeder. It defines the topology of
  docs/, the single-source-of-truth hierarchy across domains/ and contracts/, rules for resolving
  okf frontmatter dependencies before writing code, mandatory step self-consistency protocols, and
  global verification and escalation rules. Hidden from the hackathon Graph Viewer via
  viewer_visibility: hidden, it ensures deterministic execution across all 20 construction blocks
  (B00–B13) without architectural drift or duplicate specifications.
---

# docs/AGENTS.md — Wiki Navigation & Step Execution Rules

## 1. Documentation Topology & Source of Truth Hierarchy

Repository-level repository guardrails live in root `/AGENTS.md` (~50 lines), while `/README.md` serves as the public Devpost showcase. All architectural and execution documentation resides under `docs/`:

```text
docs/
├── AGENTS.md                  # This operational manual (kind: agents, viewer_visibility: hidden)
├── OVERVIEW.md                # Root Graph Viewer node: system vision, RelateDB dual-store, monorepo map
├── steps/
│   ├── GRAPH.md               # Master DAG of the 20 construction blocks (B00–B13), tracks & cut-lines
│   └── step-b00-*.md .. step-b13-*.md   # Self-contained 5-section Work Orders (B03, B04, B07, B08, B09 split into a/b; B07a further into b07a1/b07a2; no subfolders)
├── domains/                   # Normative technical specifications (11 files, single source of truth)
│   ├── licensing-and-ip.md    # id: domain-licensing-and-ip
│   ├── schema-gen9-relate.md  # id: domain-schema-gen9-relate
│   ├── dsl-and-contracts.md   # id: domain-dsl-and-contracts
│   ├── solver-ranking.md      # id: domain-solver-ranking
│   ├── synthetic-apigen.md    # id: domain-synthetic-apigen
│   ├── ml-training-gguf.md    # id: domain-ml-training-gguf
│   ├── eval-and-cli.md        # id: domain-eval-and-cli
│   ├── domain-infra-wasm-r2.md # id: domain-infra-wasm-r2
│   ├── ui-decoupling.md       # id: domain-ui-decoupling
│   ├── ui-design-system.md    # id: domain-ui-design-system
│   └── domain-audio-voice-ears.md # id: domain-audio-voice-ears
├── asset/                     # Canonical static design & human setup artifacts
│   ├── ui-mock.html           # Interactive WCAG 2.2 AA UI mockup for B08–B12
│   └── HUMAN-SETUP.md         # Human-only workstation, cloud account & QA prerequisites (Pre-B00..B13)
└── reports/                   # Tracked promoted benchmark reports & failure traces (B05 / B13)
```

### Source of Truth Precedence (Anti-Duplication Rule)
1. **`contracts/` (Machine-Enforced SSOT):** `contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/golden-eval.jsonl`, and `contracts/schemas/*.json` are the highest-authority interface contracts shared across TypeScript, Python (`ml/`), and Cloudflare R2.
2. **`docs/domains/*.md` (Normative Technical Specs):** Own all data schemas, formulas, ranking comparators, threshold matrices, hardware/storage state machines, and compliance policies. **Never duplicate** domain tables or algorithms inside `docs/steps/step-bXX-*.md`; cite the domain `okf` ID and exact section instead.
3. **`docs/steps/step-bXX-*.md` (Execution Work Orders):** Orchestrate sequencing (`I# -> D# -> QG# -> DoD`), workspace ownership, Git policies, and block-specific integration boundaries.
4. **`docs/OVERVIEW.md` & `docs/steps/GRAPH.md`:** High-level navigation and dependency graph. If a summary conflicts with `contracts/` or `docs/domains/*.md`, the domain spec and contract file win.

---

## 2. How to Read `okf` Metadata

Every Markdown file in `docs/` begins with a YAML frontmatter block containing `id`, `title`, `kind` (`agents | overview | graph | step | domain`), `viewer_visibility` (`primary | hidden`), `okf`, and `elevator_pitch` (<= 100 words for the hackathon Graph Viewer). Every `kind: "step"` file additionally carries `done` (boolean `true | false`): `false` until the block's Section 5 Definition of Done and all blocking gates pass, then set to `true` at handover.

Before planning or modifying code for any construction block `BXX`, a coding agent **must** execute this context-loading sequence:
1. **Read `docs/steps/GRAPH.md` and the target `docs/steps/step-bXX-*.md`:** Inspect `okf.depends_on`, `okf.references_domains`, and `okf.produces_for`.
2. **Load All Referenced Domains:** Read every file listed in `okf.references_domains` in full. Treat their *Non-Negotiable Invariants* and *Edge Cases, Failure Modes & Guardrails* as binding constraints.
3. **Phase-Gated Early Unlock:** An agent may start an explicitly documented early phase of a downstream block once its phase-specific inputs are satisfied (`B05 Phase A` after `B01 + B02`; `B08a D1–D8` after `B00 + B01 + B02` via `MockBreederEngine`), while block closure (`DoD`) strictly requires all `okf.depends_on` blocks green. (Pilot vs. full ML/synth passes are explicitly separated into `B03a -> B04a -> B03b -> B04b`.)
4. **Verify Upstream Handover (`okf.depends_on`):** Read each prerequisite step's Section 3 (*Deliverables*) and Section 5 (*Definition of Done*) to confirm that required files, schemas, or generated artifacts exist and pass their quality gates (unless an explicit mock input is authorized in `I#`, such as `MockBreederEngine` in `B08a`).
5. **Preserve Handover Contracts (`okf.produces_for`):** Inspect downstream consumers listed in `okf.produces_for` so exported function signatures, file paths, and report schemas do not break downstream blocks.
6. **Graph Viewer Filtering:** Parsers building the judge Graph Viewer skip nodes with `viewer_visibility: "hidden"` (`docs/AGENTS.md`), anchor on `id: "overview"`, and render directed edges from `okf.depends_on`, `okf.references_domains`, `okf.produces_for`, and `okf.related_to`.

---

## 3. Step Self-Consistency Rules (Mandatory Protocol)

Every `docs/steps/step-bXX-*.md` work order follows a strict 5-section contract (`Inputs & Preconditions`, `High-Level Design`, `Deliverables`, `Testing & Quality Gates`, `Definition of Done`). Coding agents executing or updating a block must obey all five rules:

1. **Pre-Flight Verification of All `I#`:** Verify every row `I1..In` in Section 1 before writing code (file existence on disk, SHA-256 / `contract_version` alignment, required environment variables in `.env.local`, or active Docker/RunPod prerequisites).
2. **Strict Adherence to Scope Boundary & Hard Invariants (`§2.1`):** Implement everything in *In Scope*, touch nothing in *Out of Scope (Non-Goals)*, and treat *Hard Invariants* as non-negotiable (e.g., native `npm` workspaces only, zero constraint relaxation on `[]`, zero Python outside `ml/`, zero protected Pokémon assets).
3. **Workspace Ownership & Git Policy Enforcement (`§3`):** Create every deliverable `D1..Dn` at its exact specified path and workspace owner, obeying its `Git Policy`:
   * `tracked`: committed to Git cleanly.
   * `gitignored`: generated locally/ephemerally (`artifacts/*`, `*.gguf`, `.env.local`) and never staged.
   * `R2`: uploaded to Cloudflare R2 (or RustFS in `LOCAL-TEST-LAB`) via `scripts/r2-publish.mjs` only after passing upstream promotion gates.
4. **Sequential Gate Execution (`§4.1` -> `§4.2` -> `§5`):** Run all deliverable-level checks in Section 4.1 first, then execute every cross-deliverable blocking gate `QG1..QGn` in Section 4.2. Never mark any Definition of Done (`§5`) checkbox complete until all `QG#` thresholds pass with exit code `0`.
5. **Documentation Budget Discipline:** When updating or authoring step files, keep `elevator_pitch <= 100 words`, `High-Level Design <= 1000 words`, and `Definition of Done <= 250 words` so every work order remains self-contained and scannable in a single context window.

---

## 4. Global Verification & Escalation Rules

### Mandatory Verification Commands (Native `npm`, Node >= 22)
Run the relevant root verification scripts before closing any task or pull request:
* `npm run typecheck` — Global TypeScript strict check (`tsc --noEmit`) across all JS/TS workspaces.
* `npm run test` — Unit and integration test suites across workspaces.
* `npm run contracts:check` — Validates `contracts/dsl.gbnf` SHA-256, `contract_version` (`dsl-v1-<12-hex>`), `contracts/prompts.json`, and all Draft 2020-12 JSON Schemas.
* `npm run check:hygiene && npm run check:licenses` — Verifies zero tracked binaries/secrets/vendored `unsloth*` code, `update = none` submodule hygiene, zero *flavor text*/media leaks, and permissive-only production licenses (`GPL;AGPL;LGPL;CC-BY-NC` blocked).
* `npm run check:all` — Full repository verification umbrella executed at block handover and pre-submission freeze (`B13-PRE`).

### Escalation & Non-Relaxation Policy
* **Halt Only on Missing Hard Specs, and Escalate:** Halt and escalate strictly when a **Hard Invariant**, a **cross-boundary JSON/GBNF/Prompt contract** (`contracts/*`), or a **blocking Go/No-Go threshold** is missing or marked `[TBD]`. Coding agents are explicitly authorized to define and concretize internal or package-level TypeScript interfaces (`RankedSolution`, `ActionSolution`, `ResultCard`, `ProgressEvent`, `TerminalPreset`, `CatalogItem`, `GraphRunner`, and internal `apps/web/src/infra/*` helper/RPC types) during `B02`, `B07a1`, and `B07a2`, so long as they strictly satisfy all normative field rules, invariants, and JSON Schemas in `docs/domains/*.md` and `contracts/schemas/*.json`.
* **Never Relax Failing Gates:** If a model checkpoint, ETL check, or browser chaos test fails a `QG#` threshold or `B05` Go/No-Go criterion, fix the underlying defect or follow the domain's documented fallback/cut-line—never weaken test assertions or lower threshold numbers to force a pass.
* **Contract Freeze Protection:** Never edit `contracts/dsl.gbnf`, `contracts/prompts.json`, or `contracts/schemas/*.json` unilaterally during downstream blocks (`B03a`–`B13`). Any contract revision requires updating `dsl_gbnf_sha256` and `contract_version` simultaneously and re-running `npm run contracts:check`.
* **Standing Dependency Attribution Policy:** Any block adding a production npm package, self-hosted font, or R2 weight asset must update `/THIRD_PARTY_NOTICES.md` before closing its DoD (`domain-licensing-and-ip` §2.2).
* **`[DISCUSS IT WITH HUMAN]` Tasks:** When a work order marks a task or deliverable `[DISCUSS IT WITH HUMAN]` (e.g., demo video production in `B13`), halt autonomous guesswork and coordinate directly with the human owner before marking the gate complete.