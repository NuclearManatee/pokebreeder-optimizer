#!/usr/bin/env bash
set -euo pipefail

# PokéBreeder B04 · Deterministic GGUF Export, Tokenizer Restore, Gate 3 Smoke & R2 Staging Upload
# Executes strictly in sequence:
#   1. Restore untouched base tokenizer files from Qwen/Qwen3.5-0.8B into merged_bf16/
#   2. Convert merged_bf16/ -> F16 GGUF via pinned llama.cpp commit
#   3. Run llama-imatrix strictly on train-derived imatrix-calib.txt
#   4. Quantize K-quants (Q4_K_M mandatory, optional Q4_K_S / conditional Q3_K_M) + silly_brain base Q4_K_M
#   5. Gate 3 10-probe deterministic llama-completion + contracts/dsl.gbnf smoke test on ALL exported GGUFs
#   6. Validate training-report.json against contracts/schemas/training-report.schema.json & upload to R2 staging

PINNED_LLAMA_CPP_COMMIT="0a59041a37667478c8dd35f5b37ed264455372ef"

DATASET="${DATASET:-pilot}"
DATA_DIR="${DATA_DIR:-}"
MERGED_DIR="${MERGED_DIR:-artifacts/models/merged_bf16}"
MODELS_DIR="${MODELS_DIR:-artifacts/models}"
CONTRACTS_DIR="${CONTRACTS_DIR:-contracts}"
BASE_MODEL="${BASE_MODEL:-Qwen/Qwen3.5-0.8B}"
LLAMA_CPP_DIR="${LLAMA_CPP_DIR:-/tmp/llama.cpp}"
EXPORT_Q4_K_S="${EXPORT_Q4_K_S:-1}"
EXPORT_Q3_K_M="${EXPORT_Q3_K_M:-0}"
# Deliberately not read from the environment: only the --allow-pod-upload CLI flag may set it.
POD_UPLOAD_CLI=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dataset|--mode)
      DATASET="$2"
      shift 2
      ;;
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --merged-dir)
      MERGED_DIR="$2"
      shift 2
      ;;
    --models-dir)
      MODELS_DIR="$2"
      shift 2
      ;;
    --export-q4-k-s)
      EXPORT_Q4_K_S="$2"
      shift 2
      ;;
    --export-q3-k-m)
      EXPORT_Q3_K_M="$2"
      shift 2
      ;;
    --allow-pod-upload)
      POD_UPLOAD_CLI=1
      shift
      ;;
    *)
      echo "[export] ERROR: Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [[ "$DATASET" != "pilot" && "$DATASET" != "full" ]]; then
  echo "[export] ERROR: --dataset must be 'pilot' or 'full' (got '$DATASET')." >&2
  exit 2
fi

if [[ -z "$DATA_DIR" ]]; then
  DATA_DIR="artifacts/datasets/${DATASET}"
fi

META_FILE="${MODELS_DIR}/train-metadata.json"
REPORT_FILE="${MODELS_DIR}/training-report.json"

