# Fine-Tuning & GGUF Export Instructions (`scripts/finetune/`)

End-to-end RunPod training and GGUF export orchestrator for `B04a` (5% pilot) and `B04b` (100% full).

## Prerequisites

1. **`.env.local`** at repository root containing:
   - `RUNPOD_API_KEY` (On-Demand GPU credits)
   - `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_STAGING_PREFIX=staging`
2. **SSH keypair:** `~/.ssh/id_ed25519` and `~/.ssh/id_ed25519.pub` registered or auto-injected via `PUBLIC_KEY`.
3. **Prepared dataset folder:**
   - Pilot (`B04a`): `artifacts/datasets/pilot/{train,val,test}.jsonl` + `imatrix-calib.txt` (`npm run synth:pilot -w tools/synth -- --verify-only`)
   - Full (`B04b`): `artifacts/datasets/full/{train,val,test}.jsonl` + `imatrix-calib.txt` (`npm run synth:full -w tools/synth -- --verify-only`)
4. **Clean contracts check:** `npm run contracts:check` exits `0`.

---

## Step-by-Step Launch Sequence

### Step 1: Verify dataset & RunPod account status
```bash
npm run contracts:check
python ml/01_token_ledger.py --dataset pilot
node scripts/finetune/runpod-train.mjs --step status
```
Confirm `"pods": []` and `"network_volumes": []` before starting.

### Step 2: Run full orchestrated training + export + auto-terminate

**For the 5% pilot dataset (`artifacts/datasets/pilot`):**
```bash
node scripts/finetune/runpod-train.mjs --dataset pilot
```

**For the 100% full dataset (`artifacts/datasets/full`, `B04b`):**
```bash
node scripts/finetune/runpod-train.mjs --dataset full --export-q4-k-s 1 --export-q3-k-m 1
```

What `--step all` (default) executes automatically inside a `try/finally` safety wrapper:
1. **Launch:** Deploys an On-Demand `1x RTX 4090 (24 GB)` Pod (`runpod/pytorch:2.8.0-py3.11-cuda12.8.1-cudnn-devel-ubuntu22.04`, 30 GB container + 30 GB local volume, zero persistent Network Volumes) and waits for SSH.
2. **Setup (`<45s`):** Packages `ml/`, `contracts/`, `legal/`, and `artifacts/datasets/<dataset>/`, copies `.env.local` safely (LF-only), installs `cmake` via PyPI (skipping slow `apt` mirrors), installs `ml/requirements-training.txt` while keeping the Pod's preinstalled CUDA `torch`, and verifies `torch.cuda.is_available() == True`.
3. **Train & Export:** Runs `ml/01_token_ledger.py`, `ml/02_train_lora_qat.py`, and `ml/03_export_gguf.sh` (`tokenizer` restore -> `f16` -> train-only `llama-imatrix` -> `Q4_K_M` / `Q4_K_S` / optional `Q3_K_M` + base `silly_brain` -> 10-probe Gate 3 `llama-completion` + `dsl.gbnf` smoke -> schema validate `training-report.json` -> Cloudflare R2 staging upload).
4. **Qualitative Spot-Check & Pull:** Compares `brain_plus` `Q4_K_M` vs base `silly_brain` `Q4_K_M`, then downloads `token-ledger.json`, `train-metadata.json`, `smoke-results.json`, `training-report.json`, and `qualitative-compare.json` to `artifacts/models/`.
5. **Terminate:** Immediately calls RunPod `podTerminate` in `finally` (even if an error occurred).

### Step 3: Verify pulled report & Cloudflare R2 staging objects
```bash
node scripts/finetune/verify-r2-staging.mjs --dataset pilot
# or --dataset full
```
Also confirm zero dangling pods:
```bash
node scripts/finetune/runpod-train.mjs --step status
```

### Optional: Running individual steps manually (debugging)
```bash
node scripts/finetune/runpod-train.mjs --dataset pilot --step launch
node scripts/finetune/runpod-train.mjs --dataset pilot --step setup
node scripts/finetune/runpod-train.mjs --dataset pilot --step run
node scripts/finetune/runpod-train.mjs --dataset pilot --step qualitative
node scripts/finetune/runpod-train.mjs --dataset pilot --step pull
node scripts/finetune/runpod-train.mjs --step terminate
```

---

## Gotchas & Hard-Won Lessons (Read Before Debugging)

1. **Always keep the Pod's preinstalled CUDA `torch`:** `runpod/pytorch:2.8.0-py3.11-cuda12.8.1-cudnn-devel-ubuntu22.04` ships `torch==2.8.0.dev...+cu128`. Running plain `pip install unsloth` or `torchao==0.18.0` triggers a ~3.5 GB PyTorch/CUDA wheel reinstall (slow and breaks ABI compatibility). Pin via `torchao==0.13.0` + `/tmp/keep_torch.txt` constraint (already handled in `runpod-train.mjs`).
2. **Stage 2 TorchAO QAT (`torchao==0.13.0` + `peft==0.22.0`):** `peft==0.22.0` disables `torchao` PEFT integration on `torchao 0.13`, so `ml/02_train_lora_qat.py` automatically triggers its documented Stage 1 BF16 escape hatch (`stage2_qat_torchao.enabled: false`, `unsloth_version: "not-used"`). Stage 1 clean BF16 LoRA + train-only `imatrix` already clears Gate 3 (`val_loss_task_a ~0.035`). Use `--disable-stage2-qat` to skip the Stage 2 attempt cleanly and save ~30s.
3. **Never install `cmake` via `apt-get` on RunPod:** Ubuntu `apt` mirrors frequently hang. `runpod-train.mjs` uses `pip install cmake` from PyPI (<5s) before compiling `llama.cpp`.
4. **Always use `llama-completion` (never `llama-cli`) in headless automation:** Pinned `llama.cpp` (`0a59041a37667478c8dd35f5b37ed264455372ef`) removed `--no-conversation` from `llama-cli` and prints an ASCII banner + `[Start thinking]`. Gate 3 uses `llama-completion --no-display-prompt --no-conversation`.
5. **Multi-line rules in `contracts/dsl.gbnf` must be parenthesized:** Unparenthesized newline after `::=` causes `llama.cpp` GBNF parsing to fail (`expecting '=', found ':'`). `scripts/check-contracts.mjs` now rejects that pattern offline before Pod launch.
6. **Windows CRLF breaks `.env.local` on Linux / `boto3`:** `runpod-train.mjs` writes Pod `.env.local` strictly with `\n` line endings, and `ml/03_export_gguf.sh` calls `.strip()` on all `R2_*` credentials to prevent `Invalid endpoint: https://...\r` errors.
7. **`transformers==5.17.0` removed `warmup_ratio`:** `ml/02_train_lora_qat.py` converts 5% warmup into explicit `warmup_steps`.
8. **Bad RunPod community host CUDA driver (`CUDA unknown error`):** Rare hosts fail `torch.cuda.is_available()` after UVM setup. `runpod-train.mjs` asserts `torch.cuda.is_available()` during `--step setup`, terminates the broken Pod automatically, and fails fast before wasting training time—simply re-run the command to land on a healthy host.
9. **Never *Stop* a Pod—always *Terminate*:** Stopped Pods still charge disk volume storage; `--step all` always calls `podTerminate` in `finally`. Check `--step status` afterward if interrupted by `Ctrl+C`.
