---
id: "step-b03b-synth-full"
title: "B03b · Full Synthetic Dataset (11,200 Rows) & Eval Disjointness"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b03a-synth-pilot"
    - "step-b04a-training-pilot"
  references_domains:
    - "domain-synthetic-apigen"
    - "domain-dsl-and-contracts"
    - "domain-solver-ranking"
    - "domain-licensing-and-ip"
    - "domain-schema-gen9-relate"
  produces_for:
    - "step-b04b-training-full"
elevator_pitch: >
  Executes PokéBreeder's full synthetic dataset generation pipeline (npm run synth:full) once
  both the B03a 5% pilot audit and the B04a RunPod pilot dry run succeed and B05 Phase A
  publishes contracts/golden-eval.jsonl. Routing ~85% deepseek-v4.1-flash and ~15% gpt-oss:120b
  under the strict Mon–Fri 11:50–18:05 UTC off-peak guard with concurrency <= 3, it emits 8,000
  Task A and 3,200 Task B APIGen-verified rows across synchronized 90/5/5 train/val/test splits
  with 100% Golden Eval text disjointness and 250 train-only imatrix lines to unblock B04b.
---

# B03b · Full Synthetic Dataset (11,200 Rows) & Eval Disjointness

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Full-dataset stratification, `85/15` mix, UTC guard & disjointness rules | `Domain Spec` | `domain-synthetic-apigen` (`docs/domains/synthetic-apigen.md` §§1–4) | Read §§1–4; confirm full quotas (`8,000`/`3,200`), UTC guard, and cut-line rule (`GRAPH.md` §3.2). |
| `I2` | SSOT grammar, prompts & row validation schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/schemas/dataset-row.schema.json`) | Read-only; verify `npm run contracts:check` exits `0` and lock `contract_version`. |
| `I3` | Permissive model stack & `concurrency <= 3` cap | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 3.1) | Confirm `deepseek-v4.1-flash`, `gpt-oss:120b`, `gemma4` only; block `glm-5.*`. |
| `I4` | Verified RelateDB store & deterministic solver | `Artifact` | `step-b01-etl-relate` + `step-b02-core-dsl-solver` (`data/pokedex.rl`, `packages/core`) | Verify `npm run etl:validate` (`F0.4`) and `npm run test -w packages/core` pass. |
| `I5` | Tracked `tools/synth` pipeline & audited pilot baseline | `Artifact` | `step-b03a-synth-pilot` (`tools/synth`) | Confirm `B03a` `done: true` and `npm run test -w tools/synth` exits `0`. |
| `I6` | Proven RunPod pilot dry-run handshake | `Artifact` | `step-b04a-training-pilot` (`artifacts/models/training-report.json`) | Confirm `B04a` `done: true` (pilot training, GGUF export, Gate 3 & staging verified before full synth spend). |
| `I7` | Ollama Cloud API Pro key | `Env/Tool` | `OLLAMA_API_KEY` in `.env.local` (gitignored; `docs/asset/HUMAN-SETUP.md` §2) | Confirm active Pro key; launch `--wait-offpeak` cleanly outside `Mon–Fri 11:50–18:05 UTC`. |
| `I8` | Pre-authored hostile Golden Eval Set | `Contract SSOT` | `step-b05-eval-cli` Phase A (`contracts/golden-eval.jsonl`) | Read-only; **mandatory before `synth:full` / `QG3`** so `tools/synth` enforces 100% text disjointness and ~35%–40% unseen entity-pair holdout. |

---

**Transitive/optional inputs:** `domain-solver-ranking` and `domain-schema-gen9-relate` are reached through `I4`/`I5`; `I8` is a phase-gated early unlock (`B05 Phase A` after `B01 + B02`) with no DAG edge back from `B05`.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Executing `npm run synth:full` cleanly with resumable checkpoints against `data/pokedex.rl` and `contracts/golden-eval.jsonl`, verifying full quotas (`8,000` Task A + `3,200` Task B; `~85% deepseek-v4.1-flash / ~15% gpt-oss:120b`), exporting synchronized `90/5/5` (`train`/`val`/`test`) JSONL files + `250`-line `imatrix-calib.txt` + `synth-summary.json`, and passing `QG3` + `QG4`.
- **Out of Scope (Non-Goals):** Modifying `contracts/*` (`B02`), authoring `contracts/golden-eval.jsonl` (`B05 Phase A`), running RunPod training or GGUF export (`B04b`), or staging any `.jsonl`/`.txt` dataset files in Git.
- **Hard Invariants:**
  - **Mandatory `B04a` + `B05 Phase A` Pre-Flight:** Never launch `synth:full` before `B04a` clears Gate 3 and `contracts/golden-eval.jsonl` exists on disk.
  - **UTC Off-Peak & Concurrency Cap:** Enforce `Mon–Fri 11:50–18:05 UTC` blocking on `deepseek-v4.1-flash` (`--wait-offpeak` recommended overnight CET) and `concurrency <= 3`.
  - **Strict Quota & Teacher Balance:** Target `8,000` Task A + `3,200` Task B (`0` Task B `abstain` rows; category-weighted `~85/15` teacher mix); apply the documented hackathon cut-line (`4,000–5,000` Task A + `1,600–2,000` Task B) only if API throughput stalls (`GRAPH.md` §3.2).
  - **Zero Split & Golden Eval Leakage:** `train ∩ val ∩ test = ∅` by `split_group_key`; `100%` `user_query` text disjointness and ~35%–40% unseen entity-pair holdout vs `contracts/golden-eval.jsonl`; `imatrix-calib.txt` sampled 100% from `train`.

### 2.2 Architecture, Data Flow & Integration Notes

`B03b` scales the `B03a`-verified `tools/synth` pipeline to full training volume (`I1..I8 -> D1`):

1. **Disjoint Pre-Seeding Against `contracts/golden-eval.jsonl`:**
   - Loads `contracts/golden-eval.jsonl` into `QueryDeduplicator` and sampler holdout filters (`~35%–40%` entity pairs withheld from `train` while allowing canonical demo pairs under distinct paraphrased queries).
2. **Off-Peak Multi-Teacher Generation & 3-Stage APIGen Audit:**
   - Executes `npm run synth:full -- --wait-offpeak`, routing ~85% `deepseek-v4.1-flash` and ~15% `gpt-oss:120b` across the 7-category stratification with append-only checkpointing (`checkpoint.jsonl`), per-teacher Stage 1/2/3 pass logging, and `gemma4` hostile auditing.
3. **Final Full-Dataset Verification (`QG3`):**
   - Runs `npm run synth:full -w tools/synth -- --verify-only` to validate schema conformance, `contract_version` uniformity, `90/5/5` cross-task split integrity (~10,080 `train` / ~560 `val` / ~560 `test`), `250`-line train-only `imatrix-calib.txt`, and zero overlap with `contracts/golden-eval.jsonl`, emitting `synth-summary.json` to unblock `B04b`.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `artifacts/datasets/full/{train.jsonl,val.jsonl,test.jsonl,imatrix-calib.txt,synth-summary.json}` | `tools/synth` (`artifacts/`) | `gitignored` | Full dataset (`8,000` Task A + `3,200` Task B, `~85/15` teacher mix, ~10,080 train / ~560 val / ~560 test + `250`-line train-only `imatrix-calib.txt`), schema- and disjointness-verified. | `QG3`, `QG4` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Full dataset generation & verifier | `npm run synth:full -- --wait-offpeak && npm run synth:full -w tools/synth -- --verify-only` | Produces `8,000` Task A + `3,200` Task B clean rows (`~85%` DeepSeek / `~15%` `gpt-oss:120b`, `0` Task B `abstain`) + `250`-line `imatrix-calib.txt`; 100% schema pass. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG3` · Full Dataset Quota, Contract Pinning & Disjointness Gate:**
  - **Covers:** `D1`
  - **Command / Procedure:** Execute `npm run synth:full -w tools/synth -- --verify-only` against `artifacts/datasets/full/*` and `contracts/golden-eval.jsonl`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; exact quotas (`8,000` Task A + `3,200` Task B, or documented cut-line freeze in `synth-summary.json`), `0` Task B `abstain` rows, `~85/15` teacher mix, 100% `dataset-row.schema.json` + `contract_version` parity, `train ∩ val ∩ test = ∅`, `100%` `user_query` text disjointness + ~35%–40% unseen entity-pair holdout vs `contracts/golden-eval.jsonl`, and `250` lines in `imatrix-calib.txt` drawn 100% from `train`.
- **`QG4` · Repo Hygiene & Supply-Chain Compliance Gate:**
  - **Covers:** `D1`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero tracked `.jsonl`/`.txt` dataset files in Git, zero leaked API keys, and zero calls to prohibited models (`glm-5.4`, `glm-5.3`).

---

## 5. Definition of Done (Max 250 words)

- [ ] Deliverable `D1` (`artifacts/datasets/full/*`) generated cleanly and verified while respecting `Git Policy` (all dataset artifacts gitignored).
- [ ] All Section 4.1 checks and blocking gates `QG3` and `QG4` pass with exit code `0`.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (pure Node/TS execution on `data/pokedex.rl`, permissive-only `~85/15` teacher mix with `concurrency <= 3`, active `Mon–Fri 11:50–18:05 UTC` DeepSeek guard, exact `contract_version` and `contracts/prompts.json` parity, zero cross-split or Golden Eval leakage).
- [ ] Handover ready (`train.jsonl`, `val.jsonl`, `test.jsonl`, `imatrix-calib.txt`, `synth-summary.json`) to unblock `step-b04b-training-full`.
