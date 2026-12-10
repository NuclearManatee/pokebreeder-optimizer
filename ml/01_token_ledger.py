#!/usr/bin/env python3
"""
PokéBreeder B04 · Blocking Gate 1 (Token Ledger & Loss Mask) & Gate 2 (Chat Template Parity)
Consumes artifacts/datasets/{pilot,full}/ and contracts/ strictly read-only.
Zero Pokémon domain or solver logic.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path
from typing import Any

from huggingface_hub import hf_hub_download
from jinja2 import Environment
from jsonschema import Draft202012Validator
from tokenizers import Tokenizer


DEFAULT_BASE_MODEL = "Qwen/Qwen3.5-0.8B"
DEFAULT_MAX_LENGTH = 768
TASK_A_MAX_TOKENS = 96
TASK_B_MAX_TOKENS = 160

# Domain §2.1 (docs/domains/ml-training-gguf.md): pilot ships ~80 calibration
# samples, full ~250 (strictly train-derived). The bounds are deliberately loose:
# they exist to catch silent wrapper-format drift (the count collapsing to 0 or
# ballooning), not to pin the exact tools/synth output byte-for-byte.
IMATRIX_CALIB_RANGES = {
    "pilot": (60, 100),
    "full": (200, 300),
}


def imatrix_calib_failure(count: int, *, exists: bool, mode: str | None) -> str | None:
    """
    Gate 1 failure message for the imatrix calibration file, or None if valid.

    The sample count is format-coupled (one ``<|im_start|>system\\n`` marker per
    sample), so a silent tools/synth wrapper change must fail Gate 1 loudly
    instead of feeding 0 samples to ``llama-imatrix`` (B04-L1).
    """
    if not exists:
        return "Gate 1 failed: imatrix-calib.txt is missing (required for train-only imatrix calibration)"
    if count <= 0:
        return (
            "Gate 1 failed: imatrix-calib.txt parsed to 0 calibration samples "
            "(expected one '<|im_start|>system\\n' marker per sample)"
        )
    if mode in IMATRIX_CALIB_RANGES:
        lo, hi = IMATRIX_CALIB_RANGES[mode]
        if not (lo <= count <= hi):
            return (
                f"Gate 1 failed: imatrix_calib_samples={count} outside the expected "
                f"range [{lo}, {hi}] for the {mode} dataset"
            )
    return None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for line_no, raw in enumerate(f, start=1):
            stripped = raw.strip()
            if not stripped:
                continue
            try:
                rows.append(json.loads(stripped))
            except json.JSONDecodeError as exc:
                raise ValueError(f"{path}:{line_no}: invalid JSON: {exc}") from exc
    return rows


def percentile(sorted_vals: list[int], q: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = (len(sorted_vals) - 1) * q
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return float(sorted_vals[lo])
    return float(sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo))


class Qwen35ChatCodec:
    """
    Exact Qwen3.5 tokenizer + Jinja chat_template renderer.
    Uses local cached/downloaded Qwen/Qwen3.5-0.8B tokenizer.json + chat_template.jinja
    (and cross-checks transformers.AutoTokenizer when available in the Pod environment).
    """

    def __init__(self, model_id_or_dir: str) -> None:
        model_path = Path(model_id_or_dir)
        if model_path.is_dir():
            tok_file = model_path / "tokenizer.json"
            jinja_file = model_path / "chat_template.jinja"
            cfg_file = model_path / "tokenizer_config.json"
        else:
            tok_file = Path(hf_hub_download(model_id_or_dir, "tokenizer.json"))
            jinja_file = Path(hf_hub_download(model_id_or_dir, "chat_template.jinja"))
            cfg_file = Path(hf_hub_download(model_id_or_dir, "tokenizer_config.json"))

        self.tokenizer = Tokenizer.from_file(str(tok_file))
        self.tok_cfg = json.loads(cfg_file.read_text(encoding="utf-8"))
        self.eos_token = self.tok_cfg.get("eos_token", "<|im_end|>")
        if isinstance(self.eos_token, dict):
            self.eos_token = self.eos_token.get("content", "<|im_end|>")
        self.eos_id = self.tokenizer.token_to_id(self.eos_token)
        if self.eos_id is None:
            raise RuntimeError(f"Could not resolve EOS token ID for {self.eos_token!r}")

        env = Environment()
        env.filters["tojson"] = lambda v: json.dumps(v, ensure_ascii=False)
        self.template = env.from_string(jinja_file.read_text(encoding="utf-8"))

        self.hf_tokenizer = None
        try:
            from transformers import AutoTokenizer  # type: ignore

            self.hf_tokenizer = AutoTokenizer.from_pretrained(model_id_or_dir, trust_remote_code=False)
        except Exception:
            self.hf_tokenizer = None

    def render_prompt(self, messages: list[dict[str, str]]) -> str:
        rendered = self.template.render(
            messages=messages,
            add_generation_prompt=True,
            enable_thinking=False,
            tools=None,
        )
        if self.hf_tokenizer is not None:
            hf_rendered = self.hf_tokenizer.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=True,
                enable_thinking=False,
            )
            if hf_rendered != rendered:
                raise AssertionError("AutoTokenizer.apply_chat_template drifted from chat_template.jinja")
        return rendered

    def render_full(self, messages: list[dict[str, str]]) -> str:
        return self.template.render(
            messages=messages,
            add_generation_prompt=False,
            enable_thinking=False,
            tools=None,
        )

    def encode_raw(self, text: str) -> list[int]:
        ids = self.tokenizer.encode(text, add_special_tokens=False).ids
        if self.hf_tokenizer is not None:
            hf_ids = self.hf_tokenizer.encode(text, add_special_tokens=False)
            if list(hf_ids) != list(ids):
                raise AssertionError("AutoTokenizer token IDs drifted from tokenizer.json")
        return list(ids)

    def encode_training_example(
        self, messages: list[dict[str, str]], max_length: int
    ) -> dict[str, Any]:
        """
        Builds pre-masked input_ids and labels with assistant_only_loss=True.
        Prompt prefix (including `<think>\\n\\n</think>\\n\\n`) gets label -100.
        Assistant answer through `<|im_end|>` (EOS) gets active token labels.
        """
        if len(messages) != 3 or messages[0]["role"] != "system" or messages[1]["role"] != "user" or messages[2]["role"] != "assistant":
            raise ValueError("Expected 3-turn [system, user, assistant] messages")

        prompt_text = self.render_prompt(messages[:2])
        full_text = self.render_full(messages)
        if not full_text.startswith(prompt_text):
            raise AssertionError("Full rendered conversation does not start with generation prompt prefix")

        prompt_ids = self.encode_raw(prompt_text)
        full_ids = self.encode_raw(full_text)
        if full_ids[: len(prompt_ids)] != prompt_ids:
            raise AssertionError("Full token IDs do not match prompt token ID prefix")

        # Keep up through the assistant EOS (<|im_end|>); drop trailing formatting newline after EOS
        eos_pos = None
        for idx in range(len(full_ids) - 1, len(prompt_ids) - 1, -1):
            if full_ids[idx] == self.eos_id:
                eos_pos = idx
                break
        if eos_pos is None:
            raise AssertionError("EOS token <|im_end|> missing in assistant turn")

        seq_ids = full_ids[: eos_pos + 1]
        assistant_ids = seq_ids[len(prompt_ids) :]
        truncated = len(seq_ids) > max_length
        labels = ([-100] * len(prompt_ids)) + assistant_ids

        return {
            "prompt_text": prompt_text,
            "prompt_tokens": len(prompt_ids),
            "assistant_tokens": len(assistant_ids),
            "total_tokens": len(seq_ids),
            "truncated": truncated,
            "eos_in_loss_mask": (len(assistant_ids) > 0 and assistant_ids[-1] == self.eos_id),
            "input_ids": seq_ids,
            "labels": labels,
        }


def compute_task_stats(lengths: list[int], loss_tokens: list[int]) -> dict[str, Any]:
    if not lengths:
        return {
            "row_count": 0,
            "min": 0,
            "p50": 0.0,
            "p95": 0.0,
            "max": 0,
            "assistant_loss_tokens": 0,
            "assistant_loss_share_pct": 0.0,
        }
    s = sorted(lengths)
    total_seq = sum(lengths)
    total_loss = sum(loss_tokens)
    share = (total_loss / total_seq * 100.0) if total_seq > 0 else 0.0
    return {
        "row_count": len(lengths),
        "min": int(s[0]),
        "p50": round(percentile(s, 0.50), 2),
        "p95": round(percentile(s, 0.95), 2),
        "max": int(s[-1]),
        "assistant_loss_tokens": int(total_loss),
        "assistant_loss_share_pct": round(share, 2),
    }


def run_token_ledger(
    data_dir: Path,
    contracts_dir: Path,
    base_model: str = DEFAULT_BASE_MODEL,
    max_length: int = DEFAULT_MAX_LENGTH,
    mode: str | None = None,
) -> dict[str, Any]:
    prompts_path = contracts_dir / "prompts.json"
    gbnf_path = contracts_dir / "dsl.gbnf"
    probes_path = contracts_dir / "gate2-probes.json"
    row_schema_path = contracts_dir / "schemas" / "dataset-row.schema.json"

    prompts = json.loads(prompts_path.read_text(encoding="utf-8"))
    gbnf_sha = hashlib.sha256(gbnf_path.read_text(encoding="utf-8").encode("utf-8")).hexdigest()
    expected_contract = f"dsl-v1-{gbnf_sha[:12]}"

    failures: list[str] = []
    if prompts.get("dsl_gbnf_sha256") != gbnf_sha:
        failures.append(f"prompts.json dsl_gbnf_sha256 mismatch: expected {gbnf_sha}, got {prompts.get('dsl_gbnf_sha256')}")
    if prompts.get("contract_version") != expected_contract:
        failures.append(f"prompts.json contract_version mismatch: expected {expected_contract}, got {prompts.get('contract_version')}")

    chat_cfg = prompts.get("chat_template", {})
    if chat_cfg.get("enable_thinking") is not False:
        failures.append("prompts.json chat_template.enable_thinking must be false")
    if chat_cfg.get("assistant_prefix") != "<think>\n\n</think>\n\n":
        failures.append(f"Unexpected prompts.json assistant_prefix: {chat_cfg.get('assistant_prefix')!r}")

    row_schema = json.loads(row_schema_path.read_text(encoding="utf-8"))
    row_validator = Draft202012Validator(row_schema)

    train_path = data_dir / "train.jsonl"
    val_path = data_dir / "val.jsonl"
    imatrix_path = data_dir / "imatrix-calib.txt"

    train_rows = load_jsonl(train_path)
    val_rows = load_jsonl(val_path)

    if len(train_rows) == 0 or len(val_rows) == 0:
        failures.append(f"Non-empty train.jsonl and val.jsonl required (got {len(train_rows)} / {len(val_rows)})")

    codec = Qwen35ChatCodec(base_model)

    # Gate 2: Chat Template Parity Check against contracts/gate2-probes.json
    probes_doc = json.loads(probes_path.read_text(encoding="utf-8"))
    mismatches: list[dict[str, str]] = []
    probes = probes_doc.get("probes", [])
    if probes_doc.get("contract_version") != expected_contract:
        mismatches.append(
            {
                "probe_id": "_contract",
                "reason": f"gate2-probes.json contract_version {probes_doc.get('contract_version')!r} != {expected_contract!r}",
            }
        )
    if len(probes) < 3:
        mismatches.append({"probe_id": "_count", "reason": f"Expected >= 3 Gate 2 probes, found {len(probes)}"})

    for probe in probes:
        pid = str(probe.get("probe_id", "unknown"))
        msgs = probe.get("messages", [])
        expected_str = probe.get("expected_rendered_prompt", "")
        rendered_str = codec.render_prompt(msgs)
        if rendered_str != expected_str:
            mismatches.append({"probe_id": pid, "reason": "Rendered prompt string mismatch vs expected_rendered_prompt"})
            continue
        rendered_ids = codec.encode_raw(rendered_str)
        expected_ids = codec.encode_raw(expected_str)
        if rendered_ids != expected_ids:
            mismatches.append({"probe_id": pid, "reason": "Encoded token ID mismatch vs expected_rendered_prompt"})
            continue
        gen_budget = TASK_A_MAX_TOKENS if probe.get("task") == "dsl" else TASK_B_MAX_TOKENS
        if len(rendered_ids) + gen_budget > max_length:
            mismatches.append(
                {
                    "probe_id": pid,
                    "reason": f"Prompt ({len(rendered_ids)}) + max_tokens ({gen_budget}) > {max_length}",
                }
            )

    chat_template_parity = {
        "passed": len(mismatches) == 0,
        "probes_tested": len(probes),
        "mismatches": mismatches,
    }
    if not chat_template_parity["passed"]:
        failures.append(f"Gate 2 chat template parity failed: {mismatches}")

    # Gate 1: Token Ledger & Loss Mask across 100% of train + val
    truncation_count = 0
    budget_overflow_count = 0
    zero_label_rows = 0
    eos_in_loss_mask_all = True
    contract_version_mismatch_count = 0
    schema_error_count = 0

    task_a_lengths: list[int] = []
    task_a_loss: list[int] = []
    task_b_lengths: list[int] = []
    task_b_loss: list[int] = []
    seen_ids: set[str] = set()

    for split_name, rows in (("train", train_rows), ("val", val_rows)):
        for idx, row in enumerate(rows):
            errs = list(row_validator.iter_errors(row))
            if errs:
                schema_error_count += 1
                if schema_error_count <= 5:
                    failures.append(f"{split_name}[{idx}] ({row.get('id')}): schema error: {errs[0].message}")

            row_id = str(row.get("id", ""))
            if row_id in seen_ids:
                failures.append(f"Duplicate row id across train/val: {row_id}")
            seen_ids.add(row_id)

            if row.get("contract_version") != expected_contract:
                contract_version_mismatch_count += 1

            task = row.get("task")
            expected_sys = prompts["tasks"][task]["system_prompt"] if task in ("dsl", "prose") else None
            if expected_sys is None or row["messages"][0]["content"] != expected_sys:
                failures.append(f"{split_name} row {row_id}: system prompt parity mismatch")
                continue

            if task == "prose" and row.get("intent") == "abstain":
                failures.append(f"{split_name} row {row_id}: prohibited abstain row in Task B")

            enc = codec.encode_training_example(row["messages"], max_length=max_length)
            if enc["truncated"]:
                truncation_count += 1
                if truncation_count <= 5:
                    failures.append(
                        f"{split_name} row {row_id}: {enc['total_tokens']} tokens > max_length={max_length}"
                    )
            if enc["assistant_tokens"] <= 0:
                zero_label_rows += 1
            if not enc["eos_in_loss_mask"]:
                eos_in_loss_mask_all = False

            max_gen = TASK_A_MAX_TOKENS if task == "dsl" else TASK_B_MAX_TOKENS
            if enc["prompt_tokens"] + max_gen > max_length:
                budget_overflow_count += 1
                if budget_overflow_count <= 5:
                    failures.append(
                        f"{split_name} row {row_id}: prompt {enc['prompt_tokens']} + max_tokens {max_gen} > {max_length}"
                    )

            if task == "dsl":
                task_a_lengths.append(enc["total_tokens"])
                task_a_loss.append(enc["assistant_tokens"])
            else:
                task_b_lengths.append(enc["total_tokens"])
                task_b_loss.append(enc["assistant_tokens"])

    task_a_stats = compute_task_stats(task_a_lengths, task_a_loss)
    task_b_stats = compute_task_stats(task_b_lengths, task_b_loss)
    if task_a_stats["row_count"] == 0:
        failures.append("Gate 1 failed: Task A subset has 0 valid rows")
    if task_b_stats["row_count"] == 0:
        failures.append("Gate 1 failed: Task B subset has 0 valid rows")

    # Active loss share across the training set (fraction of total active assistant tokens contributed by Task A vs Task B)
    total_active_loss = task_a_stats["assistant_loss_tokens"] + task_b_stats["assistant_loss_tokens"]
    task_a_global_loss_share = (
        round(task_a_stats["assistant_loss_tokens"] / total_active_loss * 100.0, 2) if total_active_loss > 0 else 0.0
    )
    task_b_global_loss_share = (
        round(task_b_stats["assistant_loss_tokens"] / total_active_loss * 100.0, 2) if total_active_loss > 0 else 0.0
    )
    loss_split_warning = task_a_global_loss_share > 65.0 or task_b_global_loss_share > 65.0

    if truncation_count > 0:
        failures.append(f"Gate 1 failed: {truncation_count} row(s) exceed max_length={max_length}")
    if budget_overflow_count > 0:
        failures.append(f"Gate 1 failed: {budget_overflow_count} row(s) exceed prompt + max_tokens <= {max_length}")
    if zero_label_rows > 0:
        failures.append(f"Gate 1 failed: {zero_label_rows} row(s) have 0 assistant loss tokens")
    if not eos_in_loss_mask_all:
        failures.append("Gate 1 failed: EOS token missing from assistant loss mask on >= 1 row")
    if contract_version_mismatch_count > 0:
        failures.append(f"Gate 1 failed: {contract_version_mismatch_count} contract_version mismatch(es)")

    imatrix_samples = 0
    imatrix_sha: str | None = None
    imatrix_exists = imatrix_path.exists()
    if imatrix_exists:
        imatrix_text = imatrix_path.read_text(encoding="utf-8")
        imatrix_samples = imatrix_text.count("<|im_start|>system\n")
        imatrix_sha = sha256_file(imatrix_path)
    # Infer the mode from the directory name when the caller did not pass one,
    # so explicit --data-dir runs still get the expected-range check.
    if mode is None and data_dir.name in IMATRIX_CALIB_RANGES:
        mode = data_dir.name
    imatrix_failure = imatrix_calib_failure(imatrix_samples, exists=imatrix_exists, mode=mode)
    if imatrix_failure is not None:
        failures.append(imatrix_failure)

    passed = len(failures) == 0

    return {
        "passed": passed,
        "contract_version": expected_contract,
        "dsl_gbnf_sha256": gbnf_sha,
        "dataset": {
            "train_rows": len(train_rows),
            "val_rows": len(val_rows),
            "imatrix_calib_samples": imatrix_samples,
            "train_sha256": sha256_file(train_path),
            "val_sha256": sha256_file(val_path),
            "imatrix_calib_sha256": imatrix_sha,
        },
        "token_ledger": {
            "passed": passed,
            "max_length": max_length,
            "truncation_count": truncation_count,
            "zero_label_rows": zero_label_rows,
            "eos_in_loss_mask_all": eos_in_loss_mask_all,
            "contract_version_mismatch_count": contract_version_mismatch_count,
            "task_a_tokens": task_a_stats,
            "task_b_tokens": task_b_stats,
            "loss_split_warning": loss_split_warning,
            "chat_template_parity": chat_template_parity,
        },
        "diagnostics": {
            "task_a_global_loss_share_pct": task_a_global_loss_share,
            "task_b_global_loss_share_pct": task_b_global_loss_share,
            "budget_overflow_count": budget_overflow_count,
            "schema_error_count": schema_error_count,
            "failures": failures,
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="PokéBreeder B04 Gate 1 (Token Ledger) & Gate 2 (Chat Template Parity)")
    parser.add_argument("--dataset", choices=("pilot", "full"), default="pilot", help="Dataset folder under artifacts/datasets/ (pilot | full, default: pilot)")
    parser.add_argument("--data-dir", type=Path, default=None, help="Explicit directory containing train.jsonl, val.jsonl, imatrix-calib.txt")
    parser.add_argument("--contracts-dir", type=Path, default=Path("contracts"), help="Path to contracts/ directory")
    parser.add_argument("--base-model", type=str, default=DEFAULT_BASE_MODEL, help="HF model repo or local path")
    parser.add_argument("--max-length", type=int, default=DEFAULT_MAX_LENGTH, help="Hard sequence ceiling (default: 768)")
    parser.add_argument("--output", type=Path, default=None, help="Optional JSON output report path")
    args = parser.parse_args()

    data_dir = args.data_dir if args.data_dir is not None else Path("artifacts/datasets") / args.dataset

    result = run_token_ledger(
        data_dir=data_dir,
        contracts_dir=args.contracts_dir,
        base_model=args.base_model,
        max_length=args.max_length,
        mode=args.dataset,
    )

    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")

    tl = result["token_ledger"]
    diag = result["diagnostics"]
    print(f"[token_ledger] contract_version={result['contract_version']} passed={result['passed']}")
    print(
        f"[token_ledger] rows: train={result['dataset']['train_rows']}, val={result['dataset']['val_rows']}, imatrix={result['dataset']['imatrix_calib_samples']}"
    )
    print(f"[token_ledger] Task A tokens: {tl['task_a_tokens']}")
    print(f"[token_ledger] Task B tokens: {tl['task_b_tokens']}")
    print(
        f"[token_ledger] Active assistant loss mix: Task A={diag['task_a_global_loss_share_pct']}% / "
        f"Task B={diag['task_b_global_loss_share_pct']}% (loss_split_warning={tl['loss_split_warning']})"
    )
    print(f"[token_ledger] Gate 2 parity: {tl['chat_template_parity']}")

    if not result["passed"]:
        for err in diag["failures"]:
            print(f"[token_ledger] FAIL: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
