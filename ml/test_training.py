#!/usr/bin/env python3
"""
PokéBreeder B04 · Unit tests for the ml/ training pipeline (remediation cluster C10).

Covers:
- B04-H2: both LoRA branches (Unsloth and HF/PEFT) use the domain-mandated
  ``lora_dropout = 0.05`` and ``effective_dropout`` stays truthful
  (docs/domains/ml-training-gguf.md §3.2 Core Hyperparameters).
- B04-M5 (trainer half): ``git_head_sha`` fails fast when neither Git nor
  ``GIT_SHA`` is available and never emits the all-zero SHA.
- B04-L1: ``imatrix_calib_samples`` must be > 0 and inside the expected range
  for the dataset mode, or Gate 1 fails.

Run with file invocation only (no inline eval):

    python -B ml/test_training.py
"""

from __future__ import annotations

import importlib.util
import os
import re
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]


def _load_module(name: str, filename: str):
    path = REPO_ROOT / "ml" / filename
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Failed to load {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ledger = _load_module("b04_token_ledger_under_test", "01_token_ledger.py")
train = _load_module("b04_train_under_test", "02_train_lora_qat.py")


class LoraDropoutAlignment(unittest.TestCase):
    """B04-H2: both LoRA training branches use the mandated dropout."""

    def test_module_constant_matches_domain_mandate(self):
        self.assertEqual(train.LORA_DROPOUT, 0.05)

    def test_no_zero_dropout_call_site_remains(self):
        src = (REPO_ROOT / "ml" / "02_train_lora_qat.py").read_text(encoding="utf-8")
        match = re.search(r"lora_dropout\s*=\s*0\.0\b", src)
        self.assertIsNone(match, "a LoRA branch still trains with lora_dropout=0.0")

    def test_both_branches_and_stage2_use_mandated_constant(self):
        src = (REPO_ROOT / "ml" / "02_train_lora_qat.py").read_text(encoding="utf-8")
        call_sites = re.findall(r"lora_dropout\s*=\s*LORA_DROPOUT", src)
        # Unsloth branch, HF/PEFT branch, and the Stage 2 QAT adapter.
        self.assertGreaterEqual(len(call_sites), 3)

    def test_effective_dropout_is_truthful_in_both_branches(self):
        src = (REPO_ROOT / "ml" / "02_train_lora_qat.py").read_text(encoding="utf-8")
        assignments = re.findall(r"effective_dropout\s*=\s*LORA_DROPOUT", src)
        self.assertEqual(
            len(assignments), 2, "both the Unsloth and HF branches must report the real dropout"
        )
        self.assertNotIn("effective_dropout = 0.0", src)
        self.assertNotIn("effective_dropout = 0.05", src)


class GitHeadShaProvenance(unittest.TestCase):
    """B04-M5 (trainer half): provenance fail-fast, never 40 zeros."""

    def setUp(self):
        self._old_git_sha = os.environ.pop("GIT_SHA", None)

    def tearDown(self):
        if self._old_git_sha is None:
            os.environ.pop("GIT_SHA", None)
        else:
            os.environ["GIT_SHA"] = self._old_git_sha

    def test_real_repo_returns_actual_sha(self):
        sha = train.git_head_sha(REPO_ROOT)
        self.assertRegex(sha, r"^[0-9a-f]{40}$")
        self.assertNotEqual(sha, "0" * 40)

    def test_fails_fast_without_git_or_env(self):
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(RuntimeError):
                train.git_head_sha(Path(td))

    def test_git_sha_env_is_honored(self):
        os.environ["GIT_SHA"] = "b" * 40
        with tempfile.TemporaryDirectory() as td:
            self.assertEqual(train.git_head_sha(Path(td)), "b" * 40)

    def test_all_zero_git_sha_is_rejected(self):
        os.environ["GIT_SHA"] = "0" * 40
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(RuntimeError):
                train.git_head_sha(Path(td))

    def test_malformed_git_sha_is_rejected(self):
        os.environ["GIT_SHA"] = "deadbeef"
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(RuntimeError):
                train.git_head_sha(Path(td))


class ImatrixCalibValidation(unittest.TestCase):
    """B04-L1: calibration sample count must be > 0 and in range."""

    def test_missing_file_fails(self):
        self.assertIsNotNone(ledger.imatrix_calib_failure(0, exists=False, mode="pilot"))

    def test_zero_count_fails_even_without_known_mode(self):
        self.assertIsNotNone(ledger.imatrix_calib_failure(0, exists=True, mode=None))

    def test_pilot_expected_count_passes(self):
        self.assertIsNone(ledger.imatrix_calib_failure(80, exists=True, mode="pilot"))

    def test_full_expected_count_passes(self):
        self.assertIsNone(ledger.imatrix_calib_failure(250, exists=True, mode="full"))

    def test_out_of_range_counts_fail(self):
        self.assertIsNotNone(ledger.imatrix_calib_failure(10, exists=True, mode="pilot"))
        self.assertIsNotNone(ledger.imatrix_calib_failure(400, exists=True, mode="full"))

    def test_unknown_mode_only_requires_positive_count(self):
        self.assertIsNone(ledger.imatrix_calib_failure(50, exists=True, mode=None))

    def test_expected_ranges_cover_both_modes(self):
        self.assertIn("pilot", ledger.IMATRIX_CALIB_RANGES)
        self.assertIn("full", ledger.IMATRIX_CALIB_RANGES)
        pilot_lo, pilot_hi = ledger.IMATRIX_CALIB_RANGES["pilot"]
        full_lo, full_hi = ledger.IMATRIX_CALIB_RANGES["full"]
        self.assertLessEqual(pilot_lo, 80)
        self.assertGreaterEqual(pilot_hi, 80)
        self.assertLessEqual(full_lo, 250)
        self.assertGreaterEqual(full_hi, 250)


if __name__ == "__main__":
    unittest.main(verbosity=2)
