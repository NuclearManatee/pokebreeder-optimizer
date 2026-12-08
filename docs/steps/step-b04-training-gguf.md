---
id: "step-b04-training-gguf"
title: "B04 · RunPod BF16 LoRA, Late-Stage QAT & GGUF Export"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b02-core-dsl-solver"
    - "step-b03-synthetic-apigen"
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
  Executes PokéBreeder's isolated Python fine-tuning and GGUF quantization pipeline inside ml/ on
  an ephemeral RunPod GPU to specialize Qwen/Qwen3.5-0.8B for offline RelateDB breeding queries.
  Consuming APIGen-verified Task A/B JSONL datasets read-only, it enforces blocking Token Ledger
  and wllama chat-template parity gates before running full-BF16 LoRA and TorchAO late-stage QAT.
  After restoring the untouched base tokenizer, it calibrates a train-only imatrix to export
  K-quant GGUFs (Q4_K_M, optional Q4_K_S, conditional iOS Q3_K_M), passes real GBNF llama-cli
  smoke tests, and stages verified artifacts for B05 evaluation.
---

# B04 · RunPod BF16 LoRA, Late-Stage QAT & GGUF Export

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Fine-tuning, TorchAO QAT & GGUF export spec | `Domain Spec` | `domain-ml-training-gguf` (`docs/domains/ml-training-gguf.md` §§1–4) | Read §§1–4; confirm Gates 1–3, two-stage schedule, and K-quant targets. |
| `I2` | SSOT grammar, prompts & training-report schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/dsl.gbnf`, `contracts/prompts.json`, `contracts/schemas/training-report.schema.json`) | Read-only; verify `npm run contracts:check` exits `0` and lock `contract_version`. |
| `I3` | Apache-2.0 weight & no-vendored-copyleft rules | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 2.1) | Confirm zero vendored `unsloth*` files and zero tracked binaries in Git. |
| `I4` | Verified synthetic splits & `imatrix` corpus | `Artifact` | `step-b03-synthetic-apigen` (`artifacts/datasets/{pilot,full}/{train,val}.jsonl`, `imatrix-calib.txt`) | **Pilot entry (Phase 1):** `B03 QG1 + QG2` green on the pilot split (does not wait for `B03 QG3`). **Full-training entry (Phase 2):** `B03 QG3` green on the full split. Verify `contract_version` matches `contracts/prompts.json`. |
| `I5` | Ephemeral RunPod GPU & R2 staging credentials | `Env/Tool` | RunPod `1x RTX 4090 (24 GB)` On-Demand + scoped R2 upload credentials (`.env.local`; `docs/asset/HUMAN-SETUP.md` §§3–4) | Verify no persistent Network Volume is attached and `llama.cpp` commit is pinned. |

---

**Transitive/optional inputs:** `step-b02-core-dsl-solver` (`packages/core` contracts) and `domain-synthetic-apigen` (dataset lineage) are reached through `step-b03-synthetic-apigen`; no direct artifact is copied.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Authoring the disposable Python/shell pipeline inside `ml/` (`requirements-training.txt`, `01_token_ledger.py`, `02_train_lora_qat.py`, `03_export_gguf.sh`, `README.md`), executing both the 5% pilot dry run (unblocking `B03` full generation) and the full RunPod training job, exporting K-quant GGUFs (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`), emitting `training-report.json`, and uploading artifacts to Cloudflare R2 staging.
- **Out of Scope (Non-Goals):** Modifying synthetic datasets or teacher prompts (`B03`), modifying `contracts/dsl.gbnf` or `contracts/prompts.json` (`B02`), running the 250-case Golden Eval (`B05`), or promoting weights into production R2 `manifest.json` (`B07b`).
- **Hard Invariants:**
  - **Sole Python Zone / Zero Domain Logic (`domain-ml-training-gguf` §1):** `ml/` is the only Python directory in the monorepo and consumes `artifacts/datasets/*` strictly read-only (ignoring `teacher_model`), with zero Pokémon domain or solver logic.
  - **Zero Vendored Copyleft & Zero Tracked Binaries (`domain-licensing-and-ip` §1):** Never vendor or copy source files from `unsloth` or `unsloth-zoo` into `ml/`; install dynamically via `ml/requirements-training.txt`. Keep all `.gguf`, `.safetensors`, `imatrix.dat`, and `merged_bf16/` artifacts gitignored. Derived weights carry `Apache-2.0`.
  - **Full BF16 & K-Quant Only:** Load `Qwen/Qwen3.5-0.8B` in full BF16 (no QLoRA double-quantization) and export strictly K-quant variants (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`; zero `IQ*` quants).
  - **1:1 Stateless `wllama` Parity:** Enforce `enable_thinking=False` (`<think>\n\n</think>\n\n` prefix), `temperature = 0`, and disabled prompt cache in all parity and smoke probes.
  - **Zero Idle Cloud Cost:** Always **Terminate** (never leave *Stopped*) the RunPod instance immediately after staging upload.

### 2.2 Architecture, Data Flow & Integration Notes

`B04` transforms APIGen-verified JSONL splits into quantized, smoke-tested GGUF binaries through three linear scripts (`I1..I5 -> D1..D7`):

1. **Blocking Pre-Training Audit (`D2` — `ml/01_token_ledger.py`):**
   - Runs **Gate 1 (Token Ledger & Loss Mask)** and **Gate 2 (Chat Template Parity)** per `domain-ml-training-gguf` §3.1 before GPU training allocates compute.
   - Asserts `max_length = 768` zero-truncation compliance, non-zero `assistant_only_loss` masks including EOS, ~45%–55% Task A/B loss balance, uniform `contract_version`, and exact token-ID parity between the HF/Unsloth `Qwen3.5` tokenizer (`enable_thinking=False`) and `packages/core` reference prompt fixtures across 3 canonical probes (`breeding_plan`, `abstain`, `prose`).
2. **Two-Stage Full-BF16 LoRA + TorchAO QAT (`D3` — `ml/02_train_lora_qat.py`):**
   - Executes the sequential training schedule (`domain-ml-training-gguf` §3.2) on `Qwen/Qwen3.5-0.8B` (`r = 32, lora_alpha = 64, target_modules = "all-linear", assistant_only_loss = True, max_length = 768, seed = 42`):
     - **Stage 1 (1.5–2.0 epochs, peak LR `1.5e-4`–`2.0e-4`):** Clean LoRA BF16 convergence with separate `val_loss_task_a` and `val_loss_task_b` early stopping (preventing Task A regression).
     - **Stage 2 (0.5–1.0 epoch, peak LR `3.0e-5`–`5.0e-5`):** Late-stage TorchAO `int4` fake-quantization from the best Stage 1 checkpoint.
   - Strips TorchAO wrappers, merges adapters into `merged_bf16/`, and verifies zero `NaN`/`Inf` tensors. **Escape hatch:** if TorchAO QAT triggers wrapper/merge errors or degrades `val_loss_task_a` during the 5% pilot, ship the best Stage 1 full-BF16 LoRA merge + `train`-only `imatrix` `Q4_K_M` checkpoint with `stage2_qat_torchao.enabled: false` (already supported by `training-report.schema.json`).
3. **Tokenizer Preservation, `imatrix` Export & Gate 3 Smoke (`D4`, `D6`, `D7` — `ml/03_export_gguf.sh`):**
   - Restores untouched tokenizer files (`tokenizer.json`, `tokenizer_config.json`, `vocab.json`, `merges.txt`, `special_tokens_map.json`, `chat_template.jinja`) directly from the cached base `Qwen/Qwen3.5-0.8B` snapshot (`domain-ml-training-gguf` §3.3).
   - Converts `merged_bf16/` to `F16` GGUF, runs `llama-imatrix` strictly on `train`-derived `imatrix-calib.txt`, and quantizes `Q4_K_M` (~533 MB, mandatory), `Q4_K_S` (~508 MB, optional), and `Q3_K_M` (~465–476 MB, conditional iOS).
   - Executes **Gate 3 (`llama-cli` + real `contracts/dsl.gbnf`)** across 10 deterministic probes (`temperature = 0`, no prompt cache, KV `q8_0`), records SHA-256 digests and metrics in `training-report.json` (`D7`), uploads content-addressed GGUFs and `training-report.json` to Cloudflare R2 under `${R2_STAGING_PREFIX:-staging}/<run_id>/` (never touching root production `manifest.json`) and writes `staging/manifest-staging.json` for optional `?q3_preview=1` browser testing, then terminates the RunPod Pod.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `ml/requirements-training.txt` | `ml/` | `tracked` | Exact `==`-pinned RunPod training dependencies (`unsloth`, `torchao`, `jsonschema`, etc.) installed dynamically on Pod. | `QG1`, `QG4` |
| `D2` | `ml/01_token_ledger.py` | `ml/` | `tracked` | Blocking Gate 1 (Token Ledger, `max_length=768`, loss split, `contract_version`) & Gate 2 (chat-template parity). | `QG1` |
| `D3` | `ml/02_train_lora_qat.py` | `ml/` | `tracked` | Two-stage full-BF16 LoRA + TorchAO late-stage QAT training, separate val-loss logging, finite BF16 merge. | `QG2` |
| `D4` | `ml/03_export_gguf.sh` | `ml/` | `tracked` | Pinned `llama.cpp` commit, base tokenizer restore, F16 conversion, `train`-only `imatrix`, K-quant export (plus `silly_brain` `Q4_K_M` from same HF base snapshot), Gate 3 GBNF smoke, R2 staging upload. | `QG3` |
| `D5` | `ml/README.md` + `legal/MODIFICATIONS.md` update | `ml/` & `legal/` | `tracked` | Reproducible RunPod launch, cost-guard termination checklist, final LoRA/QAT/quantization provenance (and upstream `NOTICE` if present in `Qwen/Qwen3.5-0.8B`). | `QG4` |
| `D6` | `artifacts/models/{pokebreeder-qwen3.5-0.8b-<contract_version>.{q4_k_m,q4_k_s?,q3_k_m?},qwen3.5-0.8b-base.q4_k_m}.gguf` | `ml/` (`artifacts/` + R2 staging) | `gitignored` | Content-addressed K-quant GGUFs (`Q4_K_M` mandatory + `silly_brain` base `Q4_K_M`; `Q4_K_S` optional; `Q3_K_M` conditional iOS). | `QG3`, `QG4` |
| `D7` | `artifacts/models/training-report.json` (iterative, gitignored) + `docs/reports/training-report-final.json` (tracked after `QG3`) | `ml/` (`artifacts/` + R2 staging) & root (`docs/reports/`) | `gitignored` / `tracked` | Schema-validated training provenance (`run_id`, `git_sha`, `contract_version`, losses, Gate 3, SHA-256s). | `QG2`, `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Hygiene & dependency audit | `npm run check:hygiene` | Zero vendored `unsloth*` source directories in `ml/`; `requirements-training.txt` tracked cleanly. |
| `D2` | Token Ledger & template parity | `python3 ml/01_token_ledger.py --data-dir artifacts/datasets/full` | Exit `0`; zero sequences `> 768` tokens; 100% `contract_version` match; exact token-ID parity on all 3 probes. |
| `D3` | Finite tensor & checkpoint check | `python3 ml/02_train_lora_qat.py --data-dir artifacts/datasets/full --output-dir artifacts/models/merged_bf16 --mode full --seed 42` | Stage 1 & Stage 2 converge without `val_loss_task_a` regression; `merged_bf16/` passes `NaN`/`Inf` check. |
| `D4`, `D6` | Tokenizer & GBNF smoke test | `bash ml/03_export_gguf.sh` (Gate 3 `llama-cli` loop) | 10/10 probes pass with `contracts/dsl.gbnf`, `temperature = 0`, zero `<think>` leakage, zero hangs. |
| `D5` | Runbook & license notice check | Manual + `npm run check:hygiene` | Documents RunPod termination rule and Apache-2.0 derivative attribution (`Qwen/Qwen3.5-0.8B`). |
| `D7` | JSON Schema validation | `ajv validate -s contracts/schemas/training-report.schema.json -d artifacts/models/training-report.json` | Exit `0`; SHA-256 digests and byte sizes match exported GGUF files in R2 staging. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Blocking Pre-Training Ledger & Template Parity Gate (Gates 1 & 2):**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** `python3 ml/01_token_ledger.py` on both pilot (`B03` `QG2`) and full splits prior to launching `02_train_lora_qat.py`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `0` truncated rows (`max_prompt_tokens + max_gen_tokens <= 768`), `0` zero-label rows, active assistant loss split ~45%–55%, and byte/token-ID parity with `contracts/prompts.json`.
- **`QG2` · Two-Stage QAT Training & Finite Merge Gate:**
  - **Covers:** `D3`, `D7`
  - **Command / Procedure:** Execute `ml/02_train_lora_qat.py` on RunPod `1x RTX 4090` (first on 5% pilot dry run, then on full ~10,640-row `train.jsonl`).
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `val_loss_task_a` and `val_loss_task_b` improve over initialization without Task A regression; `merged_bf16/` contains zero `NaN`/`Inf` weights.
- **`QG3` · Tokenizer Preservation & Post-Export GBNF Smoke Gate (Gate 3):**
  - **Covers:** `D4`, `D6`, `D7`
  - **Command / Procedure:** Execute `ml/03_export_gguf.sh` (untouched base tokenizer restore -> F16 -> `train`-only `imatrix` -> K-quants -> 10-probe `llama-cli` GBNF check on **both** `brain_plus` GGUFs and the exported base `qwen3.5-0.8b-base.q4_k_m.gguf` / `silly_brain`) and validate `training-report.json`. This is the live base-GGUF GBNF runtime smoke; `B02 QG4` covers only offline grammar/parser validation. On pass, copy the validated report to tracked `docs/reports/training-report-final.json` (iterative runs stay in gitignored `artifacts/models/training-report.json`).
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `10/10` probes pass on every exported GGUF (including the base snapshot) with real `contracts/dsl.gbnf` and zero `<think>` leakage; `training-report.json` validates against `training-report.schema.json` and matches uploaded R2 staging hashes.
- **`QG4` · Repository Hygiene & Cloud Cost Termination Gate:**
  - **Covers:** `D1`, `D5`, `D6`
  - **Command / Procedure:** `npm run check:all` + RunPod console check post-upload.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero `.gguf`/`.safetensors`/`.dat` files in Git; zero vendored `unsloth*` code; RunPod GPU Pod status is **Terminated** with zero lingering Network Volumes.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D7` created at their exact paths and workspace owners respecting `Git Policy` (`ml/*.py`, `ml/*.sh`, `ml/requirements-training.txt`, `ml/README.md` tracked; all GGUFs and `training-report.json` gitignored and uploaded to R2 staging).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG4` pass with exit code `0`, including both the 5% pilot dry run and full RunPod training run.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (sole Python zone with zero domain logic, zero vendored `unsloth*` code, full BF16 + TorchAO QAT + K-quant export only, `train`-only `imatrix`, untouched base tokenizer, and RunPod Pod terminated).
- [ ] Handover ready (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`, and `training-report.json`) to unblock `step-b05-eval-cli`, `step-b07b-r2-publish`, and `step-b13-submission-release`.