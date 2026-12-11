---
id: "domain-ml-training-gguf"
title: "Domain · Fine-Tuning, Late-Stage QAT & GGUF Export (ml/)"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-licensing-and-ip"
      relation: "constrained_by"
    - target: "domain-dsl-and-contracts"
      relation: "pinned_to"
    - target: "domain-synthetic-apigen"
      relation: "consumes_datasets_from"
    - target: "domain-eval-and-cli"
      relation: "gated_by"
    - target: "domain-infra-wasm-r2"
      relation: "publishes_weights_to"
  produces_for:
    - "step-b04a-training-pilot"
    - "step-b04b-training-full"
    - "step-b05-eval-cli"
    - "step-b07b-r2-publish"
    - "step-b13-submission-release"
elevator_pitch: >
  Specifies PokéBreeder's isolated Python training and GGUF export pipeline inside ml/ for
  adapting Qwen/Qwen3.5-0.8B to strict Gen 9 RelateDB workflows. Consuming verified synthetic JSONL
  datasets read-only on an ephemeral RunPod GPU, it enforces pre-training Token Ledger and wllama
  chat-template parity gates before running two-stage full-BF16 LoRA and TorchAO late-stage QAT.
  After restoring the untouched base tokenizer, it runs train-only imatrix calibration to export
  K-quant GGUFs (Q4_K_M, optional Q4_K_S, conditional Q3_K_M), executes real GBNF llama-cli smoke
  tests, and publishes audited weights to Cloudflare R2 without committing binaries or copyleft
  code to Git.
---

# Domain · Fine-Tuning, Late-Stage QAT & GGUF Export (`ml/`)

## 1. Scope & Normative Invariants

This document is the frozen specification (`B4`) governing model fine-tuning, TorchAO late-stage Quantization-Aware Training (QAT), domain `imatrix` calibration, K-quant GGUF export, and pre-upload smoke testing inside `ml/` on ephemeral RunPod GPU instances.

### Non-Negotiable Invariants
1. **Sole Python Zone / Zero Domain Logic:** `ml/` is the only Python directory in the monorepo. All dataset sampling, RelateDB execution checks, APIGen filtering, and `BrainTop1Payload` serialization remain in Node/TypeScript (`tools/synth` + `packages/core`). `ml/` consumes static JSONL and calibration files strictly read-only and ignores extra traceability fields such as `teacher_model`.
2. **Minimal Disposable Script Footprint:** Confine all training and export code to three linear scripts (`ml/01_token_ledger.py`, `ml/02_train_lora_qat.py`, `ml/03_export_gguf.sh`), `ml/requirements-training.txt`, and `ml/README.md`.
3. **Zero Vendored Copyleft & Zero Tracked Binaries (`domain-licensing-and-ip`):** Never vendor or copy source files from `unsloth` or `unsloth-zoo` (LGPL/AGPL) into Git; install them dynamically on the ephemeral Pod via `ml/requirements-training.txt`. Never commit `.gguf`, `.safetensors`, `.pt`, `imatrix.dat`, or `merged_bf16/` to Git. Derived weights remain **Apache-2.0**.
4. **Full BF16 Training (No QLoRA) & K-Quant Only (No `IQ*`):** Load `Qwen/Qwen3.5-0.8B` (hybrid Gated DeltaNet + Gated Attention, `enable_thinking=False`) in full BF16 to avoid `NF4 -> merge -> GGUF Q4` double-quantization loss. Export strictly `Q4_K_M` / `Q4_K_S` / `Q3_K_M` K-quants; never ship `IQ*` quantizations to CPU WASM.
5. **1:1 Stateless Parity With `wllama v4.0` & `llama-server`:** Every training row and smoke probe must preserve exact `<think>\n\n</think>\n\n` assistant-prefix formatting, `contract_version` alignment with `contracts/dsl.gbnf` and `contracts/prompts.json`, and stateless execution (`disablePromptCache: true` / `cache_prompt: false`).
6. **Zero Idle Cloud Cost:** Never attach a persistent RunPod Network Volume; always **Terminate** (never leave *Stopped*) the Pod immediately after uploading GGUFs and `training-report.json`.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 Read-Only Input Contract (`TS -> Python`, `artifacts/datasets/{pilot,full}/`)