# Freeze the CLI-only flag before sourcing .env.local so a stray env line cannot grant it.
readonly POD_UPLOAD_CLI
if [[ -f ".env.local" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env.local"
  set +a
fi
POD_UPLOAD_ALLOWED="$POD_UPLOAD_CLI"

# Defense in depth: R2 credentials must never reach the pod. The finetune CLI already
# strips them (podForwardEnv), and this guard refuses an in-pod upload unless a human
# explicitly opts in for debugging. The supported path is local fetch + SHA-256 verify,
# then publish from the workstation.
if [[ -n "${R2_ENDPOINT:-}" || -n "${R2_BUCKET:-}" || -n "${R2_ACCESS_KEY_ID:-}" || -n "${R2_SECRET_ACCESS_KEY:-}" ]]; then
  if [[ "$POD_UPLOAD_ALLOWED" != "1" ]]; then
    echo "[export] ERROR: Refusing in-pod R2 upload (--allow-pod-upload not set)." >&2
    echo "[export] Publish from the workstation: node scripts/finetune/cli.mjs fetch && node scripts/finetune/cli.mjs publish" >&2
    exit 2
  fi
  echo "[export] WARNING: --allow-pod-upload is set; uploading to R2 from the pod is a debug-only path." >&2
fi

if [[ ! -f "$META_FILE" ]]; then
  echo "[export] ERROR: Missing $META_FILE (run ml/02_train_lora_qat.py first)." >&2
  exit 1
fi

CONTRACT_VERSION=$(python3 -c "import json; print(json.load(open('${CONTRACTS_DIR}/prompts.json'))['contract_version'])")
IMATRIX_CALIB="${DATA_DIR}/imatrix-calib.txt"
if [[ ! -f "$IMATRIX_CALIB" ]]; then
  echo "[export] ERROR: Missing train-only calibration file: $IMATRIX_CALIB" >&2
  exit 1
fi

# Ensure pinned llama.cpp commit & binaries exist
echo "[export] Preparing pinned llama.cpp ${PINNED_LLAMA_CPP_COMMIT} ..."
if [[ ! -d "$LLAMA_CPP_DIR/.git" ]]; then
  git clone --filter=blob:none https://github.com/ggml-org/llama.cpp.git "$LLAMA_CPP_DIR"
fi
git -C "$LLAMA_CPP_DIR" fetch --depth 1 origin "$PINNED_LLAMA_CPP_COMMIT" || true
git -C "$LLAMA_CPP_DIR" checkout "$PINNED_LLAMA_CPP_COMMIT"

ACTUAL_LLAMA_COMMIT=$(git -C "$LLAMA_CPP_DIR" rev-parse HEAD)
echo "[export] Using pinned llama.cpp commit: $ACTUAL_LLAMA_COMMIT"

if [[ ! -x "$LLAMA_CPP_DIR/build/bin/llama-quantize" ]] || [[ ! -x "$LLAMA_CPP_DIR/build/bin/llama-imatrix" ]] || [[ ! -x "$LLAMA_CPP_DIR/build/bin/llama-completion" ]]; then
  if ! command -v cmake >/dev/null 2>&1; then
    echo "[export] ERROR: cmake not found. Install it first (e.g., pip install cmake)." >&2
    exit 1
  fi
  cmake -B "$LLAMA_CPP_DIR/build" -S "$LLAMA_CPP_DIR" -DLLAMA_CURL=OFF
  cmake --build "$LLAMA_CPP_DIR/build" --config Release -j"$(nproc)" --target llama-quantize llama-imatrix llama-completion
fi
echo "[export] llama.cpp binaries ready."

LLAMA_QUANTIZE="$LLAMA_CPP_DIR/build/bin/llama-quantize"
LLAMA_IMATRIX="$LLAMA_CPP_DIR/build/bin/llama-imatrix"
LLAMA_COMPLETION="$LLAMA_CPP_DIR/build/bin/llama-completion"
CONVERT_PY="$LLAMA_CPP_DIR/convert_hf_to_gguf.py"

# 1. Untouched Tokenizer Restoration (Mandatory)
echo "[export] PHASE 1/6 · Restoring untouched base tokenizer"
BASE_SNAPSHOT=$(python3 - <<PY
from huggingface_hub import snapshot_download
print(snapshot_download("${BASE_MODEL}"))
PY
)
echo "[export] Restoring untouched base tokenizer files from $BASE_SNAPSHOT -> $MERGED_DIR"
for f in tokenizer.json tokenizer_config.json vocab.json merges.txt special_tokens_map.json chat_template.jinja; do
  if [[ -f "${BASE_SNAPSHOT}/${f}" ]]; then
    cp -f "${BASE_SNAPSHOT}/${f}" "${MERGED_DIR}/${f}"
  fi
done

# 2. F16 GGUF conversion (Brain Plus + Silly Brain base snapshot)
echo "[export] PHASE 2/6 · F16 GGUF conversion"
F16_GGUF="${MODELS_DIR}/pokebreeder-qwen3.5-0.8b.f16.gguf"
BASE_F16_GGUF="${MODELS_DIR}/qwen3.5-0.8b-base.f16.gguf"
SILLY_GGUF="${MODELS_DIR}/qwen3.5-0.8b-base.q4_k_m.gguf"

python3 "$CONVERT_PY" "$MERGED_DIR" --outtype f16 --outfile "$F16_GGUF"
python3 "$CONVERT_PY" "$BASE_SNAPSHOT" --outtype f16 --outfile "$BASE_F16_GGUF"

# 3. Domain imatrix calibration strictly from train-derived imatrix-calib.txt
echo "[export] PHASE 3/6 · Domain imatrix calibration (train-only)"
IMATRIX_DAT="${MODELS_DIR}/imatrix.dat"
CALIB_CHUNKS=$(python3 -c "from pathlib import Path; n = Path('${IMATRIX_CALIB}').read_text(encoding='utf-8').count('<|im_start|>system\n'); print(max(1, min(250, n)))")
"$LLAMA_IMATRIX" -m "$F16_GGUF" -f "$IMATRIX_CALIB" -o "$IMATRIX_DAT" --chunks "$CALIB_CHUNKS" -ngl 99
IMATRIX_SHA=$(sha256sum "$IMATRIX_DAT" | awk '{print $1}')

# 4. K-quantization (no IQ* quants allowed)
echo "[export] PHASE 4/6 · K-quantization (Q4_K_M mandatory)"
Q4KM_FILE="pokebreeder-qwen3.5-0.8b-${CONTRACT_VERSION}.q4_k_m.gguf"
"$LLAMA_QUANTIZE" --imatrix "$IMATRIX_DAT" "$F16_GGUF" "${MODELS_DIR}/${Q4KM_FILE}" Q4_K_M

QUANTS_EXPORTED=("Q4_K_M:${Q4KM_FILE}")
if [[ "$EXPORT_Q4_K_S" == "1" ]]; then
  Q4KS_FILE="pokebreeder-qwen3.5-0.8b-${CONTRACT_VERSION}.q4_k_s.gguf"
  "$LLAMA_QUANTIZE" --imatrix "$IMATRIX_DAT" "$F16_GGUF" "${MODELS_DIR}/${Q4KS_FILE}" Q4_K_S
  QUANTS_EXPORTED+=("Q4_K_S:${Q4KS_FILE}")
fi
if [[ "$EXPORT_Q3_K_M" == "1" ]]; then
  Q3KM_FILE="pokebreeder-qwen3.5-0.8b-${CONTRACT_VERSION}.q3_k_m.gguf"
  "$LLAMA_QUANTIZE" --imatrix "$IMATRIX_DAT" "$F16_GGUF" "${MODELS_DIR}/${Q3KM_FILE}" Q3_K_M
  QUANTS_EXPORTED+=("Q3_K_M:${Q3KM_FILE}")
fi

# Export matched silly_brain base Q4_K_M from same pinned llama.cpp commit
"$LLAMA_QUANTIZE" "$BASE_F16_GGUF" "$SILLY_GGUF" Q4_K_M

# 5. Gate 3 Post-Export Smoke Test (10 deterministic probes per GGUF including silly_brain)
# Runs via Python wrapper invoking llama-completion with real contracts/dsl.gbnf, temp=0, KV q8_0, no cache
echo "[export] PHASE 5/6 · Gate 3 post-export smoke test"
SMOKE_JSON="${MODELS_DIR}/smoke-results.json"
python3 - <<PY
import json, subprocess, hashlib
from pathlib import Path

contracts = Path("${CONTRACTS_DIR}")
prompts = json.loads((contracts / "prompts.json").read_text(encoding="utf-8"))
gbnf_path = contracts / "dsl.gbnf"
sys_dsl = prompts["tasks"]["dsl"]["system_prompt"]
sys_prose = prompts["tasks"]["prose"]["system_prompt"]

def frame_chatml(sys_prompt: str, user_prompt: str) -> str:
    return (
        f"<|im_start|>system\n{sys_prompt}<|im_end|>\n"
        f"<|im_start|>user\n{user_prompt}<|im_end|>\n"
        f"<|im_start|>assistant\n<think>\n\n</think>\n\n"
    )

probes = [
    ("task_a_direct", "dsl", "How do I breed Dragon Dance onto Squirtle?"),
    ("task_a_negation", "dsl", "How do I get Fake Out on Pichu without trade evolutions or Ditto?"),
    ("task_a_mirror_herb", "dsl", "Can Charmander learn Belly Drum using Mirror Herb picnic?"),
    ("task_a_impossible", "dsl", "How do I evolve Ditto into another Pokemon?"),
    ("task_a_evo", "dsl", "How does Bisharp evolve into Kingambit?"),
    ("task_a_bridge", "dsl", "Which Pokemon bridges the Monster and Water 1 egg groups?"),
    ("task_a_near_abstain", "dsl", "What EV spread and 5IV Destiny Knot setup should Dragonite run in VGC?"),
    ("task_a_hard_abstain", "dsl", "What is the price of a Scarlet & Violet booster box?"),
    ("task_b_ok", "prose", "How do I breed Dragon Dance onto Squirtle?\n\n<SOLVER_RESULT nonce=\"a1b2c3\">\nINTENT: breeding_plan\nSTATUS: ok\nTOTAL_SOLUTIONS: 14 (showing best 1; remaining 13 available in Eyes)\nACTIVE_CONSTRAINTS: allow_mirror_herb=false, allow_ditto=true, forbid_trade=false, forbid_evo_items=false\nBEST_OPTION [1-hop, level-up]:\n  STEP 1 (Donor): Male Horsea (learns Dragon Dance at lv 30)\n  STEP 2 (Final Breed): Male Horsea + Female Squirtle [Egg Group: Water 1] -> Egg: Squirtle (Dragon Dance)\nNOTES:\n  - Hatch time: ~5,120 steps (~2,560 steps with a Flame Body / Magma Armor / Steam Engine Pokémon in party).\n</SOLVER_RESULT>"),
    ("task_b_empty", "prose", "How can I evolve Ditto?\n\n<SOLVER_RESULT nonce=\"d4e5f6\">\nINTENT: evolution_path\nSTATUS: empty\nTOTAL_SOLUTIONS: 0 (showing 0)\nACTIVE_CONSTRAINTS: forbid_trade=false, forbid_evo_items=false\nEMPTY_REASON: Ditto does not evolve in Scarlet & Violet.\n</SOLVER_RESULT>"),
]

llama_completion = "${LLAMA_COMPLETION}"
quants_spec = "${QUANTS_EXPORTED[*]}".split()
models_dir = Path("${MODELS_DIR}")

def run_smoke_for_gguf(gguf_path: Path, quant_label: str) -> dict:
    gbnf_rejections = 0
    hangs_or_loops = 0
    think_tag_leaks = 0
    utf8_errors = 0

    for pid, task, user_text in probes:
        prompt = frame_chatml(sys_dsl if task == "dsl" else sys_prose, user_text)
        cmd = [
            llama_completion,
            "-m", str(gguf_path),
            "-p", prompt,
            "--no-display-prompt",
            "--no-conversation",
            "-n", "96" if task == "dsl" else "160",
            "--temp", "0",
            "--top-p", "1.0",
            "--repeat-penalty", "1.0" if task == "dsl" else "1.05",
            "-ctk", "q8_0",
            "-ctv", "q8_0",
            "-c", "768",
        ]
        if task == "dsl":
            cmd.extend(["--grammar-file", str(gbnf_path)])
        try:
            proc = subprocess.run(cmd, capture_output=True, timeout=60)
            try:
                out = proc.stdout.decode("utf-8")
            except UnicodeDecodeError:
                utf8_errors += 1
                out = ""
            if proc.returncode != 0:
                if task == "dsl":
                    gbnf_rejections += 1
                else:
                    hangs_or_loops += 1
            if "<think" in out.lower() or "</think" in out.lower():
                think_tag_leaks += 1
            if task == "dsl" and not out.strip().startswith("intent: "):
                gbnf_rejections += 1
        except subprocess.TimeoutExpired:
            hangs_or_loops += 1

    passed = (gbnf_rejections == 0 and hangs_or_loops == 0 and think_tag_leaks == 0 and utf8_errors == 0)
    return {
        "quant": quant_label,
        "passed": passed,
        "total_queries": len(probes),
        "gbnf_rejections": gbnf_rejections,
        "hangs_or_loops": hangs_or_loops,
        "think_tag_leaks": think_tag_leaks,
        "utf8_errors": utf8_errors,
    }

results_by_quant = []
artifacts = []
for entry in quants_spec:
    q, fname = entry.split(":", 1)
    p = models_dir / fname
    res = run_smoke_for_gguf(p, q)
    results_by_quant.append(res)
    artifacts.append({
        "quant": q,
        "filename": fname,
        "size_bytes": p.stat().st_size,
        "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
    })

# Also smoke-test silly_brain base GGUF
silly_res = run_smoke_for_gguf(Path("${SILLY_GGUF}"), "Q4_K_M")
all_passed = all(r["passed"] for r in results_by_quant) and silly_res["passed"]

Path("${SMOKE_JSON}").write_text(
    json.dumps({
        "passed": all_passed,
        "queries_per_artifact": len(probes),
        "results_by_quant": results_by_quant,
        "silly_brain_smoke": silly_res,
        "artifacts": artifacts,
    }, indent=2) + "\n",
    encoding="utf-8",
)
if not all_passed:
    raise SystemExit("[export] Gate 3 smoke test FAILED!")
print("[export] Gate 3 smoke test PASSED on all brain_plus + silly_brain GGUFs.")
PY

# 6. Assemble and schema-validate artifacts/models/training-report.json
echo "[export] PHASE 6/6 · Assemble/validate training-report.json"
python3 - <<PY
import json
from pathlib import Path
from jsonschema import validate

meta = json.loads(Path("${META_FILE}").read_text(encoding="utf-8"))
smoke = json.loads(Path("${SMOKE_JSON}").read_text(encoding="utf-8"))
schema = json.loads(Path("${CONTRACTS_DIR}/schemas/training-report.schema.json").read_text(encoding="utf-8"))

meta["environment"]["llama_cpp_commit"] = "${ACTUAL_LLAMA_COMMIT}"
nan_or_inf = meta.pop("nan_or_inf_tensors")
meta["merge_and_export"] = {
    "nan_or_inf_tensors": nan_or_inf,
    "tokenizer_restored_from_base": True,
    "imatrix_used": True,
    "imatrix_sha256": "${IMATRIX_SHA}",
}
meta["smoke_test"] = {
    "passed": smoke["passed"],
    "queries_per_artifact": smoke["queries_per_artifact"],
    "results_by_quant": smoke["results_by_quant"],
}
meta["artifacts"] = smoke["artifacts"]

validate(instance=meta, schema=schema)
Path("${REPORT_FILE}").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
print("[export] Validated training-report.json against contracts/schemas/training-report.schema.json")
PY

# Upload to Cloudflare R2 staging prefix only when --allow-pod-upload and credentials are configured
if [[ "$POD_UPLOAD_ALLOWED" == "1" && -n "${R2_ENDPOINT:-}" && -n "${R2_BUCKET:-}" && -n "${R2_ACCESS_KEY_ID:-}" && -n "${R2_SECRET_ACCESS_KEY:-}" ]]; then
  python3 - <<PY
import json, os
from pathlib import Path
import boto3

def sha256_file(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

report = json.loads(Path("${REPORT_FILE}").read_text(encoding="utf-8"))
run_id = report["run_id"]
prefix = (os.environ.get("R2_STAGING_PREFIX") or "staging").strip().strip("/")
s3 = boto3.client(
    "s3",
    endpoint_url=os.environ["R2_ENDPOINT"].strip(),
    aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"].strip(),
    aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"].strip(),
)
bucket = os.environ["R2_BUCKET"].strip()
models_dir = Path("${MODELS_DIR}")

for art in report["artifacts"]:
    p = models_dir / art["filename"]
    key = f"{prefix}/{run_id}/{art['filename']}"
    print(f"[export] Uploading {p} -> s3://{bucket}/{key}")
    s3.upload_file(str(p), bucket, key, ExtraArgs={"CacheControl": "public, max-age=31536000, immutable"})

silly_path = Path("${SILLY_GGUF}")
silly_key = f"{prefix}/{run_id}/{silly_path.name}"
print(f"[export] Uploading {silly_path} -> s3://{bucket}/{silly_key}")
s3.upload_file(str(silly_path), bucket, silly_key, ExtraArgs={"CacheControl": "public, max-age=31536000, immutable"})

rep_key = f"{prefix}/{run_id}/training-report.json"
s3.upload_file("${REPORT_FILE}", bucket, rep_key, ExtraArgs={"ContentType": "application/json", "CacheControl": "public, max-age=60"})

staging_manifest = {
    "run_id": run_id,
    "contract_version": report["contract_version"],
    "artifacts": report["artifacts"],
    "silly_brain": silly_path.name,
    "silly_brain_sha256": sha256_file(silly_path),
    "silly_brain_size_bytes": silly_path.stat().st_size,
    "training_report_key": rep_key,
}
s3.put_object(
    Bucket=bucket,
    Key=f"{prefix}/manifest-staging.json",
    Body=(json.dumps(staging_manifest, indent=2) + "\n").encode("utf-8"),
    ContentType="application/json",
    CacheControl="public, max-age=60",
)
print(f"[export] Uploaded staging manifest -> s3://{bucket}/{prefix}/manifest-staging.json")
PY
else
  echo "[export] Skipping R2 staging upload (pass --allow-pod-upload and set R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY; the supported path is local fetch + publish)."
fi

echo "[export] SUCCESS. Reminder: TERMINATE (never Stop) the RunPod instance immediately to avoid idle billing."
