#!/usr/bin/env python3
"""
PokéBreeder B04 · Two-Stage Full-BF16 LoRA + TorchAO Late-Stage QAT Training
Consumes verified JSONL splits read-only, runs blocking Gates 1-2 first,
logs separate val_loss_task_a / val_loss_task_b curves, and merges into BF16.
Zero Pokémon domain or solver logic.
"""

from __future__ import annotations

import argparse
import datetime as dt
import gc
import importlib.util
import json
import math
import os
import shutil
import subprocess
import sys
import time
import traceback
import warnings
from pathlib import Path
from typing import Any

# Keep the operator log readable: HF/transformers/tokenizers chatter is noise,
# real failures are printed explicitly with a timestamp below.
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
# Must be set before the first `import torch`: reduces allocator fragmentation on a 24 GB card.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
warnings.filterwarnings("ignore")


def _ts() -> str:
    return dt.datetime.now().strftime("%H:%M:%S")


def _load_ledger_module() -> Any:
    ledger_path = Path(__file__).resolve().with_name("01_token_ledger.py")
    spec = importlib.util.spec_from_file_location("b04_token_ledger", ledger_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Failed to load {ledger_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# Domain mandate (docs/domains/ml-training-gguf.md §3.2 Core Hyperparameters):
# lora_dropout = 0.05 in every LoRA branch (Unsloth, HF/PEFT, and Stage 2 QAT).
LORA_DROPOUT = 0.05


def _is_sha40(value: str) -> bool:
    return len(value) == 40 and all(c in "0123456789abcdef" for c in value)


def git_head_sha(repo_root: Path) -> str:
    """
    Resolve training provenance or fail fast.

    Never returns the all-zero SHA: an unusable provenance value must abort the
    run instead of wasting GPU time on a report that `verify-r2-staging.mjs`
    would reject (`git_sha` of 40 zeros).
    """
    try:
        out = subprocess.check_output(
            ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
        if _is_sha40(out) and out != "0" * 40:
            return out
    except Exception:
        pass
    env_sha = os.environ.get("GIT_SHA", "").strip().lower()
    if _is_sha40(env_sha) and env_sha != "0" * 40:
        return env_sha
    raise RuntimeError(
        "Training provenance unavailable: `git rev-parse HEAD` failed and GIT_SHA "
        "is unset, malformed, or all-zero. Refusing to train without a real "
        "40-hex commit SHA; set GIT_SHA (or run inside a Git checkout) and retry."
    )


def build_pretokenized_splits(
    train_rows: list[dict[str, Any]],
    val_rows: list[dict[str, Any]],
    codec: Any,
    max_length: int,
    seed: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    import random

    def encode_all(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        encoded: list[dict[str, Any]] = []
        for row in rows:
            ex = codec.encode_training_example(row["messages"], max_length=max_length)
            encoded.append(
                {
                    "input_ids": ex["input_ids"],
                    "attention_mask": [1] * len(ex["input_ids"]),
                    "labels": ex["labels"],
                    "task": row["task"],
                }
            )
        return encoded

    train_enc = encode_all(train_rows)
    rng = random.Random(seed)
    rng.shuffle(train_enc)

    val_enc = encode_all(val_rows)
    val_a = [x for x in val_enc if x["task"] == "dsl"]
    val_b = [x for x in val_enc if x["task"] == "prose"]
    return train_enc, val_enc, val_a, val_b


def verify_merged_tensors_finite(merged_dir: Path) -> int:
    from safetensors import safe_open
    import torch

    nan_or_inf = 0
    shards = sorted(merged_dir.glob("*.safetensors"))
    if not shards:
        raise FileNotFoundError(f"No *.safetensors files found in {merged_dir}")
    for shard in shards:
        with safe_open(str(shard), framework="pt", device="cpu") as f:
            for key in f.keys():
                t = f.get_tensor(key)
                if not torch.isfinite(t).all():
                    nan_or_inf += 1
    return nan_or_inf


def compute_split_loss(model: Any, items: list[dict[str, Any]], pad_id: int, batch_size: int = 8) -> float:
    import torch

    if not items:
        return 0.0
    model.eval()
    device = next(model.parameters()).device
    use_amp = device.type == "cuda"
    total_nll = 0.0
    total_tokens = 0
    amp_ctx = (
        torch.amp.autocast("cuda", dtype=torch.bfloat16)
        if use_amp
        else torch.amp.autocast("cpu", enabled=False)
    )
    with torch.no_grad(), amp_ctx:
        for i in range(0, len(items), batch_size):
            batch = items[i : i + batch_size]
            max_len = max(len(x["input_ids"]) for x in batch)
            input_ids = []
            attention_mask = []
            labels = []
            for x in batch:
                pad_len = max_len - len(x["input_ids"])
                input_ids.append(x["input_ids"] + [pad_id] * pad_len)
                attention_mask.append(x["attention_mask"] + [0] * pad_len)
                labels.append(x["labels"] + [-100] * pad_len)

            t_ids = torch.tensor(input_ids, dtype=torch.long, device=device)
            t_mask = torch.tensor(attention_mask, dtype=torch.long, device=device)
            t_labels = torch.tensor(labels, dtype=torch.long, device=device)
            outputs = model(input_ids=t_ids, attention_mask=t_mask)

            # Compute exact weighted token NLL over active labels (-100 excluded)
            logits = outputs.logits[..., :-1, :].contiguous()
            shift_labels = t_labels[..., 1:].contiguous()
            active = shift_labels.ne(-100)
            active_count = int(active.sum().item())
            if active_count > 0:
                loss_fn = torch.nn.CrossEntropyLoss(ignore_index=-100, reduction="sum")
                nll = float(loss_fn(logits.view(-1, logits.size(-1)), shift_labels.view(-1)).item())
                total_nll += nll
                total_tokens += active_count
    model.train()
    return (total_nll / total_tokens) if total_tokens > 0 else 0.0


def main() -> int:
    parser = argparse.ArgumentParser(description="PokéBreeder B04 · Full-BF16 LoRA + TorchAO Late-Stage QAT")
    parser.add_argument("--dataset", choices=("pilot", "full"), default=None, help="Dataset folder under artifacts/datasets/ (pilot | full)")
    parser.add_argument("--data-dir", type=Path, default=None, help="Explicit dataset directory (defaults to artifacts/datasets/<dataset>)")
    parser.add_argument("--output-dir", type=Path, default=Path("artifacts/models/merged_bf16"))
    parser.add_argument("--work-dir", type=Path, default=Path("artifacts/models/work"))
    parser.add_argument("--report-dir", type=Path, default=Path("artifacts/models"))
    parser.add_argument("--contracts-dir", type=Path, default=Path("contracts"))
    parser.add_argument("--base-model", type=str, default="Qwen/Qwen3.5-0.8B")
    parser.add_argument("--mode", choices=("pilot", "full"), default=None, help="Training mode (pilot | full; defaults to --dataset or pilot)")
    parser.add_argument("--max-length", type=int, default=768)
    parser.add_argument("--lora-r", type=int, choices=(16, 32, 64), default=32)
    parser.add_argument("--lora-alpha", type=int, default=64)
    parser.add_argument("--batch-size", type=int, default=4, help="Per-device micro batch size")
    parser.add_argument("--grad-accum", type=int, default=4, help="Gradient accumulation steps (effective batch = batch_size * grad_accum)")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--disable-stage2-qat", action="store_true", help="Skip TorchAO Stage 2 QAT (use clean BF16 LoRA merge)")
    args = parser.parse_args()

    if args.dataset is not None and args.mode is not None and args.dataset != args.mode:
        parser.error(f"Conflicting --dataset {args.dataset!r} and --mode {args.mode!r}")
    args.mode = args.dataset or args.mode or "pilot"
    if args.data_dir is None:
        args.data_dir = Path("artifacts/datasets") / args.mode

    if not (16 <= args.lora_alpha <= 128):
        parser.error("--lora-alpha must be between 16 and 128 (training-report.schema.json)")

    t0 = time.monotonic()
    ledger_mod = _load_ledger_module()

    # Fail fast on provenance before any GPU or Gate work: never train for hours
    # on a run whose report would carry an all-zero git_sha (B04-M5).
    git_sha = git_head_sha(Path.cwd())
    print(f"[train] Provenance git_sha={git_sha}")

    print("[train] Step 1: Running blocking Gate 1 (Token Ledger) & Gate 2 (Chat Template Parity)...")
    ledger_report = ledger_mod.run_token_ledger(
        data_dir=args.data_dir,
        contracts_dir=args.contracts_dir,
        base_model=args.base_model,
        max_length=args.max_length,
        mode=args.mode,
    )
    if not ledger_report["passed"]:
        for err in ledger_report["diagnostics"]["failures"]:
            print(f"[train] BLOCKED by Token Ledger: {err}", file=sys.stderr)
        return 1

    import torch
    from datasets import Dataset
    from peft import LoraConfig, PeftModel, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainerCallback, TrainingArguments

    if not torch.cuda.is_available():
        print("[train] ERROR: CUDA GPU required for full BF16 training (expected 1x RTX 4090 on RunPod).", file=sys.stderr)
        return 1

    torch.manual_seed(args.seed)
    torch.cuda.manual_seed_all(args.seed)
    torch.cuda.reset_peak_memory_stats()

    gpu_name = torch.cuda.get_device_name(0)
    vram_gb = round(torch.cuda.get_device_properties(0).total_memory / (1024**3), 2)
    effective_batch = args.batch_size * args.grad_accum

    train_rows = ledger_mod.load_jsonl(args.data_dir / "train.jsonl")
    val_rows = ledger_mod.load_jsonl(args.data_dir / "val.jsonl")
    codec = ledger_mod.Qwen35ChatCodec(args.base_model)
    train_enc, val_enc, val_a, val_b = build_pretokenized_splits(
        train_rows, val_rows, codec, max_length=args.max_length, seed=args.seed
    )

    tokenizer = AutoTokenizer.from_pretrained(args.base_model, trust_remote_code=False)
    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else codec.eos_id

    def collate_fn(features: list[dict[str, Any]]) -> dict[str, torch.Tensor]:
        max_len = max(len(f["input_ids"]) for f in features)
        b_ids, b_mask, b_lbl = [], [], []
        for f in features:
            pad_len = max_len - len(f["input_ids"])
            b_ids.append(f["input_ids"] + [pad_id] * pad_len)
            b_mask.append(f["attention_mask"] + [0] * pad_len)
            b_lbl.append(f["labels"] + [-100] * pad_len)
        return {
            "input_ids": torch.tensor(b_ids, dtype=torch.long),
            "attention_mask": torch.tensor(b_mask, dtype=torch.long),
            "labels": torch.tensor(b_lbl, dtype=torch.long),
        }

    train_ds = Dataset.from_list([{k: v for k, v in x.items() if k != "task"} for x in train_enc])
    val_ds = Dataset.from_list([{k: v for k, v in x.items() if k != "task"} for x in val_enc])

    stage1_epochs = 2.0 if args.mode == "pilot" else 1.75
    stage1_lr = 1.8e-4 if args.mode == "pilot" else 1.5e-4
    stage2_epochs = 0.75 if not args.disable_stage2_qat else 0.0
    stage2_lr = 4.0e-5 if not args.disable_stage2_qat else 0.0

    steps_per_epoch = max(1, math.ceil(len(train_ds) / effective_batch))
    eval_interval_epochs = 0.25
    s1_eval_steps = max(1, round(steps_per_epoch * eval_interval_epochs))

    args.work_dir.mkdir(parents=True, exist_ok=True)
    s1_dir = args.work_dir / "stage1"
    s1_best_dir = args.work_dir / "stage1_best_adapter"
    s2_dir = args.work_dir / "stage2"
    s2_best_dir = args.work_dir / "stage2_best_adapter"
    for d in (s1_dir, s1_best_dir, s2_dir, s2_best_dir):
        if d.exists():
            shutil.rmtree(d)

    # Load base model in strict full BF16 (prefer Unsloth when compatible; clean HF fallback otherwise)
    unsloth_version = "not-used"
    try:
        import unsloth  # type: ignore

        unsloth_version = getattr(unsloth, "__version__", "installed")
        from unsloth import FastLanguageModel  # type: ignore

        base_model_obj, _ = FastLanguageModel.from_pretrained(
            model_name=args.base_model,
            max_seq_length=args.max_length,
            dtype=torch.bfloat16,
            load_in_4bit=False,
        )
        peft_model = FastLanguageModel.get_peft_model(
            base_model_obj,
            r=args.lora_r,
            lora_alpha=args.lora_alpha,
            target_modules="all-linear",
            lora_dropout=LORA_DROPOUT,
            bias="none",
            use_gradient_checkpointing="unsloth",
            random_state=args.seed,
        )
        effective_dropout = LORA_DROPOUT
    except Exception as unsloth_exc:
        print(f"[train] Using standard HF Transformers + PEFT BF16 path ({unsloth_exc})")
        base_model_obj = AutoModelForCausalLM.from_pretrained(
            args.base_model,
            torch_dtype=torch.bfloat16,
            device_map="auto",
        )
        base_model_obj.config.use_cache = False
        base_model_obj.gradient_checkpointing_enable()
        base_model_obj.enable_input_require_grads()
        lora_cfg = LoraConfig(
            r=args.lora_r,
            lora_alpha=args.lora_alpha,
            target_modules="all-linear",
            lora_dropout=LORA_DROPOUT,
            bias="none",
            task_type="CAUSAL_LM",
        )
        peft_model = get_peft_model(base_model_obj, lora_cfg)
        effective_dropout = LORA_DROPOUT

    class SplitValCallback(TrainerCallback):
        def __init__(self, save_best_dir: Path, initial_best_a: float | None = None) -> None:
            self.save_best_dir = save_best_dir
            self.points: list[dict[str, Any]] = []
            self.best_score: float = float("inf")
            self.best_a: float | None = initial_best_a
            self.best_point: dict[str, Any] | None = None
            self.last_train_loss: float = 0.0

        def on_log(self, cb_args: Any, state: Any, control: Any, logs: dict[str, Any] | None = None, **kwargs: Any) -> None:
            if logs and "loss" in logs:
                self.last_train_loss = float(logs["loss"])

        def on_evaluate(self, cb_args: Any, state: Any, control: Any, model: Any = None, metrics: dict[str, Any] | None = None, **kwargs: Any) -> None:
            if model is None:
                return
            loss_a = compute_split_loss(model, val_a, pad_id=pad_id, batch_size=2)
            loss_b = compute_split_loss(model, val_b, pad_id=pad_id, batch_size=2)
            val_total = float((metrics or {}).get("eval_loss", (loss_a + loss_b) / 2.0))
            pt = {
                "step": int(state.global_step),
                "epoch": round(float(state.epoch or 0.0), 4),
                "train_loss": round(self.last_train_loss, 6),
                "val_loss_total": round(val_total, 6),
                "val_loss_task_a": round(loss_a, 6),
                "val_loss_task_b": round(loss_b, 6),
            }
            self.points.append(pt)
            print(f"[{_ts()}] [val] {pt}", flush=True)

            # Guardrail: disallow selecting a checkpoint that regresses val_loss_task_a significantly
            if self.best_a is None or loss_a <= self.best_a + 0.015:
                score = 0.55 * loss_a + 0.45 * loss_b
                if score < self.best_score:
                    self.best_score = score
                    if self.best_a is None or loss_a < self.best_a:
                        self.best_a = loss_a
                    self.best_point = pt
                    self.save_best_dir.mkdir(parents=True, exist_ok=True)
                    model.save_pretrained(str(self.save_best_dir))

    class StepHeartbeat(TrainerCallback):
        """Timestamped step heartbeat so a long phase is distinguishable from a hang."""

        def __init__(self, every: int = 20) -> None:
            self.every = every
            self.last_loss: float | None = None

        def on_log(self, cb_args: Any, state: Any, control: Any, logs: dict[str, Any] | None = None, **kwargs: Any) -> None:
            if logs and "loss" in logs:
                self.last_loss = float(logs["loss"])
            step = int(getattr(state, "global_step", 0))
            max_steps = int(getattr(state, "max_steps", 0))
            if step > 0 and step % self.every == 0 and self.last_loss is not None:
                print(
                    f"[{_ts()}] [train] step {step}/{max_steps} epoch={float(state.epoch or 0):.3f} loss={self.last_loss:.4f}",
                    flush=True,
                )

    print(f"[train] Stage 1 · Clean LoRA BF16 ({stage1_epochs} epochs, lr={stage1_lr})...")
    s1_cb = SplitValCallback(s1_best_dir)
    s1_total_steps = max(1, math.ceil(steps_per_epoch * stage1_epochs))
    s1_warmup_steps = max(1, round(s1_total_steps * 0.05))
    s1_args = TrainingArguments(
        output_dir=str(s1_dir),
        num_train_epochs=stage1_epochs,
        per_device_train_batch_size=args.batch_size,
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=args.grad_accum,
        learning_rate=stage1_lr,
        lr_scheduler_type="cosine",
        warmup_steps=s1_warmup_steps,
        weight_decay=0.01,
        max_grad_norm=1.0,
        bf16=True,
        prediction_loss_only=True,
        eval_accumulation_steps=1,
        logging_steps=max(1, min(20, s1_eval_steps)),
        eval_strategy="steps",
        eval_steps=s1_eval_steps,
        save_strategy="no",
        remove_unused_columns=False,
        seed=args.seed,
        report_to=[],
    )
    s1_trainer = Trainer(
        model=peft_model,
        args=s1_args,
        train_dataset=train_ds,
        eval_dataset=val_ds,
        data_collator=collate_fn,
        callbacks=[s1_cb, StepHeartbeat()],
    )
    s1_trainer.train()

    if s1_cb.best_point is None:
        s1_best_dir.mkdir(parents=True, exist_ok=True)
        peft_model.save_pretrained(str(s1_best_dir))
        s1_cb.points.append(
            {
                "step": int(s1_trainer.state.global_step),
                "epoch": round(float(s1_trainer.state.epoch or stage1_epochs), 4),
                "train_loss": round(s1_cb.last_train_loss, 6),
                "val_loss_total": round(compute_split_loss(peft_model, val_enc, pad_id=pad_id), 6),
                "val_loss_task_a": round(compute_split_loss(peft_model, val_a, pad_id=pad_id), 6),
                "val_loss_task_b": round(compute_split_loss(peft_model, val_b, pad_id=pad_id), 6),
            }
        )
        s1_cb.best_point = s1_cb.points[-1]

    selected_stage = "stage1"
    selected_point = s1_cb.best_point
    best_adapter_dir = s1_best_dir
    stage2_points: list[dict[str, Any]] = []
    stage2_enabled = False
    quant_scheme: str | None = None
    qat_failure_reason: str | None = None

    try:
        import torchao  # type: ignore

        torchao_version = getattr(torchao, "__version__", "unknown")
    except Exception:
        torchao_version = "not-installed"

    # Stage 2: Late-stage TorchAO int4 fake-quantization QAT (with documented escape hatch)
    # Free Stage 1 GPU memory before Stage 2 loads a second full base model.
    del s1_trainer, peft_model, base_model_obj
    gc.collect()
    torch.cuda.empty_cache()

    if not args.disable_stage2_qat:
        try:
            from torchao.quantization.qat import IntxFakeQuantizeConfig, QATConfig  # type: ignore
            from torchao.quantization import quantize_  # type: ignore

            print(f"[train] Stage 2 · Late-Stage TorchAO int4 QAT ({stage2_epochs} epochs, lr={stage2_lr})...")
            s2_base = AutoModelForCausalLM.from_pretrained(
                args.base_model,
                torch_dtype=torch.bfloat16,
                device_map="auto",
            )
            s2_base.config.use_cache = False
            s2_model = PeftModel.from_pretrained(s2_base, str(s1_best_dir), is_trainable=False)
            merged_s1_tmp = s2_model.merge_and_unload()
            s1_merged_dir = args.work_dir / "stage1_merged_clean"
            if s1_merged_dir.exists():
                shutil.rmtree(s1_merged_dir)
            s1_merged_dir.mkdir(parents=True, exist_ok=True)
            merged_s1_tmp.save_pretrained(str(s1_merged_dir), safe_serialization=True)

            # Apply int4 weight-only fake quantization before short adapter recovery
            weight_cfg = IntxFakeQuantizeConfig(
                dtype=torch.int4,
                group_size=32,
                is_symmetric=True,
            )
            quantize_(merged_s1_tmp, QATConfig(weight_config=weight_cfg, step="prepare"))
            s2_lora = get_peft_model(
                merged_s1_tmp,
                LoraConfig(
                    r=args.lora_r,
                    lora_alpha=args.lora_alpha,
                    target_modules="all-linear",
                    lora_dropout=LORA_DROPOUT,
                    bias="none",
                    task_type="CAUSAL_LM",
                ),
            )
            s2_eval_steps = max(1, round(steps_per_epoch * eval_interval_epochs))
            s2_cb = SplitValCallback(s2_best_dir, initial_best_a=s1_cb.best_point["val_loss_task_a"])
            s2_total_steps = max(1, math.ceil(steps_per_epoch * stage2_epochs))
            s2_warmup_steps = max(1, round(s2_total_steps * 0.05))
            s2_args = TrainingArguments(
                output_dir=str(s2_dir),
                num_train_epochs=stage2_epochs,
                per_device_train_batch_size=args.batch_size,
                per_device_eval_batch_size=1,
                gradient_accumulation_steps=args.grad_accum,
                learning_rate=stage2_lr,
                lr_scheduler_type="cosine",
                warmup_steps=s2_warmup_steps,
                weight_decay=0.01,
                max_grad_norm=1.0,
                bf16=True,
                prediction_loss_only=True,
                eval_accumulation_steps=1,
                logging_steps=max(1, min(20, s2_eval_steps)),
                eval_strategy="steps",
                eval_steps=s2_eval_steps,
                save_strategy="no",
                remove_unused_columns=False,
                seed=args.seed,
                report_to=[],
            )
            s2_trainer = Trainer(
                model=s2_lora,
                args=s2_args,
                train_dataset=train_ds,
                eval_dataset=val_ds,
                data_collator=collate_fn,
                callbacks=[s2_cb, StepHeartbeat()],
            )
            s2_trainer.train()
            stage2_points = s2_cb.points

            if s2_cb.best_point is not None and s2_cb.best_point["val_loss_task_a"] <= s1_cb.best_point["val_loss_task_a"] + 0.015:
                # Reload clean unmutated stage1 merge, prepare QAT structure, load best stage 2 adapter, and convert cleanly
                del s2_trainer, s2_lora, merged_s1_tmp, s2_model, s2_base
                torch.cuda.empty_cache()

                s2_clean = AutoModelForCausalLM.from_pretrained(
                    str(s1_merged_dir),
                    torch_dtype=torch.bfloat16,
                    device_map="cpu",
                )
                quantize_(s2_clean, QATConfig(weight_config=weight_cfg, step="prepare"))
                s2_best = PeftModel.from_pretrained(s2_clean, str(s2_best_dir), is_trainable=False)
                merged_s2 = s2_best.merge_and_unload()
                quantize_(merged_s2, QATConfig(weight_config=weight_cfg, step="convert"))
                if args.output_dir.exists():
                    shutil.rmtree(args.output_dir)
                args.output_dir.mkdir(parents=True, exist_ok=True)
                merged_s2.save_pretrained(str(args.output_dir), safe_serialization=True)
                stage2_enabled = True
                quant_scheme = "int4-group32-weight-only"
                selected_stage = "stage2"
                selected_point = s2_cb.best_point
            else:
                print("[train] Escape hatch triggered: Stage 2 QAT regressed val_loss_task_a; using best Stage 1 BF16 checkpoint.")
        except Exception as qat_exc:
            qat_failure_reason = f"{type(qat_exc).__name__}: {qat_exc}"
            print(
                f"[{_ts()}] [train] Stage 2 QAT failed ({qat_failure_reason}); using best Stage 1 BF16 checkpoint.",
                flush=True,
            )
            print(traceback.format_exc(), file=sys.stderr)

    if selected_stage == "stage1":
        if args.output_dir.exists():
            shutil.rmtree(args.output_dir)
        args.output_dir.mkdir(parents=True, exist_ok=True)
        merge_base = AutoModelForCausalLM.from_pretrained(
            args.base_model,
            torch_dtype=torch.bfloat16,
            device_map="cpu",
        )
        final_peft = PeftModel.from_pretrained(merge_base, str(best_adapter_dir), is_trainable=False)
        final_merged = final_peft.merge_and_unload()
        final_merged.save_pretrained(str(args.output_dir), safe_serialization=True)

    nan_or_inf = verify_merged_tensors_finite(args.output_dir)
    if nan_or_inf > 0:
        print(f"[train] ERROR: Found {nan_or_inf} non-finite tensor(s) in {args.output_dir}", file=sys.stderr)
        return 1

    peak_vram_gb = round(torch.cuda.max_memory_allocated() / (1024**3), 2)
    wall_time_sec = max(1, round(time.monotonic() - t0))

    meta = {
        "schema_version": "1.0.0",
        "run_id": f"train-{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{args.mode}",
        "created_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "git_sha": git_sha,
        "contract_version": ledger_report["contract_version"],
        "dsl_gbnf_sha256": ledger_report["dsl_gbnf_sha256"],
        "run_mode": args.mode,
        "base_model": args.base_model,
        "dataset": ledger_report["dataset"],
        "environment": {
            "gpu_name": gpu_name,
            "vram_gb": vram_gb,
            "peak_vram_gb": peak_vram_gb,
            "cuda_version": str(torch.version.cuda or "unknown"),
            "python_version": sys.version.split()[0],
            "unsloth_version": unsloth_version,
            "torchao_version": torchao_version,
            "wall_time_sec": wall_time_sec,
        },
        "hyperparameters": {
            "common": {
                "precision": "bf16",
                "lora_r": args.lora_r,
                "lora_alpha": args.lora_alpha,
                "target_modules": "all-linear",
                "lora_dropout": effective_dropout,
                "weight_decay": 0.01,
                "max_grad_norm": 1.0,
                "max_length": args.max_length,
                "effective_batch_size": effective_batch,
                "assistant_only_loss": True,
                "seed": args.seed,
            },
            "stage1_lora_bf16": {
                "epochs": stage1_epochs,
                "learning_rate": stage1_lr,
                "lr_scheduler": "cosine",
                "warmup_ratio": 0.05,
                "eval_interval_epochs": eval_interval_epochs,
            },
            "stage2_qat_torchao": {
                "enabled": stage2_enabled,
                "quant_scheme": quant_scheme,
                "epochs": stage2_epochs if stage2_enabled else 0,
                "learning_rate": stage2_lr if stage2_enabled else 0,
                "lr_scheduler": "cosine",
                "warmup_ratio": 0.05,
                "eval_interval_epochs": eval_interval_epochs if stage2_enabled else 0,
            },
        },
        "token_ledger": ledger_report["token_ledger"],
        "val_curves": {
            "stage1": s1_cb.points,
            "stage2": stage2_points,
            "selected_checkpoint": {
                "stage": selected_stage,
                "step": selected_point["step"],
                "epoch": selected_point["epoch"],
                "val_loss_task_a": selected_point["val_loss_task_a"],
                "val_loss_task_b": selected_point["val_loss_task_b"],
            },
        },
        "nan_or_inf_tensors": nan_or_inf,
    }

    args.report_dir.mkdir(parents=True, exist_ok=True)
    meta_path = args.report_dir / "train-metadata.json"
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(f"[train] Complete -> {args.output_dir} (stage={selected_stage}, nan_or_inf={nan_or_inf}, meta={meta_path})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
