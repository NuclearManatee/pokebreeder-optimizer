# QA Execution Log · B05 (Eval Harness, Go/No-Go Gates & Headless CLI)

Executed on the author's primary Desktop reference machine. Timings are wall-clock
measurements from this session; thresholds are defined in
`docs/domains/eval-and-cli.md` §3.2.

## 1. Hardware & Environment

| Item | Value |
| :--- | :--- |
| CPU | 13th Gen Intel(R) Core(TM) i7-13620H |
| RAM | 63.7 GB |
| GPU | Intel UHD (WebGPU `gen-12lp`) + NVIDIA GeForce RTX 4050 Laptop (Vulkan, 6 GB) |
| OS | Microsoft Windows 11 Pro |
| Node | v24.22.3 |
| npm | 12.0.2 |
| llama.cpp | `llama-server` 1.1.1-dev (build 13095, commit `de96f03cd`) |
| Browser | Headless Google Chrome 159 (Playwright library API) |

## 2. Frozen Contract Pins

| Pin | Value |
| :--- | :--- |
| `contract_version` | `dsl-v1-799c85c7dbf5` |
| `dsl_gbnf_sha256` | `799c85c7dbf5ca92ebb45b90886f9005baaca6d95c7fb34e661de835b64e33d6` |
| `pokedex_rl_sha256` | `0ac10b94ed2a581595ce37d974179c4ccc1763086a91bbe666768f8b2b4f352c` |
| `golden-eval.jsonl` sha256 | `36843fa041bca86f326e8ff0da9949ecebb8b557d13042f582fd5a32c5ffa9fa` |
| Training run | `train-20261210T144619Z-full` |

## 3. Baseline Suites

| Suite | Result | Duration |
| :--- | :--- | :--- |
| `npm run test -w tools/eval` | 136/136 passed | ~83 s |
| `npm run test -w apps/cli` | 28/28 passed | ~1 s |
| `npm run test -w packages/core` | 96/96 passed | ~2 s |
| `npm run etl:validate` | 28/28 passed | ~6 s |
| web worker + boundary tests | 11/11 passed | ~1 s |
| `npm run typecheck` | exit 0 | — |
| `npm run contracts:check` | exit 0 (6 schemas) | — |
| `npm run check:all` | exit 0 · 1014/1014 tests (96 files) · contracts/hygiene/licenses OK | ~104 s |

## 4. Browser `wllama v4.0` Parity Gate (QG3 / Metric #13)

Command:

```bash
node --import ./tools/synth/src/ts-resolve-hook.mjs tools/eval/wllama-parity.spec.ts
```

The gate runs the built worker bundles (`apps/web/dist/assets/*.worker-*.js`) in
headless Chrome over a same-origin static server (COOP/COEP, no restrictive CSP),
seeds `@relate/relate-wasm` OPFS from `artifacts/db/pokedex-seed-934a990f8078.json.gz`,
loads `brain_plus Q4_K_M` into real `wllama v4.0`, and compares 20 critical
Golden Eval cases against `llama-server` on the same GGUF.

| Result | Value |
| :--- | :--- |
| Cases | 20 |
| IR parity | 20/20 (1.0) |
| Solver parity failures | 0 |
| Hangs | 0 |
| ` thinking` leaks | 0 |

`gold_098` diverges only in the abstain reason bucket (`battle_stats` in `wllama`
vs `off_topic` in `llama-server`) with identical abstain intent and zero DB calls;
this was reproduced on both WebGPU and CPU and with the exact chat-template
prompt on `llama-server`, so it is deterministic backend numerics rather than a
template/tokenizer/GBNF mismatch. The human lead approved intent-level parity for
abstain on 2026-12-10; every other IR field remains strictly compared and the
policy is stamped in `artifacts/eval/wllama-parity.json`
(`abstain_reason_policy`).

## 5. 250-Case Golden Eval (QG2)

Command (from the repository root, with `.env.local` exported for the `gemma4` judge):

```bash
npm run eval:run -- --models artifacts/eval/models-config.json --promote
```

`llama-server` was spawned per model by the harness with
`LLAMA_SERVER_EXTRA_ARGS="--device Vulkan1 --n-gpu-layers 99"` (RTX 4050 via
Vulkan) so the latency gates are measured on a GPU-accelerated reference
machine; CPU-only Task A prefill was ~17 s vs ~0.4 s on Vulkan.

| Model | Quant | Status | Graph Result Equivalence | Notes |
| :--- | :--- | :--- | :--- | :--- |
| silly_brain | Q4_K_M | `BASELINE_ONLY` | 15.2% | Base `Qwen3.5-0.8B`; GBNF 27.6% |
| brain_plus | Q4_K_M | `NO_GO` | 70.4% | +55.2 pp vs Silly Brain; 7 thresholds failed |
| brain_plus | Q4_K_S | not run | — | Optional; only after Q4_K_M passes |

`brain_plus Q4_K_M` failed: GBNF 82.8% (<99%), execution 76.4% (<98%),
intent 75.6% (<96%), Graph Result Equivalence 70.4% (<88%, below the 86%
NO_GO floor), slot F1 77.3% (<93%), `[]` honesty 73.7% (<92%), abstention
precision 68.6% (<95%). It passed: spuriousness 1.9%, entity hallucination 0%,
prose faithfulness 94.9%, e2e p95 5.6 s, Task A p95 0.40 s, and the 20/20
browser parity gate. The 43 parse failures are model errors (e.g. `Rain Dish`
in the move slot), not harness bugs.

Go/No-Go outcome: `NO_GO` → `promotable_to_r2 = false`, nothing promoted.
`WAIVED_GO` is not available because the hard gates (GBNF, execution) fail;
the Plateau Stop Rule cannot apply with a single checkpoint (two fine-tuning
iterations would require B03b/B04b retraining, outside B05).

Caveat: Metric #11 is now fail-closed over the full prose set (a missing
`gemma4` verdict counts as a failure instead of shrinking the denominator), and
slot F1 is scored over all 250 cases (a parse failure is F1 = 0). Both were
hardened after the independent adversarial review; the verdict does not change.

### Human lead decision (2026-12-10)

The human lead requested a waiver ("it's good enough") after the comparison
showed Brain Plus at +55.2 pp Graph Result Equivalence over Silly Brain.
This is recorded but **cannot** produce a legal `WAIVED_GO`:
`domain-eval-and-cli.md` §3.3 makes the hard safety gates non-waivable
(GBNF ≥ 99 %, execution ≥ 98 %), and `eval-report.schema.json` rejects
`WAIVED_GO` with `gbnf_format_pass_rate < 0.99`. The checkpoint remains
`NO_GO` with `promotable_to_r2: false`, no `docs/reports/eval-report-final.json`
is promoted, and `step-b05-eval-cli` stays `done: false` until a checkpoint
passes the gates (B03b/B04b retraining).

## 6. Headless CLI (QG1)

| Check | Result |
| :--- | :--- |
| Direct `cypher` / `solve` on `data/pokedex.rl` (zero LLM) | passed (`apps/cli` suite + live run) |
| Brain loop via `--llama-url` (live `llama-server`) | passed (real GGUF: egg-bridge turn solved with prose) |
| Task A / Task B observed latency | 16.9 s / 0.5 s CPU-only; 0.39 s / 0.49 s with Vulkan offload (idle machine) |
| Stateless invariants (`temperature=0`, `cache_prompt=false`, `enable_thinking=false`, GBNF Task A only) | asserted in `llama-client.test.ts` / `brain-loop.test.ts` |
| Fresh-clone setup ceiling | documented in `README.md` + CLI help (< 2 min `llama-server`) |
