---
id: "step-b04b-training-full"
title: "B04b · Full RunPod BF16 LoRA/QAT Training & Final GGUF Export"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b02-core-dsl-solver"
    - "step-b03b-synth-full"
    - "step-b04a-training-pilot"
  references_domains:
    - "domain-ml-training-gguf"
    - "domain-dsl-and-contracts"
    - "domain-licensing-and-ip"
    - "domain-synthetic-apigen"
  produces_for:
    - "step-b05-eval-cli"
    - "step-b07b-r2-publish"
    - "step-b13-submission-release"
elevator_pitch: >
  Executes PokéBreeder's full-scale fine-tuning and quantization run inside ml/ on an ephemeral
  RunPod RTX 4090 using the verified 11,200-row dataset from B03b and the pipeline validated in
  B04a. Clearing Token Ledger & chat-template gates, running full-BF16 LoRA + TorchAO late-stage
  QAT, restoring untouched Qwen/Qwen3.5-0.8B tokenizer files, and calibrating a 250-line
  train-only imatrix, B04b exports production K-quant GGUFs (Q4_K_M, optional Q4_K_S, conditional
  iOS Q3_K_M + silly_brain base), passes Gate 3 smoke tests, commits
  docs/reports/training-report-final.json, stages to R2, and terminates the Pod.
---

