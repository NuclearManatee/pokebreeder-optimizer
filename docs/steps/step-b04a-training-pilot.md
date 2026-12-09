---
id: "step-b04a-training-pilot"
title: "B04a · ml/ Pipeline & RunPod 5% Pilot Dry Run"
kind: "step"
viewer_visibility: "primary"
done: true
okf:
  version: "1.0"
  depends_on:
    - "step-b02-core-dsl-solver"
    - "step-b03a-synth-pilot"
  references_domains:
    - "domain-ml-training-gguf"
    - "domain-dsl-and-contracts"
    - "domain-licensing-and-ip"
    - "domain-synthetic-apigen"
  produces_for:
    - "step-b03b-synth-full"
    - "step-b04b-training-full"
elevator_pitch: >
  Delivers PokéBreeder's RunPod Python training and GGUF export scripts inside ml/ and executes the
  mandatory 5% pilot dry run on an ephemeral RunPod GPU against artifacts/datasets/pilot. While
  ml/ scripts and legal base checks are authored and pre-training Gates 1–2 pass locally, B04a
  closes only after running two-stage BF16 LoRA + TorchAO QAT (--mode pilot), restoring the
  base tokenizer, calibrating a train-only imatrix, clearing 10/10 Gate 3 GBNF llama-cli probes
  on pilot + base GGUFs, validating training-report.json, staging to R2, and terminating the Pod
  to unlock B03b full generation.
---

# B04a · ml/ Pipeline & RunPod 5% Pilot Dry Run

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Fine-tuning, TorchAO QAT & GGUF export spec | `Domain Spec` | `domain-ml-training-gguf` (`docs/domains/ml-training-gguf.md` §§1–4) | Read §§1–4; confirm Gates 1–3, pilot override, QAT escape hatch, and K-quant targets. |
| `I2` | SSOT grammar, prompts & training-report schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/gate2-probes.json`, `contracts/schemas/training-report.schema.json`) | Read-only; verify `npm run contracts:check` exits `0` and lock `contract_version`. |
| `I3` | Apache-2.0 weight & no-vendored-copyleft rules | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 2.1) | Confirm zero vendored `unsloth*` files and zero tracked binaries in Git. |
| `I4` | Verified 5% pilot synthetic splits & `imatrix` corpus | `Artifact` | `step-b03a-synth-pilot` (`artifacts/datasets/pilot/{train,val,test}.jsonl`, `imatrix-calib.txt`) | Confirm `npm run synth:pilot -w tools/synth -- --verify-only` passes and `contract_version` matches `contracts/prompts.json`. |
| `I5` | Ephemeral RunPod GPU & R2 staging credentials | `Env/Tool` | RunPod `1x RTX 4090 (24 GB)` On-Demand + scoped R2 upload credentials (`.env.local`; `docs/asset/HUMAN-SETUP.md` §§3–4a) | Verify `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `RUNPOD_API_KEY` are set, zero persistent Network Volumes are attached, and `llama.cpp` commit is pinned. |

---

