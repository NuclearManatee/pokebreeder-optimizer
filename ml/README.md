# PokéBreeder ML Training & GGUF Export (`ml/`)

Isolated Python pipeline for `B04a` / `B04b` (`docs/steps/step-b04a-training-pilot.md`, `docs/steps/step-b04b-training-full.md`, `docs/domains/ml-training-gguf.md`). Consumes `artifacts/datasets/{pilot,full}/` and `contracts/` read-only, with zero Pokémon domain or solver logic.

## 1. Environment & `.env.local` Configuration

- **Recommended GPU:** RunPod On-Demand `1x RTX 4090 (24 GB VRAM)`, 30 GB Container Disk + 30 GB local Volume Disk (**zero persistent Network Volumes**).
- **Local Python tools (`01_token_ledger.py`):** Runs on CPU with `huggingface-hub`, `tokenizers`, `jinja2`, and `jsonschema`.
- **`.env.local` R2 & Cloud Keys:**
  - Public custom R2 domain (used by the Vite web app in `B07a`/`B07b`):
    ```env
    VITE_R2_PUBLIC_URL=https://pokebreeder.r2.cremaschi.dev
    ```
  - S3 upload credentials for `ml/03_export_gguf.sh` staging upload & `scripts/r2-publish.mjs`:
    ```env
    R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
    R2_BUCKET=<bucket-name>
    R2_ACCESS_KEY_ID=<scoped-object-rw-key>
    R2_SECRET_ACCESS_KEY=<scoped-object-rw-secret>
    R2_STAGING_PREFIX=staging
    ```

## 2. RunPod Execution Sequence

```bash
# 1. Install pinned dependencies dynamically on the Pod (never vendor unsloth* into Git)
pip install -r ml/requirements-training.txt

# 2. Blocking Pre-Training Gates (Gate 1 Token Ledger + Gate 2 Chat Template Parity)
python3 ml/01_token_ledger.py \
  --data-dir artifacts/datasets/pilot \
  --output artifacts/models/token-ledger.json

# 3. Stage 1 Full-BF16 LoRA + Stage 2 TorchAO int4 Late-Stage QAT + Finite Tensor Merge
#    (Automatic escape hatch falls back to best Stage 1 BF16 checkpoint if QAT fails/regresses)
python3 ml/02_train_lora_qat.py \
  --data-dir artifacts/datasets/pilot \
  --output-dir artifacts/models/merged_bf16 \
  --mode pilot \
  --seed 42

# 4. Untouched Tokenizer Restore, F16, train-only imatrix, K-Quants, Gate 3 Smoke & R2 Staging
DATA_DIR=artifacts/datasets/pilot \
MERGED_DIR=artifacts/models/merged_bf16 \
EXPORT_Q4_K_S=1 \
EXPORT_Q3_K_M=0 \
bash ml/03_export_gguf.sh
```

For the full run (`B04b` after `B03b` `synth:full` clears `QG3`), replace `artifacts/datasets/pilot` with `artifacts/datasets/full`, pass `--mode full`, and set `EXPORT_Q3_K_M=1` if testing the experimental iOS `Q3_K_M` artifact.

## 3. Provenance & Apache-2.0 Notices

- **Upstream Base Model:** `Qwen/Qwen3.5-0.8B` (`Apache-2.0`; upstream repo carries `LICENSE` with no separate `NOTICE` file).
- **Pinned `llama.cpp` Commit:** `0a59041a37667478c8dd35f5b37ed264455372ef` (verified HEAD with Qwen 3.5 hybrid architecture support).

## 4. Mandatory Cost-Guard Checklist

1. Confirm `artifacts/models/training-report.json` validated cleanly and R2 staging uploads completed.
2. **Terminate** (never *Stop*) the RunPod Pod immediately and verify zero dangling Network Volumes.
3. Never commit `*.gguf`, `*.safetensors`, `imatrix.dat`, `merged_bf16/`, or `.env.local` (`npm run check:all`).
