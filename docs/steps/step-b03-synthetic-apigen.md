---
id: "step-b03-synthetic-apigen"
title: "B03 · Synthetic Dataset Pipeline & 3-Stage APIGen Filtering"
kind: "step"
viewer_visibility: "primary"
done: false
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
    - "step-b04-training-gguf"
elevator_pitch: >
  Implements PokéBreeder's Program-First synthetic dataset generator and three-stage APIGen
  filtering pipeline (B3 + Patch B3.1) in Node/TypeScript. By sampling valid and intentionally
  impossible Gen 9 queries directly from data/pokedex.rl, executing them through the real
  TypeScript RelateDB solver, and paraphrasing via a permissive multi-teacher mix
  (deepseek-v4.1-flash and gpt-oss:120b) audited by a cross-family gemma4 judge, B03 produces
  11,200 stateless Task A/B rows aligned 1:1 with wllama. Enforced UTC off-peak guards, grouped
  anti-leakage splits, and contract-hash pinning deliver clean, reproducible training inputs for
  RunPod fine-tuning.
---

# B03 · Synthetic Dataset Pipeline & 3-Stage APIGen Filtering

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Synthetic dataset stratification, `85/15` mix, UTC guard & APIGen spec | `Domain Spec` | `domain-synthetic-apigen` (`docs/domains/synthetic-apigen.md` §§1–4) | Read §§1–4; confirm quotas (`8,000`/`3,200` full, `400`/`160` pilot), UTC window, and 3-stage filters. |
| `I2` | SSOT grammar, system prompts & row validation schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/schemas/dataset-row.schema.json`) | Read-only; verify `npm run contracts:check` exits `0` and lock `contract_version`. |
| `I3` | `CORE.3-R` solver ranking & `BrainTop1Payload` (`K = 1`) format | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§2–3) | Confirm `<SOLVER_RESULT nonce="...">` serialization and `shown: 0 \| 1` semantics. |
| `I4` | Permissive model supply-chain & IP exclusions | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 3.1) | Confirm `deepseek-v4.1-flash` (`MIT`), `gpt-oss:120b` (`Apache-2.0`), `gemma4` (`Apache-2.0`) only; block `glm-5.*`. |
| `I5` | Verified RelateDB store, Node runner & entity catalog | `Artifact` | `step-b01-etl-relate` (`data/pokedex.rl`, `packages/relate-node`, `packages/core/src/generated/catalog.ts`) | Verify `npm run etl:validate` (`F0.4`) passes on `data/pokedex.rl`. |
| `I6` | Core DSL parser, Cypher compiler & deterministic solver | `Artifact` | `step-b02-core-dsl-solver` (`packages/core`) | Verify `npm run test -w packages/core` passes with exit code `0`. |
| `I7` | Ollama Cloud API Pro key | `Env/Tool` | `OLLAMA_API_KEY` in `.env.local` (gitignored; `docs/asset/HUMAN-SETUP.md` §2) | Verify single-account Pro API key is present locally; enforce `concurrency <= 3`. |
| `I8` | Pre-authored Golden Eval Set (for full-run disjointness check) | `Contract SSOT` | `step-b05-eval-cli` Phase A (`contracts/golden-eval.jsonl`) | Read-only; required prior to `npm run synth:full` (`QG3`) after `B05 Phase A` authors the 250 cases post-`B01 + B02`. |

---

**Transitive/optional inputs:** `domain-schema-gen9-relate` governs the RelateDB store consumed in `I5`; `I8` is a phase-gated early unlock (`AGENTS.md` §2.3) with no DAG edge.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Implementing `tools/synth` in Node/TypeScript (`npm` workspaces) covering Program-First & Query-First samplers, multi-teacher router, mandatory UTC off-peak runtime guard, 3-stage APIGen verification pipeline, grouped splitter (`train`/`val`), and generating both the 5% pilot dataset (`400` Task A + `160` Task B) and full dataset (`8,000` Task A + `3,200` Task B + `imatrix-calib.txt`).
- **Out of Scope (Non-Goals):** Modifying `contracts/dsl.gbnf`, `contracts/prompts.json`, or `packages/core` solver rules (`B02`); running Python training, QAT, or GGUF export (`B04`); authoring `contracts/golden-eval.jsonl` (`B05 Phase A`); B03 only consumes it read-only during `QG3`. Committing large JSONL datasets or calibration files to Git is also out of scope.
- **Hard Invariants:**
  - **Zero Logic Drift (`domain-synthetic-apigen` §1):** `tools/synth` runs exclusively in Node/TypeScript importing `packages/core` and `packages/relate-node` directly against `data/pokedex.rl`—zero Python code.
  - **Permissive Open-Weight Stack & Single-Account ToS (`domain-licensing-and-ip` §3.1):** Invoke strictly `deepseek-v4.1-flash` (`MIT`), `gpt-oss:120b` (`Apache-2.0`), and `gemma4` (`Apache-2.0`) via one Ollama Cloud Pro API key (`concurrency <= 3`); `glm-5.4` and `glm-5.3` are prohibited.
  - **UTC Off-Peak Guard (`domain-synthetic-apigen` §3.2):** Block `deepseek-v4.1-flash` requests during **`Mon–Fri 11:50–18:05 UTC`** at both batch pre-flight and per-task dequeue using UTC clock methods only (`getUTCDay()`, `getUTCHours()`, `getUTCMinutes()`).
  - **1:1 Stateless `wllama` Alignment & Pinning:** Every row stamps `contract_version` (`dsl-v1-<12-hex>`), carries `messages[0].content` byte-identical to `contracts/prompts.json`, emits override-only DSL strings, wraps Task B payloads with a fresh random 6-hex `nonce`, and includes zero `abstain` rows in Task B.
  - **Zero Split & Eval Leakage:** Partition `train` (95%) and `val` (5%) synchronously across Task A and Task B by `split_group_key` (`train ∩ val = ∅`; external unseen evaluation is owned exclusively by `contracts/golden-eval.jsonl`), ensure zero overlap with `contracts/golden-eval.jsonl`, and sample `imatrix-calib.txt` strictly from `train`.

### 2.2 Architecture, Data Flow & Integration Notes

`B03` turns verified RelateDB graph structures into validated stateless fine-tuning streams across four pipeline stages (`I1..I8 -> D1..D6`):

1. **Program-First & Query-First Sampling (`D1` — `tools/synth/src/sampler/`):**
   - **In-Domain Intents (`breeding_plan`, `evolution_path`, `egg_bridge`):** Deterministically samples valid and intentionally impossible (`[]`) Gen 9 queries from `data/pokedex.rl` matching the 7-category stratification (`domain-synthetic-apigen` §2.2), executes them in-process via `packages/core` + `packages/relate-node` to record ground-truth `SolveResponse` and `BrainTop1Payload`, and generates natural English `user_query` paraphrases using a rotated style-register matrix.
   - **Out-of-Scope (`abstain` — Category 5):** Synthesizes 50% *near-boundary* (IV/EV, damage math, VGC, pre-Gen 9/Megas) and 50% *hard out-of-scope* queries paired with gold `intent = abstain`.
   - Applies exact string deduplication plus per-category n-gram/Jaccard near-duplicate filtering and injects a fresh 6-hex `<SOLVER_RESULT nonce="...">` per Task B prompt.
2. **Multi-Teacher Router, Checkpointing & UTC Off-Peak Guard (`D2` — `tools/synth/src/llm/`):**
   - Routes `100%` of the 5% pilot to `deepseek-v4.1-flash` and enforces the category-weighted `~85% deepseek-v4.1-flash` / `~15% gpt-oss:120b` mix on the full run (`domain-synthetic-apigen` §2.2–§2.3), over-generating ~1.4×–1.6× raw candidates with `p-limit` (`concurrency <= 3`), exponential backoff, and append-only JSONL checkpoints.
   - Evaluates the UTC off-peak window (`Mon–Fri 11:50–18:05 UTC`) before batch start and before dequeuing every `deepseek-v4.1-flash` task—draining in-flight calls and flushing checkpoints cleanly at `11:50 UTC` (or auto-resuming at `18:05 UTC` with `--wait-offpeak`) while leaving `gpt-oss:120b` and `gemma4` unblocked.
3. **Three-Stage APIGen Verification (`D3` — `tools/synth/src/apigen/`):**
   - **Stage 1 (Format & Entity Checker, TS, `$0`):** Validates GBNF + `parseDsl()` syntax, `catalog.ts` entity resolution, zero spurious fields, and zero invented entities or `[]` donors in Task B prose.
   - **Stage 2 (Real Execution Checker, TS + `data/pokedex.rl`, `$0`):** Re-executes gold DSL against `data/pokedex.rl` to assert exact `status: "ok" | "empty"`, Category 6 multi-hop/Baby/regional metadata, and Task B payload parity.
   - **Stage 3 (Cross-Family Hostile Judge, `gemma4`):** Audits paraphrase ↔ gold DSL equivalence (including negations and Mirror Herb/Ditto overrides) and prose ↔ `BrainTop1Payload` faithfulness, logging pass rates and `reason_code` distributions separately per `teacher_model`.
4. **Synchronized Grouped Splitter & Two-Phase Execution (`D4`, `D5`, `D6`):**
   - Assigns splits at the `split_group_key` level (`(target, move)`, `(from, to)`, `(egg_group_a, egg_group_b)`) synchronously across Task A and Task B, validates all emitted records against `contracts/schemas/dataset-row.schema.json`, and extracts `imatrix-calib.txt` (~250 full / ~80 pilot) strictly from `train.jsonl`.
   - Runs `npm run synth:pilot` (`D5`) first to clear the mandatory Pilot Unlock Gate (`domain-synthetic-apigen` §3.4) before executing `npm run synth:full` (`D6`). This follows the documented pilot loop (`GRAPH.md` §3.1): `B03 Pilot [QG1+QG2] -> B04 Pilot Dry-Run -> B03 Full [QG3] -> B04 Full Training`.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `tools/synth/src/sampler/*` (`program-first.ts`, `query-first-abstain.ts`, `dedup.ts`, `sampler.test.ts`) | `tools/synth` | `tracked` | Stratified Gen 9 Program-First & Query-First samplers, style-register rotation, near-dedup, 6-hex nonce injection. | `QG1`, `QG2` |
| `D2` | `tools/synth/src/llm/*` (`ollama-client.ts`, `teacher-router.ts`, `offpeak-guard.ts`, `offpeak-guard.test.ts`) | `tools/synth` | `tracked` | Ollama Cloud Pro client (`concurrency <= 3`), `100/0` pilot & `85/15` full router, UTC off-peak guard, append-only checkpoints. | `QG1`, `QG4` |
| `D3` | `tools/synth/src/apigen/*` (`stage1-format.ts`, `stage2-exec.ts`, `stage3-judge.ts`, `apigen.test.ts`) | `tools/synth` | `tracked` | 3-stage APIGen verification pipeline (deterministic TS format & `.rl` execution + hostile `gemma4` judge + per-teacher telemetry). | `QG1`, `QG2` |
| `D4` | `tools/synth/src/pipeline/*` (`splitter.ts`, `exporter.ts`, `cli.ts`, `pipeline.test.ts`) | `tools/synth` | `tracked` | Grouped 95/5 cross-task splitter, `dataset-row.schema.json` validator, `imatrix-calib.txt` extractor (`npm run synth:pilot` / `synth:full`). | `QG1`, `QG3` |
| `D5` | `artifacts/datasets/pilot/{train.jsonl,val.jsonl,imatrix-calib.txt,pilot-audit-report.json}` | `tools/synth` (`artifacts/`) | `gitignored` | 5% pilot dataset (`400` Task A + `160` Task B, `100% deepseek-v4.1-flash`) + telemetry for Pilot Unlock Gate. | `QG2`, `QG4` |
| `D6` | `artifacts/datasets/full/{train.jsonl,val.jsonl,imatrix-calib.txt,synth-summary.json}` | `tools/synth` (`artifacts/`) | `gitignored` | Full dataset (`8,000` Task A + `3,200` Task B, `85/15` teacher mix, ~10,640 train / ~560 val + 250 `imatrix` lines). | `QG3`, `QG4` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Sampler stratification & nonce tests | `npm run test -w tools/synth -- src/sampler` | Covers all 7 categories & 4 intents; fresh 6-hex nonces emitted; zero `abstain` rows in Task B. |
| `D2` | UTC off-peak guard & router unit tests | `npm run test -w tools/synth -- src/llm` | Mocked UTC timestamps (`11:49`, `11:50`, `18:04`, `18:05` UTC, Sat `14:00` UTC) block/allow DeepSeek accurately; `gpt-oss:120b` & `gemma4` stay unblocked. |
| `D3` | Stage 1 & Stage 2 deterministic filter tests | `npm run test -w tools/synth -- src/apigen` | Rejects malformed DSL, uncataloged entities, wrong `[]` status, and hallucinated Task B donors with `$0` API calls. |
| `D4` | Schema, prompt-parity & split leakage tests | `npm run test -w tools/synth -- src/pipeline` | 100% rows pass `dataset-row.schema.json`; `messages[0].content` matches `contracts/prompts.json`; zero cross-split `split_group_key` overlap. |
| `D5` | 5% pilot generation & audit | `npm run synth:pilot` | Produces `400` Task A + `160` Task B clean rows + `80`-line `imatrix-calib.txt` (`train`-only) with per-category pass telemetry. |
| `D6` | Full dataset generation & integrity audit | `npm run synth:full` | Produces `8,000` Task A + `3,200` Task B clean rows (`~85%` DeepSeek / `~15%` `gpt-oss:120b`) + `250`-line `imatrix-calib.txt`. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Deterministic Unit, UTC Guard & Anti-Leakage Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`
  - **Command / Procedure:** `npm run test -w tools/synth && npm run typecheck`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass on UTC boundary clock tests, Stage 1/2 synthetic fixtures, and cross-task `split_group_key` disjointness checks.
- **`QG2` · 5% Pilot Unlock Gate (Mandatory Before Full Generation):**
  - **Covers:** `D1`, `D3`, `D4`, `D5`
  - **Command / Procedure:** Execute `npm run synth:pilot`, inspect `pilot-audit-report.json`, and have the human author manually audit 30–50 random passing/failing pilot rows for human-vs-`gemma4` calibration using the 3-point rubric (`domain-synthetic-apigen` §3.4: role/polarity inversion, entity/mechanic fabrication, empty `[]` dishonesty). The subsequent `B04` pilot dry run is a separate early-unlock handshake (see `GRAPH.md` §3.1), not part of this gate.
  - **Blocking Threshold (Pass/Fail):** Overall APIGen pass rate **$\ge 75\%$** with no category collapsing; **`>= 90%` human-vs-`gemma4` agreement** (verifying `donor <-> target` inversions and `[]` honesty, single human author sign-off). Passing this gate unlocks the `B04` pilot dry run; `B04` passing its pilot gates in turn unlocks `synth:full`.
- **`QG3` · Full Dataset Quota, Contract Pinning & Disjointness Gate:**
  - **Covers:** `D4`, `D6`
  - **Command / Procedure:** Precondition: `B04` Pilot Dry Run (`QG1` + `QG2` on the pilot split) has passed. Run the automated dataset verifier over `artifacts/datasets/full/{train,val}.jsonl`, `imatrix-calib.txt`, and `contracts/golden-eval.jsonl` (authored in `B05 Phase A`).
  - **Blocking Threshold (Pass/Fail):** Exact quotas (`8,000` Task A + `3,200` Task B, `0` Task B `abstain` rows, `~85/15` teacher mix); 100% `dataset-row.schema.json` validity and `contract_version` match; `train ∩ val = ∅`; `100%` `user_query` text disjointness + ~35%–40% unseen entity-pair holdout vs. `contracts/golden-eval.jsonl`; `imatrix-calib.txt` drawn 100% from `train`.
- **`QG4` · Repo Hygiene & Supply-Chain Compliance Gate:**
  - **Covers:** `D2`, `D5`, `D6`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero tracked `.jsonl`/`.txt` dataset files in Git, zero leaked API keys, and zero calls to prohibited models (`glm-5.4`, `glm-5.3`).

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D6` created at their exact paths and workspace owners respecting `Git Policy` (`tools/synth` source tracked; `artifacts/datasets/*` gitignored).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG4` pass with exit code `0`, including the mandatory 5% Pilot Unlock Gate (`QG2`) prior to full generation.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (pure Node/TS execution on `data/pokedex.rl`, permissive-only teacher/judge stack with `concurrency <= 3`, active `Mon–Fri 11:50–18:05 UTC` DeepSeek off-peak guard, exact `contract_version` and `contracts/prompts.json` parity, zero cross-split leakage).
- [ ] Handover ready (`train.jsonl`, `val.jsonl`, `imatrix-calib.txt`) to unblock `step-b04-training-gguf`.