**Transitive/optional inputs:** `step-b02-core-dsl-solver` (`packages/core` / `contracts/*`) and `domain-synthetic-apigen` (dataset lineage) are reached through `I2`/`I4`; no direct artifact is copied.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Maintaining the disposable Python/shell pipeline inside `ml/` (`requirements-training.txt`, `01_token_ledger.py`, `02_train_lora_qat.py`, `03_export_gguf.sh`, `README.md`), verifying upstream `Qwen/Qwen3.5-0.8B` license/`NOTICE` attribution in `legal/MODIFICATIONS.md`, executing the 5% pilot dry run on an ephemeral RunPod `1x RTX 4090`, validating pilot `Q4_K_M` (+ optional `Q4_K_S`) and `silly_brain` base `Q4_K_M` GGUFs through Gate 3 (`llama-cli` + `contracts/dsl.gbnf`), emitting pilot `artifacts/models/training-report.json` (`run_mode: "pilot"`), uploading pilot artifacts to R2 staging, fixing any pipeline bugs exposed by the dry run, and terminating the Pod.
- **Out of Scope (Non-Goals):** Modifying `contracts/dsl.gbnf` or `packages/core` solver rules (`B02`); running `npm run synth:full` (`B03b`); running full-dataset GPU training or publishing tracked `docs/reports/training-report-final.json` (`B04b`); running the 250-case Golden Eval (`B05`); or promoting weights into production root R2 `manifest.json` (`B07b`).
- **Hard Invariants:**
  - **Sole Python Zone / Zero Domain Logic (`domain-ml-training-gguf` §1):** `ml/` is the only Python directory in the monorepo and consumes `artifacts/datasets/pilot/*` strictly read-only (ignoring `teacher_model`), with zero Pokémon domain or solver logic.
  - **Zero Vendored Copyleft & Zero Tracked Binaries (`domain-licensing-and-ip` §1):** Never vendor or copy `unsloth` / `unsloth-zoo` into `ml/`; install dynamically on RunPod via `ml/requirements-training.txt`. Keep all `.gguf`, `.safetensors`, `imatrix.dat`, and `merged_bf16/` artifacts gitignored.
  - **Full BF16 & K-Quant Only:** Load `Qwen/Qwen3.5-0.8B` in full BF16 (no QLoRA) and export strictly K-quant variants (`Q4_K_M`, optional `Q4_K_S`, zero `IQ*`).
  - **1:1 Stateless `wllama` Parity:** Enforce `enable_thinking=False` (`<think>\n\n</think>\n\n` prefix), `temperature = 0`, and disabled prompt cache in Gate 2 and Gate 3 probes.
  - **Zero Idle Cloud Cost:** Always **Terminate** (never leave *Stopped*) the RunPod instance immediately after pilot staging upload.

### 2.2 Architecture, Data Flow & Integration Notes

`B04a` proves the entire `ml/` pipeline end to end on 5% pilot data before committing API and GPU budget to `B03b` and `B04b` (`I1..I5 -> D1..D7`):

1. **Blocking Pre-Training Audit (`D2` — `ml/01_token_ledger.py`):**
   - Already implemented & locally green on `artifacts/datasets/pilot` (`max=381` Task A / `715` Task B <= `768`, `0` truncated/zero-label rows, Gate 2 `3/3` probes). Re-verified on RunPod before GPU allocation.
2. **Pilot Two-Stage BF16 LoRA + TorchAO QAT (`D3` — `ml/02_train_lora_qat.py --mode pilot`):**
   - Runs full-BF16 LoRA (`r = 32, lora_alpha = 64, target_modules = "all-linear", assistant_only_loss = True, seed = 42`) + TorchAO `int4` QAT on the `504`-row pilot train split while logging `val_loss_task_a` and `val_loss_task_b` independently.
   - Verifies clean Stage 1 BF16 merge (`merged_bf16/`) + finite tensor checks (`0` `NaN`/`Inf`). Validates whether TorchAO Stage 2 helps or triggers the documented Stage 1 BF16 escape hatch (`stage2_qat_torchao.enabled: false`).
3. **Tokenizer Restore, Pilot `imatrix` Export, Gate 3 Smoke & R2 Staging (`D4`, `D6`, `D7` — `ml/03_export_gguf.sh`):**
   - Restores untouched base `Qwen/Qwen3.5-0.8B` tokenizer files into `merged_bf16/`, builds pinned `llama.cpp` (`0a59041a37667478c8dd35f5b37ed264455372ef`), runs `llama-imatrix` on pilot `imatrix-calib.txt`, exports pilot `Q4_K_M` (+ optional `Q4_K_S`) and base `qwen3.5-0.8b-base.q4_k_m.gguf` (`silly_brain`), clears **Gate 3 (`10/10` probes with `contracts/dsl.gbnf`)**, validates `artifacts/models/training-report.json` (`run_mode: "pilot"`), uploads artifacts + `staging/manifest-staging.json` to Cloudflare R2 staging (`staging/<run_id>/`), and terminates the Pod.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `ml/requirements-training.txt` | `ml/` | `tracked` | Exact `==`-pinned RunPod dependencies (`torchao`, `transformers`, `trl`, `peft`, `datasets`, `jsonschema`, `boto3`, etc.) installed dynamically on Pod keeping preinstalled CUDA `torch` intact; zero vendored `unsloth*`. | `QG1`, `QG4` |