# B04b · Full RunPod BF16 LoRA/QAT Training & Final GGUF Export

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Fine-tuning, TorchAO QAT & GGUF export spec | `Domain Spec` | `domain-ml-training-gguf` (`docs/domains/ml-training-gguf.md` §§1–4) | Read §§1–4; confirm full hyperparameters, escape hatch, and K-quant targets (`Q4_K_M`, `Q4_K_S`, `Q3_K_M`). |
| `I2` | SSOT grammar, prompts & training-report schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/gate2-probes.json`, `contracts/schemas/training-report.schema.json`) | Read-only; verify `npm run contracts:check` exits `0` and lock `contract_version`. |
| `I3` | Apache-2.0 attribution & repo hygiene rules | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 2.1–2.2) | Confirm `legal/MODIFICATIONS.md` update checklist and zero tracked `.gguf`/`.safetensors`/`.dat` binaries. |
| `I4` | Full verified synthetic dataset (`11,200` rows) | `Artifact` | `step-b03b-synth-full` (`artifacts/datasets/full/{train,val,test}.jsonl`, `imatrix-calib.txt`) | Confirm `B03b` `done: true` (`QG3` green) and `contract_version` matches `contracts/prompts.json`. |
| `I5` | Verified `ml/` scripts & pilot dry-run baseline | `Artifact` | `step-b04a-training-pilot` (`ml/*`, pilot `training-report.json`) | Confirm `B04a` `done: true` and all pilot-discovered defects are merged on `main`. |
| `I6` | Ephemeral RunPod GPU & R2 staging credentials | `Env/Tool` | RunPod `1x RTX 4090 (24 GB)` On-Demand + scoped R2 upload credentials (`.env.local`; `docs/asset/HUMAN-SETUP.md` §§3–4a) | Confirm zero persistent Network Volumes, pinned `llama.cpp` commit, and active R2 staging env vars. |

---

**Transitive/optional inputs:** `step-b02-core-dsl-solver` and `domain-synthetic-apigen` are reached through `I2`/`I4`; no direct artifact is copied.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Executing `ml/01_token_ledger.py`, `ml/02_train_lora_qat.py --mode full`, and `ml/03_export_gguf.sh` on `artifacts/datasets/full` inside an ephemeral RunPod `1x RTX 4090` Pod; exporting final `Q4_K_M` (+ optional `Q4_K_S`, conditional iOS `Q3_K_M`) and `silly_brain` base `Q4_K_M` GGUFs; passing Gate 3 (`10/10` probes across every GGUF); uploading to R2 `${R2_STAGING_PREFIX:-staging}/<run_id>/`; promoting validated `docs/reports/training-report-final.json`; updating `legal/MODIFICATIONS.md` with final provenance hashes; and **Terminating** the Pod.
- **Out of Scope (Non-Goals):** Modifying synthetic splits (`B03b`), modifying `contracts/dsl.gbnf` (`B02`), running the 250-case Golden Eval (`B05`), or promoting production weights to root R2 `manifest.json` (`B07b`).
- **Hard Invariants:**
  - **Full BF16 & K-Quant Only (`domain-ml-training-gguf` §1):** Never use QLoRA; export strictly `Q4_K_M` / `Q4_K_S` / `Q3_K_M` (zero `IQ*`). Never leave `stage2_qat_torchao.enabled: true` if TorchAO QAT degrades `val_loss_task_a` (apply documented Stage 1 BF16 escape hatch if needed).
  - **1:1 Stateless `wllama` Parity:** Restore untouched base `Qwen/Qwen3.5-0.8B` tokenizer files before F16 conversion, keep `enable_thinking=False` (`<think>\n\n</think>\n\n`), and enforce `10/10` GBNF compliance across all exported GGUFs including `qwen3.5-0.8b-base.q4_k_m.gguf`.
  - **Train-Only `imatrix` Calibration:** Run `llama-imatrix` strictly on `artifacts/datasets/full/imatrix-calib.txt` (`250` lines from `train.jsonl` only).
  - **Zero Tracked Binaries & Zero Idle Cloud Cost:** Keep `.gguf`/`.safetensors`/`.dat`/`merged_bf16/` gitignored; **Terminate** the RunPod Pod immediately after upload.

### 2.2 Architecture, Data Flow & Integration Notes

`B04b` produces the final candidate weights evaluated in `B05` and promoted in `B07b` (`I1..I6 -> D1..D3`):

1. **Blocking Full-Dataset Gates 1 & 2 (`ml/01_token_ledger.py`):**
   - Validates all ~10,640 `train`+`val` full rows (`0` truncations `> 768`, `0` zero-label masks, ~45%–55% Task A/B assistant-loss balance, `100%` `contract_version` parity, `3/3` Gate 2 probes).
2. **Full Two-Stage Training (`ml/02_train_lora_qat.py --mode full`):**
   - Runs Stage 1 clean BF16 LoRA (`1.5–2.0` epochs) with independent `val_loss_task_a` / `val_loss_task_b` early stopping, followed by Stage 2 TorchAO `int4` QAT (`0.5–1.0` epoch, or automatic Stage 1 fallback if `val_loss_task_a` regresses), then merges adapters cleanly with zero `NaN`/`Inf` tensors.
3. **Final K-Quant Export, Gate 3 Smoke, Provenance Commit & R2 Staging (`D1`–`D3`):**
   - Restores base tokenizer, converts to `F16`, runs `250`-sample `llama-imatrix`, quantizes `Q4_K_M` (mandatory), `Q4_K_S` (optional), `Q3_K_M` (conditional iOS when `EXPORT_Q3_K_M=1`), and `qwen3.5-0.8b-base.q4_k_m.gguf` (`silly_brain`), clears Gate 3 (`10/10` probes per GGUF), uploads to R2 staging, commits schema-valid `docs/reports/training-report-final.json` + final hashes in `legal/MODIFICATIONS.md`, and terminates the Pod.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `artifacts/models/{pokebreeder-qwen3.5-0.8b-<contract_version>.{q4_k_m,q4_k_s?,q3_k_m?},qwen3.5-0.8b-base.q4_k_m}.gguf` | `ml/` (`artifacts/` + R2 staging) | `gitignored` | Final content-addressed K-quant GGUFs (`Q4_K_M` mandatory + `silly_brain` base `Q4_K_M`; `Q4_K_S` optional; `Q3_K_M` conditional iOS) staged at `${R2_STAGING_PREFIX:-staging}/<run_id>/`. | `QG3`, `QG4` |
| `D2` | `docs/reports/training-report-final.json` (promoted from `artifacts/models/training-report.json`) | Root (`docs/reports/`) | `tracked` | Final schema-validated training report (`run_mode: "full"`, `git_sha`, `contract_version`, Stage 1/2 curves, Gate 3 results, SHA-256s + byte sizes). | `QG2`, `QG3` |
| `D3` | `legal/MODIFICATIONS.md` final provenance update | `legal/` | `tracked` | Records final `run_id`, training/QAT recipe used (`stage2_qat_torchao`), `llama.cpp` commit, and exported GGUF SHA-256 digests (`Apache-2.0`). | `QG4` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| Pre-flight | Full Token Ledger & template parity | `python3 ml/01_token_ledger.py --data-dir artifacts/datasets/full --output artifacts/models/token-ledger.json` | Exit `0`; `0` sequences `> 768` tokens; 100% `contract_version` match; `3/3` Gate 2 probes pass. |
| `D1` (train) | Full BF16 + QAT training & finite merge | `python3 ml/02_train_lora_qat.py --data-dir artifacts/datasets/full --output-dir artifacts/models/merged_bf16 --mode full --seed 42` | Exit `0`; `val_loss_task_a` and `val_loss_task_b` improve over init without Task A regression; `0` `NaN`/`Inf` tensors. |
| `D1` (export) | Tokenizer restore, `imatrix`, GBNF smoke & staging | `DATA_DIR=artifacts/datasets/full MERGED_DIR=artifacts/models/merged_bf16 EXPORT_Q4_K_S=1 EXPORT_Q3_K_M=1 bash ml/03_export_gguf.sh` | Exit `0`; `10/10` Gate 3 probes pass on every exported GGUF including `qwen3.5-0.8b-base.q4_k_m.gguf`; all GGUFs uploaded to R2 staging. |
| `D2`, `D3` | Report schema & repo compliance | Validate `docs/reports/training-report-final.json` against `contracts/schemas/training-report.schema.json` && `npm run check:all` | Exit `0`; `run_mode === "full"`, hashes match R2 staging objects, `legal/MODIFICATIONS.md` updated, zero tracked binaries. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Blocking Full-Dataset Token Ledger & Template Parity Gate (Gates 1 & 2):**
  - **Covers:** Full `artifacts/datasets/full` input
  - **Command / Procedure:** `python3 ml/01_token_ledger.py --data-dir artifacts/datasets/full`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `0` truncated rows (`<= 768`), `0` zero-label rows, active assistant loss split ~45%–55% (or logged justification), and exact Gate 2 token-ID parity.
- **`QG2` · Full Two-Stage QAT Training & Finite Merge Gate:**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** Execute `ml/02_train_lora_qat.py --mode full` on RunPod `1x RTX 4090`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `val_loss_task_a` and `val_loss_task_b` converge cleanly without Task A regression; `merged_bf16/` contains zero `NaN`/`Inf` weights.
- **`QG3` · Tokenizer Preservation, Post-Export GBNF Smoke & Report Gate (Gate 3):**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** Execute `ml/03_export_gguf.sh` across full outputs (testing **both** fine-tuned `brain_plus` GGUFs and base `qwen3.5-0.8b-base.q4_k_m.gguf`), upload to R2 staging, and commit validated `docs/reports/training-report-final.json`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `10/10` probes pass on every exported GGUF with `contracts/dsl.gbnf` and zero `<think>` leakage; `training-report-final.json` validates against `training-report.schema.json` and matches uploaded R2 staging hashes.
- **`QG4` · Repository Hygiene & Cloud Cost Termination Gate:**
  - **Covers:** `D1`, `D3`
  - **Command / Procedure:** `npm run check:all` + RunPod console verification post-upload.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero `.gguf`/`.safetensors`/`.dat` files in Git; zero vendored `unsloth*` code; RunPod GPU Pod is **Terminated** with zero dangling Network Volumes.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D3` produced, staged on Cloudflare R2 (`D1`), and tracked in Git (`D2` `docs/reports/training-report-final.json`, `D3` `legal/MODIFICATIONS.md`) respecting `Git Policy` (zero `.gguf`/`.safetensors`/`.dat` in Git).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG4` pass with exit code `0` on the full RunPod run.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (full BF16 + TorchAO QAT / documented Stage 1 fallback + K-quant export only, `train`-only `imatrix`, untouched base tokenizer, and RunPod Pod terminated).
- [ ] Handover ready (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`, base `silly_brain` `Q4_K_M`, and `docs/reports/training-report-final.json`) to unblock `step-b05-eval-cli`, `step-b07b-r2-publish`, and `step-b13-submission-release`.
