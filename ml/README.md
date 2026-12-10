# PokéBreeder ML Training & GGUF Export (`ml/`)

Isolated Python pipeline for `B04a` / `B04b` (`docs/steps/step-b04a-training-pilot.md`, `docs/steps/step-b04b-training-full.md`, `docs/domains/ml-training-gguf.md`). Consumes `artifacts/datasets/{pilot,full}/` and `contracts/` read-only, with zero Pokémon domain or solver logic.

> For the recommended one-command Node/RunPod orchestrator and troubleshooting notes, see [`scripts/finetune/INSTRUCTION.md`](../scripts/finetune/INSTRUCTION.md).

## 1. Environment & `.env.local` Configuration

- **Recommended GPU:** RunPod On-Demand `1x RTX 4090 (24 GB VRAM)`, image `runpod/pytorch:2.8.0-py3.11-cuda12.8.1-cudnn-devel-ubuntu22.04`, 30 GB Container Disk + 30 GB local Volume Disk (**zero persistent Network Volumes**).
- **Local Python tools (`01_token_ledger.py`):** Runs on CPU with `huggingface-hub`, `tokenizers`, `jinja2`, and `jsonschema`.
- **`.env.local` R2 & Cloud Keys:**
  - Public custom R2 domain (used by the Vite web app in `B07a`/`B07b`):
    ```env
    VITE_R2_PUBLIC_URL=https://pokebreeder.r2.cremaschi.dev
    ```
  - S3 upload credentials for the workstation publish path (`scripts/finetune/cli.mjs publish` & `scripts/r2-publish.mjs`):
    ```env
    R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
    R2_BUCKET=<bucket-name>
    R2_ACCESS_KEY_ID=<scoped-object-rw-key>
    R2_SECRET_ACCESS_KEY=<scoped-object-rw-secret>
    R2_STAGING_PREFIX=staging
    ```
  - `ml/03_export_gguf.sh` **refuses** to upload from the pod unless `--allow-pod-upload` is passed (debug only). The supported flow is `fetch` (local SHA-256 verify) then `publish` from the workstation; the finetune CLI never forwards `R2_*` to the pod.

## 2. Orchestrated RunPod Launch (Recommended)

Operator entry point for B04b (Secure Cloud / On-Demand only; local SHA-256 before any R2 publish). Do not pass `--cloud COMMUNITY`.

```bash
node scripts/finetune/cli.mjs --help
node scripts/finetune/cli.mjs dry-run --dataset full
node scripts/finetune/cli.mjs preflight --dataset full
```

Copy-paste sequence, env vars, and error codes: [`scripts/finetune/INSTRUCTION.md`](../scripts/finetune/INSTRUCTION.md).

`scripts/finetune/runpod-train.mjs` is an internal library (`cli.mjs` is the only supported entry point; `--step all` is retired). Use `cli.mjs` so a second pod is not launched and weights are verified locally before publish.

## 3. Manual Pod Execution Sequence

```bash
# 1. Install cmake (via PyPI if missing) + pinned dependencies keeping Pod's preinstalled CUDA torch
which cmake >/dev/null 2>&1 || pip install --no-cache-dir cmake
python3 -c 'import torch; open("/tmp/keep_torch.txt","w").write(f"torch=={torch.__version__}\n")'
pip install --no-cache-dir -c /tmp/keep_torch.txt -r ml/requirements-training.txt || \
  pip install --no-cache-dir --no-deps -r ml/requirements-training.txt

# 2. Blocking Pre-Training Gates (Gate 1 Token Ledger + Gate 2 Chat Template Parity)
python3 ml/01_token_ledger.py \
  --dataset pilot \
  --output artifacts/models/token-ledger.json

# 3. Stage 1 Full-BF16 LoRA + Stage 2 TorchAO int4 Late-Stage QAT + Finite Tensor Merge
#    (Automatic escape hatch falls back to best Stage 1 BF16 checkpoint if QAT fails/regresses)
python3 ml/02_train_lora_qat.py \
  --dataset pilot \
  --output-dir artifacts/models/merged_bf16 \
  --seed 42

# 4. Untouched Tokenizer Restore, F16, train-only imatrix, K-Quants, Gate 3 Smoke & R2 Staging
bash ml/03_export_gguf.sh --dataset pilot --export-q4-k-s 1 --export-q3-k-m 0
```

For the full run (`B04b` after `B03b` clears `QG3`), replace `pilot` with `full` and pass `--export-q3-k-m 1` if exporting the experimental iOS `Q3_K_M` artifact.

## 4. Provenance & Apache-2.0 Notices

- **Upstream Base Model:** `Qwen/Qwen3.5-0.8B` (`Apache-2.0`; upstream repo carries `LICENSE` with no separate `NOTICE` file).
- **Pinned `llama.cpp` Commit:** `0a59041a37667478c8dd35f5b37ed264455372ef` (verified HEAD with Qwen 3.5 hybrid architecture support; Gate 3 uses `llama-completion --no-display-prompt --no-conversation`).

## 5. Mandatory Cost-Guard Checklist

1. Confirm `artifacts/models/training-report.json` validated cleanly and R2 staging uploads completed.
2. **Terminate** (never *Stop*) the RunPod Pod immediately and verify zero dangling Network Volumes.
3. Never commit `*.gguf`, `*.safetensors`, `imatrix.dat`, `merged_bf16/`, or `.env.local` (`npm run check:all`).