| File | Full Run Volume | Pilot 5% Volume | Role & Boundary Rule |
| :--- | :---: | :---: | :--- |
| `train.jsonl` | ~10,080 rows (~7,200 Task A + ~2,880 Task B) | 504 rows (353 Task A + 151 Task B) | Shuffled multi-task training (~40%–55% assistant token loss split), `90% / 5% / 5%` train/val/test split. |
| `val.jsonl` | ~560 rows (~400 Task A + ~160 Task B) | 28 rows (24 Task A + 4 Task B) | Grouped unseen-pair validation & early stopping (separate `val_loss_task_a` / `val_loss_task_b`). |
| `imatrix-calib.txt` | ~250 representative Task A + Task B samples | ~80 samples | Calibration corpus for `llama-imatrix` (**sampled strictly from `train` only**). |
| `contracts/dsl.gbnf` & `contracts/prompts.json` | Tracked SSOT | Tracked SSOT | Source of truth for `contract_version`, system prompts, and Gate 2/Gate 3 verification. |

### 2.2 Output Artifacts (`Python -> TS`, `artifacts/models/` & R2 Staging)

| Artifact | Approx. Size | Target Role | Release Status |
| :--- | :---: | :--- | :--- |
| `pokebreeder-qwen3.5-0.8b-<contract_version>.q4_k_m.gguf` | ~533 MB | Primary Desktop (*Smart Brain*) & reference model | **Mandatory** |
| `pokebreeder-qwen3.5-0.8b-<contract_version>.q4_k_s.gguf` | ~508 MB | Optional compact 4-bit candidate (~25 MB savings, avoids 3-bit drop) | **Optional (<30s extra)** |
| `pokebreeder-qwen3.5-0.8b-<contract_version>.q3_k_m.gguf` | ~465–476 MB | Experimental iOS candidate (~11–12% smaller; vocab embeddings cap 3-bit savings) | **Conditional (gated by B5 + physical iPhone QA)** |
| `artifacts/models/training-report.json` | JSON | Validated against `contracts/schemas/training-report.schema.json`; records `run_id` (`^train-[0-9]{8}T[0-9]{6}Z-[a-z0-9-]+$`), `git_sha`, `contract_version`, hyperparameters, Token Ledger stats, Stage 1/2 val loss curves, Gate 3 smoke status, and GGUF SHA-256 + exact byte sizes (full Draft 2020-12 property breakdown below). | **Mandatory** |

