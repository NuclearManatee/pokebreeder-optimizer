# Synthetic Dataset Generation Instructions (`scripts/synth-data/`)

Launcher and verification guide for `tools/synth` (`B03a` 5% pilot and `B03b` 100% full synthetic generation).

## Prerequisites

1. **`.env.local`** at repository root containing `OLLAMA_API_KEY` (Ollama Cloud Pro key with `deepseek-v4.1-flash`, `gpt-oss:120b`, and `gemma4`).
2. **RelateDB store & contracts green:**
   ```bash
   npm run contracts:check
   npm run etl:validate
   ```
3. **Hard Prerequisite for `--cover 100` (Full dataset, `B03b`):**
   - `contracts/golden-eval.jsonl` (authored in `B05 Phase A`) **must exist on disk** before running `--cover 100`. Without it, `tools/synth` refuses full generation so 100% text disjointness and unseen-pair holdouts can be enforced.
   - `B04a` pilot dry run must be complete (`done: true`).

---

## Step-by-Step Launch Sequence

### Step 1: Test Ollama Cloud connectivity (optional smoke)
```bash
node scripts/synth-data/run-synth.mjs --cover 5 --smoke-api
```

### Step 2: Generate dataset by coverage percentage (`--cover`)

**Option A — 5% Pilot Dataset (`artifacts/datasets/pilot`, ~560 rows):**
```bash
node scripts/synth-data/run-synth.mjs --cover 5 --wait-offpeak
```

**Option B — 100% Full Dataset (`artifacts/datasets/full`, 11,200 rows — DEFAULT):**
```bash
node scripts/synth-data/run-synth.mjs --wait-offpeak
# Equivalent to: node scripts/synth-data/run-synth.mjs --cover 100 --wait-offpeak
```
> `--cover` defaults to `100` (full) when omitted. Pass `--cover 5` explicitly for pilot.

### Step 3: Verify outputs offline (Gate `QG3`)
```bash
# Verify 5% pilot outputs:
node scripts/synth-data/run-synth.mjs --cover 5 --verify-only

# Verify 100% full outputs (default):
node scripts/synth-data/run-synth.mjs --verify-only
```
Also verify pre-training token limits locally before spinning up RunPod:
```bash
python ml/01_token_ledger.py --dataset full
```

---

## Gotchas & Hard-Won Lessons (Read Before Running)

1. **Strict UTC Off-Peak Window (`Mon–Fri 11:50–18:05 UTC`):** `deepseek-v4.1-flash` calls are blocked during peak hours (including UTC+1/+2 daytime overlap). Always pass `--wait-offpeak` when launching unattended overnight runs so the script pauses cleanly and resumes right when the window opens.
2. **Automatic Checkpointing & Resume:** Progress is saved append-only to `artifacts/datasets/{pilot,full}/checkpoint.jsonl`. If interrupted (e.g., Ctrl+C, transient API failure, or hitting the off-peak cutoff), simply re-run the exact same command—completed scenario IDs are skipped automatically.
3. **Checkpoint resume is fingerprinted:** Each checkpoint entry now records `contract_version`, a `goldDslHash`, and an `attempt` counter. Entries from a different contract or seed mapping are ignored automatically, and failed seeds are retried (up to 2 attempts) on resume. Only delete `checkpoint.jsonl` when you want a clean regeneration.
4. **Concurrency Cap (`<= 3`):** `--concurrency` is hard-capped at `3` per `docs/domains/licensing-and-ip.md` to stay within Ollama Cloud rate limits and avoid 429 storms.
5. **NPM script forwarding quirk:** If calling workspace scripts directly (`npm run synth:pilot`) with flags, remember npm swallows flags unless separated by `--`: `npm run synth:pilot -w tools/synth -- --verify-only`. Calling `node scripts/synth-data/run-synth.mjs ...` avoids `--` completely.
6. **Permissive Models Only (`glm-5.*` blocked):** Only `deepseek-v4.1-flash` (~85%), `gpt-oss:120b` (~15%), and `gemma4` (judge) are permitted by `domain-licensing-and-ip`.
7. **Keep `artifacts/datasets/*` gitignored:** Never `git add` JSONL, `imatrix-calib.txt`, or `checkpoint.jsonl` files (`npm run check:hygiene` enforces this).
8. **Volume cut-line:** if API throughput stalls, a full run may freeze at `4,000–5,000` Task A + `1,600–2,000` Task B and still export with `cut_line_freeze: true` in `synth-summary.json` (`GRAPH.md` §3.2) - but only when launched with `--accept-cut-line`. `--verify-only` accepts that freeze only when the flag is present in the summary.
