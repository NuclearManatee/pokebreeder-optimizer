---
id: "step-b03a-synth-pilot"
title: "B03a · Synthetic Pipeline & 5% Pilot Dataset"
kind: "step"
viewer_visibility: "primary"
done: true
okf:
  version: "1.0"
  depends_on:
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
  references_domains:
    - "domain-synthetic-apigen"
    - "domain-dsl-and-contracts"
    - "domain-solver-ranking"
    - "domain-licensing-and-ip"
    - "domain-schema-gen9-relate"
  produces_for:
    - "step-b04a-training-pilot"
    - "step-b03b-synth-full"
elevator_pitch: >
  Implements PokéBreeder's Program-First synthetic dataset generator and three-stage APIGen
  filtering pipeline (B3 + Patch B3.1) in Node/TypeScript under tools/synth, and validates it on
  the 5% pilot dataset (400 Task A + 160 Task B rows, 100% deepseek-v4.1-flash). Executing
  real TypeScript RelateDB queries against data/pokedex.rl with strict UTC off-peak guards,
  concurrency <= 3, grouped 90/5/5 anti-leakage splits, and cross-family gemma4 auditing, B03a
  delivers a verified pilot split unblocking RunPod dry-run validation (B04a) ahead of full
  generation (B03b).
---

# B03a · Synthetic Pipeline & 5% Pilot Dataset

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Synthetic dataset stratification, `85/15` mix, UTC guard & APIGen spec | `Domain Spec` | `domain-synthetic-apigen` (`docs/domains/synthetic-apigen.md` §§1–4) | Read §§1–4; confirm pilot quotas (`400`/`160`), UTC window, and 3-stage filters. |
| `I2` | SSOT grammar, system prompts & row validation schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/schemas/dataset-row.schema.json`) | Read-only; verify `npm run contracts:check` exits `0` and lock `contract_version`. |
| `I3` | `CORE.3-R` solver ranking & `BrainTop1Payload` (`K = 1`) format | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§2–3) | Confirm `<SOLVER_RESULT nonce="...">` serialization and `shown: 0 \| 1` semantics. |
| `I4` | Permissive model supply-chain & IP exclusions | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 3.1) | Confirm `deepseek-v4.1-flash` (`MIT`), `gpt-oss:120b` (`Apache-2.0`), `gemma4` (`Apache-2.0`) only; block `glm-5.*`. |
| `I5` | Verified RelateDB store, Node runner & entity catalog | `Artifact` | `step-b01-etl-relate` (`data/pokedex.rl`, `packages/relate-node`, `packages/core/src/generated/catalog.ts`) | Verify `npm run etl:validate` (`F0.4`) passes on `data/pokedex.rl`. |
| `I6` | Core DSL parser, Cypher compiler & deterministic solver | `Artifact` | `step-b02-core-dsl-solver` (`packages/core`) | Verify `npm run test -w packages/core` passes with exit code `0`. |
| `I7` | Ollama Cloud API Pro key | `Env/Tool` | `OLLAMA_API_KEY` in `.env.local` (gitignored; `docs/asset/HUMAN-SETUP.md` §2) | Verify single-account Pro API key is present locally; enforce `concurrency <= 3`. |

---

**Transitive/optional inputs:** `domain-schema-gen9-relate` governs the RelateDB store consumed in `I5`.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Implementing `tools/synth` in Node/TypeScript (`npm` workspaces) covering Program-First & Query-First samplers, multi-teacher router, mandatory UTC off-peak runtime guard, 3-stage APIGen verification pipeline, synchronized grouped `90/5/5` splitter (`train`/`val`/`test`), and generating + auditing the 5% pilot dataset (`400` Task A + `160` Task B + `80`-line `imatrix-calib.txt`).
- **Out of Scope (Non-Goals):** Modifying `contracts/dsl.gbnf` or `packages/core` rules (`B02`); running full-scale `npm run synth:full` generation & Golden Eval disjointness (`B03b`); running Python training, QAT, or GGUF export (`B04a`/`B04b`); authoring `contracts/golden-eval.jsonl` (`B05 Phase A`). Committing `.jsonl`/`.txt` datasets to Git is out of scope.
- **Hard Invariants:**
  - **Zero Logic Drift (`domain-synthetic-apigen` §1):** `tools/synth` runs exclusively in Node/TypeScript importing `packages/core` and `packages/relate-node` directly against `data/pokedex.rl`—zero Python code.
  - **Permissive Open-Weight Stack & Single-Account ToS (`domain-licensing-and-ip` §3.1):** Invoke strictly `deepseek-v4.1-flash` (`MIT`), `gpt-oss:120b` (`Apache-2.0`), and `gemma4` (`Apache-2.0`) via one Ollama Cloud Pro API key (`concurrency <= 3`); `glm-5.4` and `glm-5.3` are prohibited.
  - **UTC Off-Peak Guard (`domain-synthetic-apigen` §3.2):** Block `deepseek-v4.1-flash` requests during **`Mon–Fri 11:50–18:05 UTC`** at both batch pre-flight and per-task dequeue using UTC clock methods only (`getUTCDay()`, `getUTCHours()`, `getUTCMinutes()`).
  - **1:1 Stateless `wllama` Alignment & Pinning:** Every row stamps `contract_version` (`dsl-v1-<12-hex>`), carries `messages[0].content` byte-identical to `contracts/prompts.json`, emits override-only DSL strings, wraps Task B payloads with a fresh random 6-hex `nonce`, and includes zero `abstain` rows in Task B.
  - **Zero Split Leakage:** Partition `train` (90%), `val` (5%), and `test` (5%) synchronously across Task A and Task B by `split_group_key` (`train ∩ val ∩ test = ∅`), and sample `imatrix-calib.txt` strictly from `train`.

### 2.2 Architecture, Data Flow & Integration Notes

`B03a` implements the complete `tools/synth` software and validates it on the 5% pilot dataset (`I1..I7 -> D1..D5`):

1. **Program-First & Query-First Sampling (`D1` — `tools/synth/src/sampler/`):**
   - Deterministically samples valid and intentionally impossible (`[]`) Gen 9 queries from `data/pokedex.rl` across the 7-category stratification (`domain-synthetic-apigen` §2.2), executes them via `packages/core` + `packages/relate-node` to record ground-truth `SolveResponse` and `BrainTop1Payload`, and rotates the 5 style registers (`direct`, `gamer_slang`, `terse_terminal`, `uncertain_indirect`, `mild_typo`).
   - Synthesizes Category 5 `abstain` prompts (`50%` near-boundary / `50%` hard out-of-scope), applies exact + n-gram/Jaccard near-dedup, and injects a fresh 6-hex `<SOLVER_RESULT nonce="...">` per Task B prompt.
2. **Multi-Teacher Router, Checkpointing & UTC Off-Peak Guard (`D2` — `tools/synth/src/llm/`):**
   - Routes `100%` of the 5% pilot to `deepseek-v4.1-flash` (while implementing the category-weighted `~85/15` DeepSeek/`gpt-oss:120b` router for `B03b`), enforces `p-limit` (`concurrency <= 3`), exponential backoff, append-only JSONL checkpoints, and the `Mon–Fri 11:50–18:05 UTC` off-peak guard.
3. **Three-Stage APIGen Verification (`D3` — `tools/synth/src/apigen/`):**
   - **Stage 1 (TS, `$0`):** GBNF + `parseDsl()` validation, `catalog.ts` entity resolution, zero spurious fields/slang leaks, zero invented `[]` donors in Task B prose.
   - **Stage 2 (TS + `data/pokedex.rl`, `$0`):** Re-executes gold DSL against `data/pokedex.rl` to confirm exact `status` and multi-hop/Baby/regional metadata.
   - **Stage 3 (`gemma4` Judge):** Audits paraphrase ↔ gold DSL equivalence and prose ↔ `BrainTop1Payload` faithfulness with structured `reason_code` telemetry.
4. **Synchronized Grouped Splitter & 5% Pilot Export (`D4`, `D5` — `tools/synth/src/pipeline/`):**
   - Splits `train`/`val`/`test` (`90/5/5` = `504` / `28` / `28` pilot rows) at `split_group_key` granularity with minority-intent capping, validates 100% of rows against `contracts/schemas/dataset-row.schema.json`, writes `imatrix-calib.txt` (`80` `train`-only lines) + `pilot-audit-report.json` + `manual-audit-samples.json`, and clears `QG1` + `QG2` to unblock `B04a`.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `tools/synth/src/sampler/*` (`program-first.ts`, `query-first-abstain.ts`, `dedup.ts`, `sampler.test.ts`) | `tools/synth` | `tracked` | Stratified Gen 9 Program-First & Query-First samplers, style-register rotation, near-dedup, 6-hex nonce injection. | `QG1`, `QG2` |
| `D2` | `tools/synth/src/llm/*` (`ollama-client.ts`, `teacher-router.ts`, `offpeak-guard.ts`, `offpeak-guard.test.ts`) | `tools/synth` | `tracked` | Ollama Cloud Pro client (`concurrency <= 3`), `100/0` pilot & `85/15` full router, UTC off-peak guard, append-only checkpoints. | `QG1`, `QG4` |
| `D3` | `tools/synth/src/apigen/*` (`stage1-format.ts`, `stage2-exec.ts`, `stage3-judge.ts`, `apigen.test.ts`) | `tools/synth` | `tracked` | 3-stage APIGen verification pipeline (deterministic TS format & `.rl` execution + hostile `gemma4` judge + per-teacher telemetry). | `QG1`, `QG2` |
| `D4` | `tools/synth/src/pipeline/*` (`splitter.ts`, `exporter.ts`, `cli.ts`, `pipeline.test.ts`) | `tools/synth` | `tracked` | Grouped `90/5/5` cross-task splitter (`train`/`val`/`test`), `dataset-row.schema.json` validator, `imatrix-calib.txt` extractor. | `QG1`, `QG2` |
| `D5` | `artifacts/datasets/pilot/{train.jsonl,val.jsonl,test.jsonl,imatrix-calib.txt,pilot-audit-report.json,manual-audit-samples.json}` | `tools/synth` (`artifacts/`) | `gitignored` | Verified 5% pilot dataset (`400` Task A + `160` Task B, `100% deepseek-v4.1-flash`; `504/28/28` split + `80` `imatrix` lines) + audit telemetry. | `QG2`, `QG4` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Sampler stratification & nonce tests | `npm run test -w tools/synth -- src/sampler` | Covers all 7 categories & 4 intents; fresh 6-hex nonces emitted; zero `abstain` rows in Task B. |
| `D2` | UTC off-peak guard & router unit tests | `npm run test -w tools/synth -- src/llm` | Mocked UTC timestamps (`11:49`, `11:50`, `18:04`, `18:05` UTC, Sat `14:00` UTC) block/allow DeepSeek accurately; `concurrency <= 3` enforced. |
| `D3` | Stage 1 & Stage 2 deterministic filter tests | `npm run test -w tools/synth -- src/apigen` | Rejects malformed DSL, uncataloged entities, wrong `[]` status, and hallucinated Task B donors with `$0` API calls. |
| `D4` | Schema, prompt-parity & split leakage tests | `npm run test -w tools/synth -- src/pipeline` | 100% rows pass `dataset-row.schema.json`; `messages[0].content` matches `contracts/prompts.json`; zero cross-split `split_group_key` overlap. |
| `D5` | 5% pilot generation & verify-only check | `npm run synth:pilot && npm run synth:pilot -w tools/synth -- --verify-only` | Produces `400` Task A + `160` Task B clean rows (`504/28/28`) + `80`-line `train`-only `imatrix-calib.txt`. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Deterministic Unit, UTC Guard & Anti-Leakage Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`
  - **Command / Procedure:** `npm run test -w tools/synth && npm run typecheck`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass on UTC boundary clock tests, Stage 1/2 synthetic fixtures, `concurrency <= 3`, and cross-split `split_group_key` disjointness.
- **`QG2` · 5% Pilot Unlock Gate (Mandatory Before `B04a`):**
  - **Covers:** `D1`, `D3`, `D4`, `D5`
  - **Command / Procedure:** Run `npm run synth:pilot`, verify `pilot-audit-report.json` (`99.3%` Stage 3 pass rate on clean regeneration; `0` Stage 2 fails), and audit 50 pilot rows (`manual-audit-samples.json`) under the 3-point rubric (`domain-synthetic-apigen` §3.4).
  - **Blocking Threshold (Pass/Fail):** Overall APIGen pass rate $\ge 75\%$ with no category collapsing; $\ge 90\%$ human-vs-`gemma4` calibration agreement. Clears entry to `B04a` RunPod pilot dry run.
- **`QG4` · Repo Hygiene & Supply-Chain Compliance Gate:**
  - **Covers:** `D2`, `D5`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero tracked `.jsonl`/`.txt` dataset files in Git, zero leaked API keys, and zero calls to prohibited models (`glm-5.4`, `glm-5.3`).

---

## 5. Definition of Done (Max 250 words)

- [x] All deliverables `D1..D5` created at their exact paths and workspace owners respecting `Git Policy` (`tools/synth` source tracked; `artifacts/datasets/pilot/*` gitignored).
- [x] All Section 4.1 deliverable checks and blocking gates `QG1`, `QG2`, and `QG4` pass with exit code `0`.
- [x] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [x] Zero violations of Section 2.1 *Hard Invariants* (pure Node/TS execution on `data/pokedex.rl`, permissive-only teacher/judge stack with `concurrency <= 3`, active `Mon–Fri 11:50–18:05 UTC` DeepSeek off-peak guard, exact `contract_version` and `contracts/prompts.json` parity, zero cross-split leakage).
- [x] Handover ready (`artifacts/datasets/pilot/{train,val,test}.jsonl` and `imatrix-calib.txt`) to unblock `step-b04a-training-pilot` and `step-b03b-synth-full`.