#### Draft 2020-12 Property Specification (`contracts/schemas/training-report.schema.json`, `additionalProperties: false`)
* **Top-level `required` (16):** `schema_version` (`semver`), `run_id` (`^train-[0-9]{8}T[0-9]{6}Z-[a-z0-9-]+$`), `created_at` (`date-time`), `git_sha` (`40-hex`), `contract_version` (`^dsl-v[0-9]+-[a-f0-9]{12}$`), `dsl_gbnf_sha256` (`64-hex`), `run_mode` (`"pilot" | "full"`), `base_model` (`string`, `minLength: 3`), `dataset`, `environment`, `hyperparameters`, `token_ledger`, `val_curves`, `merge_and_export`, `smoke_test`, `artifacts` (`minItems: 1, maxItems: 3`).
* **`dataset`:** `train_rows`, `val_rows` (`int >= 1`), `imatrix_calib_samples` (`int >= 0`), `train_sha256`, `val_sha256`, `imatrix_calib_sha256` (`Sha256 | null`).
* **`environment`:** `gpu_name`, `vram_gb`, `peak_vram_gb`, `cuda_version`, `python_version`, `unsloth_version`, `torchao_version`, `llama_cpp_commit` (`^[a-f0-9]{7,40}$`), `wall_time_sec` (`int >= 1`).
* **`hyperparameters`:** `common` (`precision: "bf16"`, `lora_r: 16|32|64`, `lora_alpha: 16..128`, `target_modules: "all-linear"`, `lora_dropout: 0..0.2`, `weight_decay: 0..0.1`, `max_grad_norm > 0`, `max_length: 512..2048`, `effective_batch_size: 4..128`, `assistant_only_loss: true`, `seed`), `stage1_lora_bf16` (`StageConfig`: `epochs`, `learning_rate`, `lr_scheduler: cosine|linear|constant`, `warmup_ratio: 0..0.3`, `eval_interval_epochs > 0`), `stage2_qat_torchao` (`enabled`, `quant_scheme: string | null`, `epochs >= 0`, `learning_rate >= 0`, `lr_scheduler`, `warmup_ratio`, `eval_interval_epochs`).
* **`token_ledger`:** `passed`, `max_length >= 512`, `truncation_count >= 0`, `zero_label_rows >= 0`, `eos_in_loss_mask_all`, `contract_version_mismatch_count >= 0`, `task_a_tokens` & `task_b_tokens` (`TaskTokenStats`: `row_count`, `min`, `p50`, `p95`, `max`, `assistant_loss_tokens`, `assistant_loss_share_pct`), `loss_split_warning`, `chat_template_parity` (`passed`, `probes_tested >= 3`, `mismatches: [{probe_id, reason}]`).
* **`val_curves`:** `stage1` (`ValPoint[]`, `minItems: 1`: `step`, `epoch`, `train_loss`, `val_loss_total`, `val_loss_task_a`, `val_loss_task_b`), `stage2` (`ValPoint[]`), `selected_checkpoint` (`stage: stage1|stage2`, `step`, `epoch`, `val_loss_task_a`, `val_loss_task_b`).
* **`merge_and_export`:** `nan_or_inf_tensors >= 0`, `tokenizer_restored_from_base`, `imatrix_used`, `imatrix_sha256` (`Sha256 | null`).
* **`smoke_test`:** `passed`, `queries_per_artifact >= 10`, `results_by_quant[]` (`quant: Q4_K_M|Q4_K_S|Q3_K_M`, `passed`, `total_queries >= 10`, `gbnf_rejections`, `hangs_or_loops`, `think_tag_leaks`, `utf8_errors`).
* **`artifacts[]`:** `quant`, `filename` (`^[a-z0-9._-]+\.gguf$`), `size_bytes >= 100000000`, `sha256`.

### 2.3 Ephemeral RunPod Environment & Resource Budget

| Setting | Specification | Operational Notes |
| :--- | :--- | :--- |
| **Recommended GPU** | `1x RTX 4090 (24 GB VRAM)` On-Demand | Typically ~$0.89/hr Secure Cloud or ~$0.34–$0.60/hr Community Cloud (verify live pricing). Native BF16 + fast TorchAO QAT. |
| **Fallback GPUs** | `1x RTX A5000 (24 GB)` (~$0.27/hr) or `1x L4 (24 GB)` (~$0.59–$0.69/hr) | Avoid Spot/Interruptible pods to prevent mid-export termination. |
| **Expected VRAM Peak** | ~6–10 GB | 0.8B BF16 weights (~1.6–2 GB) + LoRA/QAT activations fit comfortably within 24 GB. |
| **Base Image & Pins** | RunPod PyTorch 2.4+ (CUDA 12.4+, Python 3.11) or official Unsloth template | Pre-baked Unsloth template trims boot/install time from ~5–8 min to ~2 min. Mandate exact `==` version pins in `ml/requirements-training.txt` and a pinned `llama.cpp` Git commit SHA inside `ml/03_export_gguf.sh`. |
| **Storage** | 30 GB Container Disk + 20–30 GB local Volume Disk | No persistent Network Volume; **Terminate** immediately post-upload to avoid ~$0.20/GB/month idle storage fees. |
| **Estimated Wall Time** | **~25–40 min** (full 10k run); **~8–12 min** (5% pilot run) | ~5–8 min setup, ~2–3 min download + Token Ledger, ~12–22 min training, ~5–7 min merge/`imatrix`/GGUF + smoke test, ~1–2 min R2 upload. |

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Blocking Pre-Training Gates (`ml/01_token_ledger.py`)