| `D2` | `ml/01_token_ledger.py` | `ml/` | `tracked` | Blocking Gate 1 (Token Ledger, `max_length=768`, loss split, `contract_version`) & Gate 2 (chat-template parity). | `QG1` |
| `D3` | `ml/02_train_lora_qat.py` | `ml/` | `tracked` | Two-stage full-BF16 LoRA + TorchAO late-stage QAT training (`--mode pilot`), separate val-loss logging, finite BF16 merge. | `QG2` |
| `D4` | `ml/03_export_gguf.sh` | `ml/` | `tracked` | Pinned `llama.cpp` build, base tokenizer restore, F16 conversion, `train`-only `imatrix`, K-quant + base `silly_brain` export, Gate 3 GBNF smoke, R2 staging upload. | `QG3` |
| `D5` | `ml/README.md` + `legal/MODIFICATIONS.md` base provenance | `ml/` & `legal/` | `tracked` | RunPod launch/termination runbook + verified upstream `Qwen/Qwen3.5-0.8B` Apache-2.0 `LICENSE` check (no upstream `NOTICE`). | `QG4` |
| `D6` | Pilot GGUFs (`artifacts/models/*` & R2 `staging/<run_id>/`) | `ml/` (`artifacts/` + R2 staging) | `gitignored` | Pilot `pokebreeder-qwen3.5-0.8b-<contract_version>.q4_k_m.gguf` (+ optional `.q4_k_s`) & base `qwen3.5-0.8b-base.q4_k_m.gguf`. | `QG3`, `QG4` |
| `D7` | `artifacts/models/training-report.json` (`run_mode: "pilot"`) | `ml/` (`artifacts/` + R2 staging) | `gitignored` | Schema-validated pilot training report (`run_id`, losses, Gate 3 results, SHA-256s, staging upload confirmation). | `QG2`, `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Hygiene & dependency audit | `npm run check:hygiene` | Zero vendored `unsloth*` source directories in `ml/`; `requirements-training.txt` tracked cleanly. |
| `D2` | Pilot Token Ledger & template parity | `python3 ml/01_token_ledger.py --data-dir artifacts/datasets/pilot --output artifacts/models/token-ledger.json` | Exit `0`; `0` truncated/zero-label rows; exact token-ID parity on all `3` probes in `contracts/gate2-probes.json`. |
| `D3` | RunPod pilot BF16 + QAT dry run | `python3 ml/02_train_lora_qat.py --data-dir artifacts/datasets/pilot --output-dir artifacts/models/merged_bf16 --mode pilot --seed 42` | Exit `0`; training & validation complete cleanly on RTX 4090 without wrapper/merge failure; `merged_bf16/` passes `NaN`/`Inf` check. |
| `D4`, `D6` | Tokenizer restore, GBNF smoke & staging upload | `DATA_DIR=artifacts/datasets/pilot MERGED_DIR=artifacts/models/merged_bf16 EXPORT_Q4_K_S=1 EXPORT_Q3_K_M=0 bash ml/03_export_gguf.sh` | Exit `0`; `10/10` Gate 3 probes pass on every pilot GGUF and `qwen3.5-0.8b-base.q4_k_m.gguf`; `staging/<run_id>/` + `manifest-staging.json` uploaded cleanly. |
| `D5`, `D7` | Pilot report schema & cost guard check | Validate `artifacts/models/training-report.json` against `contracts/schemas/training-report.schema.json` + RunPod console check | Exit `0`; `run_mode === "pilot"`, SHA-256 digests match R2 staging objects, RunPod Pod **Terminated**. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Blocking Pre-Training Ledger & Template Parity Gate (Gates 1 & 2):**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** Execute `python3 ml/01_token_ledger.py --data-dir artifacts/datasets/pilot` locally and on RunPod prior to `02_train_lora_qat.py`.
  - **Blocking Threshold (Pass/Fail):** Exit `0`; `0` truncated rows (`<= 768`), `0` zero-label rows, and exact token-ID parity with `contracts/prompts.json`.
- **`QG2` · Pilot RunPod Training & Finite Merge Gate:**
  - **Covers:** `D3`, `D7`
  - **Command / Procedure:** Run `ml/02_train_lora_qat.py --mode pilot` on RunPod `1x RTX 4090`.
  - **Blocking Threshold (Pass/Fail):** Exit `0`; `val_loss_task_a` and `val_loss_task_b` finite without divergence or crash; `merged_bf16/` contains zero `NaN`/`Inf` weights (and QAT stability vs escape hatch verified).
- **`QG3` · Pilot GGUF Export, GBNF Smoke & Qualitative Spot-Check Gate (Gate 3):**
  - **Covers:** `D4`, `D6`, `D7`
  - **Command / Procedure:** Run `ml/03_export_gguf.sh` on pilot `merged_bf16/` (producing pilot `Q4_K_M`, base `qwen3.5-0.8b-base.q4_k_m.gguf`, Gate 3 `10/10` probes, validated `training-report.json`, and R2 staging upload), plus qualitative check showing pilot `Q4_K_M` emits valid DSL/prose vs base model.
  - **Blocking Threshold (Pass/Fail):** Exit `0`; `10/10` Gate 3 probes pass on every exported GGUF with `contracts/dsl.gbnf` and zero `<think>` leakage; `training-report.json` passes `training-report.schema.json`. Clears entry to `B03b` (`npm run synth:full`).
- **`QG4` · Repository Hygiene & Cloud Cost Termination Gate:**
  - **Covers:** `D1`, `D5`, `D6`
  - **Command / Procedure:** `npm run check:all` + RunPod console check post-upload.
  - **Blocking Threshold (Pass/Fail):** Exit `0`; zero `.gguf`/`.safetensors`/`.dat` files in Git; zero vendored `unsloth*` code; RunPod GPU Pod is **Terminated** with zero dangling Network Volumes.

---

## 5. Definition of Done (Max 250 words)

- [x] All deliverables `D1..D7` verified end to end on the 5% pilot dataset respecting `Git Policy` (`ml/*` tracked; GGUFs and `artifacts/models/training-report.json` gitignored and uploaded to R2 staging).
- [x] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG4` pass with exit code `0` on the RunPod 5% pilot dry run (`run_id: train-20261209T100759Z-pilot`, `contract_version: dsl-v1-799c85c7dbf5`, `Q4_K_M` + `Q4_K_S` + `silly_brain` base staged to R2 and Pod terminated).
- [x] Any script, QAT/merge, tokenizer, or R2-staging issues discovered during the pilot dry run are fixed and committed on `main`, with `npm run check:all` passing cleanly under Node >= 22.
- [x] Zero violations of Section 2.1 *Hard Invariants* (sole Python zone with zero domain logic, zero vendored `unsloth*` code, full BF16 + K-quant export, `train`-only `imatrix`, untouched base tokenizer, and RunPod Pod terminated).
- [x] Handover ready (verified `ml/` pipeline, committed `scripts/{finetune,synth-data}/` orchestrators + runbooks, and pilot `training-report.json`) to unblock `step-b03b-synth-full` and `step-b04b-training-full`.
