# B04b RunPod operator runbook (`scripts/finetune/`)

Operate the full fine-tune from this page. You do not need to read the source.
`runpod-train.mjs` is an internal library; `cli.mjs` is the only supported entry point (`runpod-train.mjs --step all` is retired).

Windows PowerShell blocks `npm.ps1`. Use `npm.cmd` or call `node` directly.

```bash
node scripts/finetune/cli.mjs --help
node scripts/finetune/cli.mjs launch --help
npm.cmd run finetune -- --help
```

## Cloud policy

Secure Cloud / On-Demand only. Community Cloud is not attempted and is not retried.
`--cloud COMMUNITY` exits `1` with code `RUNPOD_COMMUNITY_FORBIDDEN` before any API call.
Default GPU is `NVIDIA GeForce RTX 4090`. The pod name is `pokebreeder-<dataset>`.

R2 keys are not copied onto the pod. `ml/03_export_gguf.sh` therefore skips its in-pod upload (it refuses one unless `--allow-pod-upload` is passed for debugging).
Publish happens only from your machine, after `fetch` SHA-256-checks the files in `artifacts/models/`.

## SSH host-key policy

Ephemeral pods recycle public IPs, so host keys are never trusted globally:

- Each pod gets its own `artifacts/models/runs/<pod-id>.known_hosts` (gitignored).
- `StrictHostKeyChecking=accept-new` records the key on first connect and rejects a key that changes mid-run; `UserKnownHostsFile` points at that per-pod file (never `/dev/null`).
- Pod identity (id, ip, port) is confirmed through the RunPod API before SSH.
- The file is safe to delete once the pod is terminated.

## Required env

Copy `.env.example` to `.env.local` (gitignored). `preflight` checks that these are non-empty and never prints the values.

| Variable | Required for | Notes |
| :--- | :--- | :--- |
| `RUNPOD_API_KEY` | launch, status, logs, watch, fetch, resume, teardown | docs/asset/HUMAN-SETUP.md §3 |
| `R2_ENDPOINT` | preflight, publish | S3 endpoint, no trailing path |
| `R2_BUCKET` | preflight, publish | bucket name |
| `R2_ACCESS_KEY_ID` | preflight, publish | bucket-scoped key |
| `R2_SECRET_ACCESS_KEY` | preflight, publish | bucket-scoped secret |
| `R2_STAGING_PREFIX` | publish | optional, default `staging` |
| `HF_TOKEN` | launch | optional; forwarded so the pod can pull `Qwen/Qwen3.5-0.8B` |
| `LLAMA_CPP_DIR` | setup, qualitative | optional; forwarded to the pod so Gate 3 / the qualitative probe and `ml/03_export_gguf.sh` resolve llama.cpp from the same root (default `/tmp/llama.cpp`) |

Also required on the workstation: `~/.ssh/id_ed25519` and `~/.ssh/id_ed25519.pub`, Node `>= 22`, and the dataset files:

- `artifacts/datasets/full/train.jsonl`
- `artifacts/datasets/full/val.jsonl`
- `artifacts/datasets/full/test.jsonl`
- `artifacts/datasets/full/imatrix-calib.txt`

Pilot uses the same names under `artifacts/datasets/pilot` and `--dataset pilot`.

## `tar` on the workstation (cross-platform packaging prerequisite)

`launch` → `setup` packages the pod bundle with `spawnSync('tar', ['--exclude=__pycache__', '--exclude=*.pyc', '-czf', …])` (`runpod-train.mjs`). A `tar` must be on the workstation `PATH`:

- **Windows 10 (1803+) / Windows 11:** `C:\Windows\System32\tar.exe` (bsdtar) is bundled and on `PATH` — no extra install needed; it supports `--exclude` and `-czf`.
- **Git for Windows:** GNU `tar` is on the Git Bash `PATH` (this repo's bash-based `lab:*` scripts need Git Bash anyway, so installing it covers both).
- **WSL / macOS / Linux:** stock `tar` works.

If no `tar` is found, `setup` fails with `tar packaging failed (exit …)` before the pod is created and billed. Older Windows builds without `System32\tar.exe`: install Git for Windows or enable WSL.

## Error codes

| Exit | Code | Meaning | What to do |
| ---: | :--- | :--- | :--- |
| 0 | — | Success, including "already done" | Read the last log line |
| 1 | `USER` | Bad args, or teardown without `--yes` while weights are only on the pod | Fix the command |
| 1 | `RUNPOD_COMMUNITY_FORBIDDEN` | `--cloud COMMUNITY` | Drop the flag. Secure Cloud is the only path |
| 2 | `ENV` | Missing env, SSH key, dataset, or a weight path that Git would not ignore | Fill `.env.local` / restore the dataset |
| 3 | `EXTERNAL` | RunPod, R2, or SSH failed after retries | Re-run the same command. It is safe |
| 4 | `INTERNAL` | Bug | Keep the log line and do not launch another pod |
| 10 | `POD_ACTIVE` | A pod is already up. A second launch was refused | `resume` or `teardown --pod-id <id> --yes` |
| 11 | `NOT_VERIFIED` | Publish blocked. Local SHA-256 does not match yet | `fetch`, then `publish` |
| 12 | `STATE` | Corrupt state file, or a `.part` file longer than the remote object | Do not delete the pod until you have read `status` |
| 130 | `INTERRUPTED` | Ctrl+C | The pod is still billing. `resume` or `teardown --yes` |

Logs are `timestamp LEVEL step run_id=... message`. Add `--json` for one JSON object per line (`ts`, `level`, `step`, `run_id`, `msg`). Secret values are replaced with `[REDACTED]`.

State file: `artifacts/models/runs/<run_id>.json` (gitignored, keyed by `run_id`). Active pointer: `artifacts/models/runs/active.json`.

## Copy-paste: full B04b

Do this from the repository root after `npm.cmd run contracts:check` exits `0`.

```bash
node scripts/finetune/cli.mjs dry-run --dataset full
node scripts/finetune/cli.mjs preflight --dataset full
node scripts/finetune/cli.mjs launch --dataset full --export-q4-k-s 1 --export-q3-k-m 1
node scripts/finetune/cli.mjs watch --interval 15 --timeout 28800
node scripts/finetune/cli.mjs fetch --dataset full
node scripts/finetune/cli.mjs publish --dataset full
node scripts/finetune/cli.mjs promote --dataset full
node scripts/finetune/cli.mjs status
node scripts/finetune/cli.mjs teardown
node scripts/finetune/cli.mjs status
```

`--export-q3-k-m 1` is the conditional iOS quant. Omit it (default `0`) to skip `Q3_K_M`.
`Q4_K_M` and `qwen3.5-0.8b-base.q4_k_m.gguf` are always required. `Q4_K_S` defaults on.

`launch` deploys one Secure Cloud pod, copies `ml/`, `contracts/`, `legal/`, and the dataset, and starts training detached. It returns when the job is running, not when training finishes. Then `watch`.

Ctrl+C during `watch` does **not** terminate the pod. The pod keeps billing until `teardown`.

## Live smoke (staged, budget-capped)

Run every stage before a full training run. The smoke validates the live APIs that unit tests cannot: the RunPod GraphQL deploy mutation, SSH/SCP, and R2 SigV4.

| Stage | Command | Validates | Cap |
| :--- | :--- | :--- | :--- |
| S0 local | `dry-run` then `preflight` | plan, env, dataset, contract | $0 |
| S1 deploy | `launch --dataset pilot` | GraphQL deploy, SCP bundle, detached start | 15 min / $0.50 |
| S2 observe | `status`, `logs --tail 50`, `watch --max-cost-usd 0.5` | SSH, probe, log offsets | same |
| S3 R2 | `publish` after a verified pilot `fetch` (or `verify-r2-staging.mjs`) | SigV4 PUT/HEAD | total ≤ $2 |
| S4 teardown | `teardown`, `status` | terminate, `network_volumes: 0` | always in `finally` |

Go/no-go: deploy ok, SSH ok, probe JSON ok, R2 object size matches, pod terminated, zero network volumes. Record wall time and `costPerHr × elapsed` in the run state/log. The full run uses the same caps with `--max-cost-usd 5`.

## Command reference

### `preflight`

Local checks only. No RunPod call, no charge. Safe to repeat.

```bash
node scripts/finetune/cli.mjs preflight --dataset full
```

### `launch`

Deploy Secure Cloud RTX 4090, setup, start the detached train+export. If this run already has a pod, it reattaches and does not deploy another. If any other `pokebreeder-*` pod is still listed, it exits `10`.

```bash
node scripts/finetune/cli.mjs launch --dataset full
node scripts/finetune/cli.mjs launch --help
```

### `status`

Local phase plus RunPod pods and network volumes. Does not deploy or terminate.

```bash
node scripts/finetune/cli.mjs status
node scripts/finetune/cli.mjs status --json
```

Confirm `"network_volumes": 0` after teardown. Stopped pods still cost disk. This CLI terminates; it does not Stop.

### `logs`

```bash
node scripts/finetune/cli.mjs logs --tail 80
node scripts/finetune/cli.mjs logs --from-checkpoint
```

`--from-checkpoint` continues from the saved `run.log` byte offset.

### `watch`

Poll until `training-report.json` exists on the pod, or the job dies, or `--timeout` seconds elapse (default 8 hours). `--max-cost-usd` aborts the watch (exit `3`) once `elapsed × costPerHr` reaches the cap; the pod is left running on purpose so a verified fetch is not lost.

```bash
node scripts/finetune/cli.mjs watch --interval 15 --timeout 28800 --max-cost-usd 5
```

### `fetch`

Download every exported GGUF and `training-report.json` into `artifacts/models/`. A partial file (`*.part`) resumes from its byte length. After the bytes match, the CLI checks SHA-256 and size against the report. Mismatch exits `11` and does not publish.

```bash
node scripts/finetune/cli.mjs fetch --dataset full
```

`*.gguf` stays gitignored. The CLI refuses to write a weight path that `git check-ignore` does not ignore.

### `publish`

Upload to `${R2_STAGING_PREFIX:-staging}/<report run_id>/` only after local verification. Every object (Brain Plus GGUFs, `silly_brain`, and the report itself) is uploaded with its SHA-256 as object metadata (`x-amz-meta-sha256`). A second `publish` skips an object only when the remote size **and** SHA-256 metadata both match; an equal-size object without confirming metadata is uploaded again. `manifest-staging.json` is written last, after every uploaded object passes a post-upload size + SHA-256 check, so a failed check never leaves a manifest pointing at an incomplete staging prefix. Publish also records the staged set in `artifacts/models/.manifest.json` (gitignored) for offline reproduction. Then run:

```bash
node scripts/finetune/verify-r2-staging.mjs --dataset full
```

```bash
node scripts/finetune/cli.mjs publish --dataset full
```

### `promote`

Finish the tracked B04b deliverables mechanically (full runs only):

- Copies `artifacts/models/training-report.json` byte-for-byte to the tracked `docs/reports/training-report-final.json`.
- Verifies `legal/MODIFICATIONS.md` records the promoted `run_id` and the silly-brain SHA-256 (cross-checked against the local file, `.manifest.json`, and the verified download state; conflicting sources are a hard failure).
- Reconciles the report's artifact list against the on-disk exports and `.manifest.json` so the committed report can be reproduced offline; prints the Brain Plus digest rows for the provenance table.

`run_mode` other than `full` (e.g. a pilot report) exits `12`. Dry-run with `--dry-run`.

```bash
node scripts/finetune/cli.mjs promote --dataset full
```

### `teardown`

Terminate the pod. Safe to run twice: the second run is a no-op if the pod is already gone.
If local files are not verified yet, it refuses unless you pass `--yes` (the pod may hold the only copy).

```bash
node scripts/finetune/cli.mjs teardown
node scripts/finetune/cli.mjs teardown --pod-id <id> --yes
```

### `resume`

Reattach to the existing pod and to `.part` / `run.log` offsets. Never launches a pod.

- Job still running: prints the log offset. Then `watch`.
- Report present: continues `fetch` from the `.part` offset.
- Job never started: setup + start on the same pod.
- Job died before the report: stops. `ml/02` has no mid-epoch checkpoint, so `--restart-train-on-same-pod` starts training over on the **same** pod (still no second pod).

State transitions:

| State | Probe | Command | Next |
| :--- | :--- | :--- | :--- |
| active/training | pid alive | `resume` | `watch` |
| training | pid dead, no report | `resume` | error `EXTERNAL` |
| training | pid dead, no report | `resume --restart-train-on-same-pod` | `training` (restart #n) |
| training | pid dead, report present | `resume` | `fetch` |
| fetched/published/torn_down | no live pod | `resume` | `local_only` |

`--restart-train-on-same-pod` is refused with exit `1` while the job is still alive, and with exit `12` when a report already exists (`fetch` instead). Each restart increments `run_restarts` in the state file and records the `run.log` offset at which the new attempt began.

```bash
node scripts/finetune/cli.mjs resume
node scripts/finetune/cli.mjs resume --pod-id <id>
node scripts/finetune/cli.mjs resume --restart-train-on-same-pod
```

### `dry-run`

Prints the plan and runs local preflight. No RunPod call, no R2 call, no charge.

```bash
node scripts/finetune/cli.mjs dry-run --dataset full
node scripts/finetune/cli.mjs launch --dry-run --dataset full
```

## Idempotency

| Action | Second run |
| :--- | :--- |
| `preflight` | Re-checks. Does not clear a live pod |
| `launch` | Reattaches if this run has a pod. Refuses if another pod is active |
| `fetch` | Continues each `.part` from its byte offset |
| `publish` | Skips objects whose remote size **and** SHA-256 metadata match; re-uploads anything it cannot confirm. Writes `manifest-staging.json` last |
| `promote` | Re-verifies and rewrites `docs/reports/training-report-final.json`; fails loudly on provenance drift |
| `teardown` | No-op if the pod is already terminated |
| `resume` | Reattaches. Does not deploy |

Retries: RunPod queries, R2 calls, SSH probes, and log/file downloads use exponential backoff with jitter. HTTP 401/403/404, `POD_NOT_FOUND`, and `RUNPOD_COMMUNITY_FORBIDDEN` are not retried. 429 and 5xx are retried.

The pod deploy itself is a mutation and is never auto-retried. If a deploy request fails, `launch` checks RunPod for a `pokebreeder-*` pod. If one exists, it refuses (exit `10`) and names the pod to `resume`. Re-running `launch` is always safe.

Every download is SHA-256 checked twice: against the size and hash in `training-report.json`, and against `sha256sum` on the pod. `qwen3.5-0.8b-base.q4_k_m.gguf` is not in the report, so its hash comes from the pod-side `sha256sum` only.

## What this runbook does not finish

A green `dry-run` is not a finished B04b. Still required on the real run:

- Blocking Gates 1–3 on `artifacts/datasets/full` (token ledger, training, 10/10 GBNF smoke).
- `node scripts/finetune/cli.mjs promote --dataset full` (promotes `docs/reports/training-report-final.json` and verifies the `legal/MODIFICATIONS.md` SHA-256s; fix any reported provenance drift by hand).
- `node scripts/finetune/verify-r2-staging.mjs --dataset full` against the live bucket.
- `npm.cmd run check:all` with zero tracked `.gguf` / `.safetensors` / `.dat`.
- Confirm in `status` that the pod is gone and `network_volumes` is 0.

`ml/02_train_lora_qat.py` has no resume-from-checkpoint flag. A dead job does not continue mid-epoch; `resume --restart-train-on-same-pod` starts that pod's training over (see the state table above).

## Gotchas

1. Keep the pod's preinstalled CUDA `torch`. The driver installs `ml/requirements-training.txt` under a `/tmp/keep_torch.txt` constraint. Do not `pip install` a fresh torch wheel.
2. Stage 2 TorchAO may hit the documented Stage 1 BF16 escape hatch (`stage2_qat_torchao.enabled: false`). Pass `--disable-stage2-qat` only if you intend to skip the attempt.
3. `cmake` comes from PyPI, not `apt`. Apt mirrors on RunPod hang.
4. Gate 3 uses `llama-completion`, not `llama-cli`. Pinned `llama.cpp` commit: `0a59041a37667478c8dd35f5b37ed264455372ef`.
5. Multi-line `contracts/dsl.gbnf` rules must stay parenthesized. `npm.cmd run contracts:check` rejects the bad form before launch.
6. The pod env file is written with `\n` only. The legacy driver refuses `--forward-r2`: R2 keys never reach the pod, so nothing is published before local SHA-256 verification.
7. `transformers==5.17.0` has no `warmup_ratio`. The trainer converts warmup itself. Do not edit that math from this CLI.
8. A bad host can still fail `torch.cuda.is_available()`. Setup failure terminates that pod so it does not keep billing. Run `launch` again; it will not attach a second pod beside a live one.
9. Never Stop a pod. Stopped pods still charge for disk. `teardown` calls `podTerminate`. If the CLI is killed, run `status`, then `teardown --pod-id <id> --yes`.
10. If a start prints `STALE_LOCK`, a previous trainer died without releasing `artifacts/models/run.lock`. Read `logs --tail` and `status` first; only when no trainer is alive, remove that directory by hand and re-run. The start command never reclaims a stale lock on its own, so two starts can never race.