`ml/02_train_lora_qat.py` must **not** launch unless `ml/01_token_ledger.py` exits `0` on both gates:

1. **Gate 1 — Token Ledger & Loss Mask Verification:**
   * Apply the frozen `Qwen3.5` chat template (`enable_thinking=False`) to every row in `train.jsonl` and `val.jsonl`.
   * **Hard Fail Conditions:**
     1. Any sequence exceeds `max_length = 768` tokens (zero silent truncations); assert `max_prompt_tokens + max_gen_tokens <= 768` across 100% of `train`/`val` rows (logging `p95` against the `<= 512` practical target).
     2. Any row has `0` active label tokens under `assistant_only_loss = True`.
     3. The assistant EOS token is excluded from the loss mask.
     4. Any row's `contract_version` differs from another row or from `contracts/prompts.json`.
   * **Mandatory Telemetry:** Log and save exact `min / p50 / p95 / max` token lengths separately for Task A and Task B, plus the exact percentage of active assistant loss tokens per task (expected ~45%–55% split; emit warning if either exceeds 65%).
2. **Gate 2 — Chat Template Parity Check (`enable_thinking=False`):**
   * Verify that `enable_thinking=False` injects the exact empty thinking prefix (`<think>\n\n</think>\n\n`) at the start of the assistant turn.
   * Serialize 3 canonical probes (**Task A `breeding_plan`**, **Task A `abstain`**, **Task B `prose`**) through the HF/Unsloth tokenizer and assert **exact string and token-ID parity** against the reference prompt fixture produced by `packages/core` for `wllama` / `llama-server` right up to the first generated token (where GBNF sampling begins on Task A).
   * Any whitespace, newline, or special-token mismatch aborts the run immediately.

### 3.2 Two-Stage Training Schedule (`ml/02_train_lora_qat.py`)

#### Core Hyperparameters
* **Precision & Adapter:** Full BF16 base model; LoRA `r = 32`, `lora_alpha = 64` (tested fallback: `r = 64, lora_alpha = 64`; avoid `r = 128` on 0.8B to limit teacher-syntax overfitting).
* **Target Modules:** `all-linear` (covers both Gated Attention and Gated DeltaNet linear projections).
* **Regularization & Batching:** `lora_dropout = 0.05`, `weight_decay = 0.01`, `max_grad_norm = 1.0`, `assistant_only_loss = True`, `max_length = 768`, effective batch size `16` or `32`, fixed `seed = 42`.
* **Pilot 5% Override:** Same recipe with 2–3 epochs on 504 `train` rows and `r = 32`; keep `imatrix` enabled for realistic parity unless strictly debugging plumbing.

#### Sequential LoRA BF16 -> Late-Stage QAT Phases
Introducing fake-quantization at step 0 with full learning rate injects excessive gradient noise into a 0.8B backbone. Run two sequential stages inside a single job:

| Phase | Duration | Learning Rate & Schedule | Objective & Checkpoint Selection |
| :--- | :---: | :--- | :--- |
| **Stage 1 — Clean LoRA BF16** | **1.5–2.0 epochs** | Peak `1.5e-4` to `2.0e-4`, cosine decay, 5% linear warmup | Converge DSL slot accuracy, negation fidelity, and concise prose cleanly. Evaluate every ~0.25 epoch on `val.jsonl`, logging `val_loss_task_a` and `val_loss_task_b` separately; early-stop on best checkpoint without allowing `val_loss_task_a` regression. |
| **Stage 2 — Late-Stage QAT (TorchAO)** | **0.5–1.0 epoch** | Peak `3.0e-5` to `5.0e-5`, cosine decay, 5% warmup | Resume from best Stage 1 checkpoint with TorchAO `int4` fake-quantization active so weights adapt to 4-bit quantization noise. Evaluate every ~0.25 epoch on `val.jsonl`; retain best QAT checkpoint via early stopping. |

#### Merge & Tensor Sanity Check
Strip TorchAO fake-quantization wrappers cleanly, merge LoRA adapters into base BF16 weights (`merged_bf16/`), and assert zero `NaN` or `Inf` values across all saved tensors before calling `ml/03_export_gguf.sh`. **Escape hatch:** if TorchAO QAT triggers wrapper/merge errors or degrades `val_loss_task_a` during the 5% pilot dry run, ship the best Stage 1 full-BF16 LoRA merge + `train`-only `imatrix` `Q4_K_M` checkpoint with `stage2_qat_torchao.enabled: false` (already supported by `training-report.schema.json`).

### 3.3 Deterministic GGUF Export & Gate 3 Smoke Test (`ml/03_export_gguf.sh`)

Execute these six steps strictly in sequence:
1. **Untouched Tokenizer Restoration (Mandatory):** Copy original tokenizer/config files (`tokenizer.json`, `tokenizer_config.json`, `vocab.json`, `merges.txt`, `special_tokens_map.json`, and `chat_template.jinja` if present) directly from the cached base `Qwen/Qwen3.5-0.8B` snapshot into `merged_bf16/`, overwriting any files rewritten by Unsloth/TRL.
2. **F16 GGUF Conversion:** Convert `merged_bf16/` with pinned `llama.cpp/convert_hf_to_gguf.py --outtype f16` -> `pokebreeder-qwen3.5-0.8b.f16.gguf`.
3. **Domain `imatrix` Calibration (~2 min on RTX 4090):** Execute `llama-imatrix -m pokebreeder-qwen3.5-0.8b.f16.gguf -f imatrix-calib.txt -o imatrix.dat` using strictly `train`-derived samples to curb quantization drift on rare Pokémon/Move tokens and negation keywords.
4. **K-Quantization + `silly_brain` Base Export (<1 min total):** Quantize from the same F16 + `imatrix.dat` into `Q4_K_M` (mandatory), `Q4_K_S` (optional), and `Q3_K_M` (conditional experimental iOS). Additionally, convert and quantize the unmodified cached base `Qwen/Qwen3.5-0.8B` snapshot into **`qwen3.5-0.8b-base.q4_k_m.gguf`** (`silly_brain`) using the exact same pinned `llama.cpp` commit and untouched tokenizer files (never third-party community GGUFs) for 1:1 `B05` parity.
5. **Gate 3 — Post-Export Smoke Test (`llama-cli` + Real `contracts/dsl.gbnf`):**
   * Run **10 deterministic queries** (`temperature = 0`, prompt cache disabled, KV cache `q8_0`) on **each** exported GGUF using `contracts/dsl.gbnf`:
     * 8 Task A probes spanning all 4 closed intents (`breeding_plan` direct, multi-constraint negation, Mirror Herb override, `[]` impossible case, `evolution_path`, `egg_bridge`, near-boundary `abstain`, hard out-of-scope `abstain`).
     * 2 Task B prose probes (1 `status: "ok"` with `total_solutions > 1`, 1 `status: "empty"`).
   * **Hard Fail Conditions:** Any GBNF syntax rejection, infinite loop/hang, `<think>` tag leakage into output, or corrupted UTF-8/tokenizer artifact aborts upload immediately.
6. **Checksum, Report & Staging Upload:** Compute SHA-256 digests and exact byte sizes, write `training-report.json`, upload content-addressed GGUFs and `training-report.json` to Cloudflare R2 under `${R2_STAGING_PREFIX:-staging}/<run_id>/` (never touching root production `manifest.json` before `B05` Go/No-Go), write `staging/manifest-staging.json` for optional `?q3_preview=1` browser testing, and **Terminate** the RunPod Pod.

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Tokenizer & Chat-Template Corruption by Unsloth/TRL:** Fine-tuning frameworks occasionally rewrite `tokenizer_config.json` or alter special-token flags during save, silently breaking `wllama` GBNF alignment even when PyTorch validation loss looks healthy. Guardrail: mandatory untouched base-snapshot restoration (Step 1 of `03_export_gguf.sh`) followed by Gate 3 `llama-cli` smoke test with real `contracts/dsl.gbnf`.
* **Hidden `<think>` Leakage or Leading-Whitespace GBNF Traps:** On `Qwen3.5-0.8B`, omitting or misformatting the empty `<think>\n\n</think>\n\n` prefix causes the model to emit reasoning tags or extra newlines that collide with Task A GBNF rules. Guardrail: Gate 2 exact token-ID parity check against `packages/core` fixtures prior to training, plus explicit `<think>` leakage assertions in Gate 3.
* **Task A Regression Masked by Aggregate Val Loss:** Because Task B prose sequences are longer than flat DSL strings, declining prose loss can hide rising Task A slot/negation error in a combined validation metric. Guardrail: log `val_loss_task_a` and `val_loss_task_b` independently every ~0.25 epoch and disallow early-stopping selection of checkpoints that regress `val_loss_task_a`.
* **Double-Quantization Degradation on Sub-Billion Models:** QLoRA (NF4 base -> merge -> GGUF Q4) introduces compounding quantization noise on a 0.8B hybrid DeltaNet model. Guardrail: train exclusively in full BF16 (~6–10 GB peak VRAM) followed by TorchAO late-stage `int4` QAT and domain `imatrix` calibration.
* **Calibration Data Leakage Into `imatrix.dat`:** Feeding `val`, `test`, or Golden Eval prompts into `llama-imatrix` would invalidate B5 benchmark integrity. Guardrail: generate `imatrix-calib.txt` strictly from `train.jsonl` inside `tools/synth` and verify zero overlap with `val`/`test`/`golden-eval.jsonl`.
* **Premature Production Promotion:** Uploading GGUFs directly over the live production `manifest.json` bypasses the 13-metric Golden Eval and `wllama` parity gates. Guardrail: `B04a`/`B04b` upload content-addressed GGUFs to R2 staging/eval and emit `training-report.json`; production `manifest.json` updates occur strictly via `scripts/r2-publish.mjs` after a `B05` `GO` / `CONDITIONAL_GO` / `WAIVED_GO` verdict (`WAIVED_GO` only with `human_waiver: true` and all hard safety gates passing).

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b04a-training-pilot` (B04a):** Implements `ml/requirements-training.txt`, `ml/01_token_ledger.py`, `ml/02_train_lora_qat.py`, `ml/03_export_gguf.sh`, and `ml/README.md`, executes the 5% pilot dry run on RunPod, verifies Gate 3 & pilot staging, and unblocks `B03b`.
* **`step-b04b-training-full` (B04b):** Runs full BF16 LoRA/QAT training and GGUF export on `B03b`'s 11,200-row dataset, validates and commits `docs/reports/training-report-final.json`, and stages final GGUFs to R2.
* **`step-b05-eval-cli` (B05):** Consumes exported GGUFs (`Q4_K_M`, optional `Q4_K_S`, conditional `Q3_K_M`) and `training-report.json` to run the 250-case Golden Eval Set and `wllama` Browser Parity Gate.
* **`step-b07b-r2-publish` (B07b):** Publishes B5-approved content-addressed GGUFs and Apache-2.0 legal notices to Cloudflare R2 and pins `training_run_id` + SHA-256 digests in `manifest.json`.
* **`step-b13-submission-release` (B13):** Verifies zero tracked binaries, zero vendored `unsloth*` code, terminated RunPod instances, and intact R2 Apache-2.0 attribution during `B13-PRE`.