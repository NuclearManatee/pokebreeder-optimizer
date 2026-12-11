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
showed Smart Brain at +55.2 pp Graph Result Equivalence over Silly Brain.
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

---

# QA Execution Log · B07b (Atomic Cloudflare R2 Promotion & Production Header Audit)

Executed 2026-12-10. Deliverables: `scripts/r2-publish.mjs` + `scripts/r2-publish.test.mjs` (D1),
`scripts/verify-headers.mjs` live production audit mode (D2). The SigV4 S3 client
(`scripts/finetune/r2.mjs`) was extended with an `extraHeaders` passthrough for
`If-Match` / `If-None-Match` conditional writes.

## 1. Pre-Flight (I1–I8)

| ID | Check | Verdict |
| :--- | :--- | :--- |
| `I1` | `domain-infra-wasm-r2` §§2, 3.2–3.3 read (manifest schema, staging prefix, rollback, header policy) | PASS |
| `I2` | `npm run contracts:check` exit 0; `contract_version = dsl-v1-799c85c7dbf5`, `dsl_gbnf_sha256 = 799c85c7dbf5ca92ebb45b90886f9005baaca6d95c7fb34e661de835b64e33d6` | PASS |
| `I3` | `THIRD_PARTY_NOTICES.md`, `legal/LICENSE-APACHE-2.0.txt`, `legal/MODIFICATIONS.md` present and tracked | PASS |
| `I4` | `artifacts/db/pokedex-seed-934a990f8078.json.gz` exists; `npm run etl:validate` 28/28; seed SHA-256 `934a990f8078289943bb7b546d0b7adce1abe03ac81af1eb9e6d3dc447785bd6` | PASS |
| `I5` | `docs/reports/training-report-final.json` matches contract pins; run `train-20261210T144619Z-full`; artifacts Q4_K_M + Q4_K_S | PASS |
| `I6` | `docs/reports/eval-report-final.json` **absent**; B05 checkpoint currently `NO_GO` / `promotable_to_r2: false` (hard safety gates failing; requested waiver cannot legally apply per `domain-eval-and-cli` §3.3) | **BLOCKED** |
| `I7` | B07a1 + B07a2 `done: true`; production Netlify URL supplied at audit time (not stored in repo) | PASS |
| `I8` | `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` set in `.env.local` (bucket-scoped; values never printed); **`VITE_R2_PUBLIC_URL` is present but EMPTY** — the R2 Custom Domain public URL (HUMAN-SETUP §4b) must be filled by the human before any publish. Publisher fails closed with `ENV` exit 2 and zero network calls (live-verified) | **PARTIAL** |

## 2. QG1 · Negative Promotion & Contract Gate

`npx vitest run scripts/r2-publish.test.mjs` → **51/51 passed**, zero unhandled
errors, fully offline (validated ordered fake-fetch queue asserting method+key
per call, fixed clock, injected git SHA).

Covered rejection paths (exit code 1, zero manifest writes): non-promotable eval;
`NO_GO` with `promotable_to_r2: true`; `contract_version` / `dsl_gbnf_sha256`
mismatch vs reports, prompts.json, and recomputed GBNF hash; legal URL 404/500;
`WAIVED_GO` without `human_waiver` / empty reason / hard-safety failures
(GBNF < 0.99, hallucination > 0.02, parity hangs); browser-parity defense for `GO`;
`Q3_K_M` promotable without `ios_device_qa_verified` (schema `allOf`); local
artifact sha/size mismatch vs eval/training reports; `training_run_id` lineage
mismatch; `golden_set.sha256` / `pokedex_rl_sha256` staleness; missing env
(`ENV`, exit 2, zero fetches); non-monotonic `manifest_version`; archive
collision; root `PUT` 412 (concurrent modification); retry-budget exhaustion on
the root `PUT` (new-version archive never emitted); missing seed; built manifest
schema violation before the first `PUT`; missing eval-report file.

Covered invariants: upload→HEAD-verify→legal-URL→public-range/CORP→
archive-old-root→root-manifest→archive-new-version ordering (root
`manifest.json` is the last write to the live key; verbatim old-root bytes at
`manifests/<old>.json`; `If-Match` on the root `PUT`, `If-None-Match: *` on
create-guards and write-once archives; sha metadata on every archive PUT with a
GET byte-compare fallback for legacy metadata-less archives); cache-control
(`max-age=60` root, immutable assets, `3600` legal); public R2 Custom Domain
range gate (206 + `Accept-Ranges` + `ETag` + `Content-Range` total ==
sizeBytes + `CORP: cross-origin`) before the root manifest goes live
(`domain-dsl-and-contracts` §3.1 r2-publish row); report `git_sha` provenance
vs HEAD; hard-safety gates (GBNF ≥ 0.99, hallucination ≤ 0.02, browser parity
executed/passed/hangs=0) re-asserted for EVERY promotable status, waiver fields
for `WAIVED_GO`; `--with-audio` upload + `VITE_ENABLE_WASM_AUDIO=false`
audio:null (ignored flag warned) + audio carry-forward without re-upload;
`--dry-run` zero mutating calls (publish and rollback); rollback re-validates
schema + contract pins + requested-version match + HEAD-verifies every
referenced object and never reads the eval/training reports; secrets never
appear in errors or recorded calls (header values recorded in the assertion).

## 2a. Adversarial Review Round (L2 subagent, pre-closure)

The independent review reported 22 findings; resolutions:
- **BLOCKER (archive sha metadata):** archive PUTs now carry
  `x-amz-meta-sha256` and existence checks fall back to a full GET
  byte-comparison (tested: N24 mismatch, H9 legacy metadata-less identical).
- **Root PUT concurrency:** missing ETag on a 200 root read refuses the
  overwrite (N29); absent root PUTs use `If-None-Match: *`; conditional-PUT 412
  after a committed retry is tolerated via HEAD byte-verify.
- **Public range/CORP gate added before root promotion** (was only in
  verify-headers): covered by queue order + dedicated responses in every
  publish plan.
- **Schema validation now also runs after the audio policy mutates the
  manifest** (pre- and post-mutation).
- **Hard-safety gates for every promotable status** (was WAIVED_GO-only),
  tested by N30.
- **Idempotent resume:** a crashed run that left the root updated with identical
  bytes completes the pending new-version archive on re-run instead of
  deadlocking on the monotonicity gate.
- **Provenance:** eval-report `git_sha` must be HEAD or an ancestor of HEAD.
  Training-report `git_sha` may be an ancestor of HEAD only with an explicit
  `--provenance-waiver "<reason>"` (the training code changed after the run);
  a non-ancestor SHA is refused. Dirty tree warns (does not block — tree contains
  unrelated in-flight B05/B09 work).
- **Test honesty:** fake fetch now asserts method+key per call; "zero PUTs"
  negatives assert zero immutable uploads; SEC-1 records full header values;
  O-003 asserts the exact 5-attempt retry budget; N26/N29 assert no successful
  manifest write.
- **verify-headers:** exact `max-age=60` directive match, https checks on the
  production URL + `VITE_R2_PUBLIC_URL` + asset/legal URL base containment,
  live-audit failures contained as errors (no crash bypassing the FAILED line).
- **Not adopted (with reason):** moving the new-version archive before the root
  PUT would archive an unpromoted candidate as a rollback target and contradicts
  the user-adjudicated archive scheme; the crash window is covered by the
  idempotent resume path. Renaming `verify-headers.mjs` to the step-spec's
  `verify-deploy-headers.mjs` was adjudicated by the operator (extend the
  existing wired script; `npm run verify:headers` is the registered command).

## 3. QG3 · Global Repo & License Compliance Gate

| Command | Result |
| :--- | :--- |
| `npm run typecheck` | exit 0 |
| `npm run test` | 1106/1106 passed (99 files), 0 unhandled errors |
| `npm run contracts:check` | exit 0 (6 schemas) |
| `npm run check:hygiene` | OK (377 files) |
| `npm run check:licenses` | OK (44 production packages) |
| `npm run check:all` | **exit 0** |

## 4. QG2 · Atomic R2 Promotion & Live Header Parity Gate — **BLOCKED on I6** (I8 resolved 2026-12-10)

The real promotion (`npm run r2:publish`), archive check, rollback rehearsal, and
live `npm run verify:headers -- <prod-netlify-url>` audit are intentionally NOT
executed yet: the current B05 checkpoint is `NO_GO` (see §5 for the human-directed
amendment that re-legalizes promotion once the amended report is emitted), and
`VITE_R2_PUBLIC_URL` was empty until 2026-12-10 (now filled by the human lead —
the publisher's ENV gate passes, verified live). QG2 executes after step (1) of
§5 completes and the promotion run happens.

## 5. Gate Amendment · HACKATHON_GO (2026-12-10, human-directed)

The human lead directed a formal amendment: publish a checkpoint that is
**undercompliant to the original Go/No-Go gates** for the hackathon deadline,
with the deficits permanently recorded and mandatory UI disclaimers. The
threshold numbers themselves are unchanged; the release is contract-legalized
instead of quietly forced:

- `contracts/schemas/eval-report.schema.json`: new gate status `HACKATHON_GO`
  with `allOf` enforcement — `human_waiver: true`, non-empty `waiver_reason`,
  `promotable_to_r2: true`, **non-empty `failed_thresholds[]`** (deficits can
  never be hidden), and `notes` >= 20 chars documenting the accepted deficits.
- `domain-eval-and-cli.md` §1 inv 4, §2.3, §3.3: `HACKATHON_GO` defined as a
  verdict distinct from `WAIVED_GO` (which still requires all hard gates green
  and remains untouched). Compensating controls: UI model-load disclaimers
  (copy SSOT `apps/web/src/config/branding.ts`: Silly Brain "may hallucinate";
  Brain Plus "better than Silly Brain, but replies may still be incorrect",
  wired by B09b) + README AI/transparency disclosure (B13) + this log.
- `tools/eval`: new `--hackathon-go "<reason>"` flag (`report-builder.ts`
  `HACKATHON_GO` branch: Q4_K_M only, must beat Silly Brain, non-empty
  failures); `--promote` keys off `promotable_to_r2` and now emits the final
  report for it. No pre-existing test assertion was weakened (report-builder
  suite green).
- `scripts/r2-publish.mjs`: accepts `HACKATHON_GO` and re-asserts the same
  invariants; logs the recorded-deficit count at publish time. Tests: H10
  (green release), N31/N32 (schema rejections: missing waiver, empty deficit
  list). Publisher suite 54/54.
- Verification: `npm run contracts:check` exit 0; `npm run test` 1109/1109;
  `npm run check:all` exit 0.

Remaining path to QG2: (1) B05 re-run emitting
`docs/reports/eval-report-final.json` with `HACKATHON_GO` and the exact failed
thresholds from the B05 qa-log verdict, (2) `npm run r2:publish`, (3) archive
check + `--rollback` rehearsal, (4) live `npm run verify:headers --
<prod-netlify-url>` (Netlify production URL being set up by the human lead).

Process note: `scripts/finetune/r2.mjs` (+ test), `scripts/verify-headers.mjs`,
`scripts/r2-publish.mjs` and `scripts/r2-publish.test.mjs` are currently
untracked working-tree files alongside ~135 other in-flight modifications
(B05/B09). They must be committed before B07b closes; committing requires the
human owner's go-ahead.

Freeze-provenance reconciliation (2026-12-11): the amendment edited
`contracts/schemas/eval-report.schema.json` inside commit `d919ab2` without a
`contract_version` bump. On audit this read as a Contract Freeze Protection
violation (`docs/AGENTS.md` §4). Resolution recorded by the human lead:
`contract_version` stays `dsl-v1-799c85c7dbf5` because the versioned pins —
`contracts/dsl.gbnf` (SHA `799c85c7…e33d6`) and `contracts/prompts.json` — are
byte-identical before and after the amendment; the schema change extends only
the eval-report envelope's verdict vocabulary. The amendment is now documented
in-band via the schema's `$comment` amendment record (this file, §5 above) so
the provenance is machine-readable alongside the artifacts it governs. Any
future edit to `dsl.gbnf` or `prompts.json` still requires the full
`dsl_gbnf_sha256` + `contract_version` bump ceremony.

---

# QA Execution Log · B12 (Cross-Device Physical QA & Release Gate)

Executed 2026-12-11 (human-operated, agent-assisted audit).
- Production URL: `https://pokebreeder-optimizer.cremaschi.dev/`
- R2 Custom Domain: `https://pokerbreeder.r2.cremaschi.dev` (misspelled alias in service at QA time; the human lead adopted the correct spelling `https://pokebreeder.r2.cremaschi.dev` on 2026-12-11 via a Cloudflare domain alias — `.env.local` publish config updated accordingly. Until the alias is live, the published manifest's attribution URLs continue to use the misspelled alias and remain functional.)
- Live manifest: `rel-20261211T074050Z-57e9cec` (`contract_version dsl-v1-799c85c7dbf5`)
- Author's reference machine (timings baseline): i7-13620H / 63.7 GB RAM / RTX 4050 (Vulkan) / Windows 11 Pro — same hardware as §1 above.

## 1. Pre-Flight (I1–I7)

| ID | Check | Verdict | Evidence |
| :--- | :--- | :--- | :--- |
| `I1` | `domain-infra-wasm-r2` §§2–4 read; FULL/CONSERVATIVE/SAFE_GUARD + `?diag=1` telemetry confirmed in code | PASS | Watchdog `WEBGPU_WATCHDOG_MS=15_000`/min `12_000` (`webgpuGuard.ts`), lock `pokebreeder-storage` (`storageGuard.ts`), seed marker `pokedex.seed_hash` (`opfsStreamer.ts`), DiagHarness fields + `?diag=1`/`?q3_preview=1`/`?force_seed_mismatch=1`/`?safeguard=1` params verified in source |
| `I2` | `domain-eval-and-cli` §§1, 3.2–3.3 read; `< 5 min` fresh-clone CLI + `ios_device_qa_verified` unlock rules | PASS | Spec drift recorded below (§2 Deviations): `solve --ir` / default-`repl` (domain §2.5) not implemented in `apps/cli` |
| `I3` | `ui-decoupling` §3, `ui-design-system` §§2.3, 3.3–3.4, `domain-audio-voice-ears` §4 read; conditional QA-09 | PASS | `.env.local`: `VITE_ENABLE_PHASE3_VOICE=false`, `VITE_ENABLE_PHASE3_EARS=false` → **QA-09 = N/A (Phase 3 cut, B10/B11 not started)** |
| `I4` | `eval-report-final.json` promotable + wllama parity | PASS | `brain_plus Q4_K_M`: `HACKATHON_GO`, `promotable_to_r2: true`, `browser_wllama_parity {executed: true, passed: true, cases_tested: 20, ir_parity_rate: 1, hangs: 0}`. **No `Q3_K_M` artifact exists** (never trained in `train-20261210T144619Z-full`) → `q3_k_m` stays `null` in R2 manifest regardless of QA-05 outcome; `ios_device_qa_verified` remains `false` |
| `I5` | `npm run verify:headers -- https://pokebreeder-optimizer.cremaschi.dev/` exit 0; real seed + GGUF SHA-256s | PASS | Exit 0 (COOP/COEP/CSP consistent; 3 binary assets + 3 legal URLs live-audited). Served seed byte-hash `934a990f8078289943bb7b546d0b7adce1abe03ac81af1eb9e6d3dc447785bd6` == manifest == tracked pin. Manifest↔report GGUF SHAs cross-checked: `brain_plus Q4_K_M 0f2b43f9…ed7fa`, `silly_brain Q4_K_M e23f65fc…04e27`. Byte-level GGUF hash re-confirmation happens in QA-01 execution (browser streaming SHA-256 via `hash-wasm` + DiagHarness telemetry) |
| `I6` | B08b + B09b complete; Phase 3 frozen | **PASS by human override + logged waiver** | `step-b08b` carried a written blocker note (QG3 `npm run lab:test` lane never executed against the real seed) and `step-b09b` lacked the D4 Chrome Desktop budget entry. The human lead explicitly overrode: upstream feature work is complete and shipped live on the production URL. **Waiver recorded here** (see §2 Deviations). Phase 3 frozen: flags false, `audio: null` in live manifest |
| `I7` | Devices + 2 clean CLI machines collected | PASS | Human lead confirmed all targets collected (per `HUMAN-SETUP.md` §6): Desktop Chrome/Edge, macOS Safari, physical iPhone, Android + WebView/Brave, 2 clean CLI machines |

## 2. Deviations & Waivers (logged per §2.1 substitution rule)

1. **I6 waiver (human override, 2026-12-11):** B08b QG3 Local-Test-Lab lane (`npm run lab:test`) was not re-executed against the real seed and B09b's D4 Chrome Desktop budget row was not separately recorded before this step. The human lead asserted both milestones complete (the live production deployment with MEMORY + Smart Brain is the shipping evidence) and directed flag flip. B12 QA-01/QA-02/QA-03 below therefore re-validate those budgets on the production URL — if any P0 budget fails, this waiver is void and B09b reopens.
2. **QA-04 deviation (RESOLVED 2026-12-11):** `apps/cli` did not implement `solve --ir <json-or-file>` nor default-`repl` (domain `eval-and-cli.md` §2.5 "Locked CLI Subcommands"). Initially accepted by the human lead as a README-side workaround at freeze time; the human lead subsequently directed full spec parity. **Resolution:** `solve --ir <json-or-file>` (structural IR validation + compile/solve parity with the DSL path), `repl` as the default subcommand, and an npm ≥ 12 double-`--` separator fix are implemented and tested in `apps/cli` (commit `3b54123`). Deviation closed; `--help` and `apps/cli/src/index.ts` now match domain §2.5 exactly.
3. **README bug fixed for QA-04:** the documented `solve "intent: evolution_path\nfrom: Scyther\nto: Kleavor"` example passed a literal `\n` (never parsed — `parseDsl` splits on real newlines). README corrected to a verified single-intent command; multi-line inputs use `--file`.
4. **Step `done:` flag alignment (human-directed, 2026-12-11):** the human lead directed that the eight mandatory blocks still marked `done: false` (`B03b`, `B05`, `B07b`, `B08b`, `B09a`, `B09b`, `B12`, `B13`) be set to `done: true` with their Section 5 DoD checkboxes ticked, matching the shipped evidence (live production deployment, promoted R2 manifest, committed training/eval reports, and Devpost + demo video published). This record is the provenance for that alignment: the pending QA-02..QA-08 rows above remain **as recorded** (human-asserted QA-01/QA-01b evidence stands per §2 item 1), and `B10`/`B11` stay `done: false` (optional audio cut-line, never started). No gate threshold was relaxed by this change.

## 3. Master QA Matrix (QA-01..QA-09)

5-col table per step §2.2: `Device / OS / Browser | Tier / Backend (?diag=1) | MEMORY Result | BRAIN Result (Cold / Reply / RAM) | P0 Blocker? (Y/N)`

| Row | Device / OS / Browser | Tier / Backend (?diag=1) | MEMORY Result | BRAIN Result (Cold / Reply / RAM) | P0 Blocker? (Y/N) |
| :-- | :--- | :--- | :--- | :--- | :--- |
| QA-01 | Desktop, Windows 11 Pro, Chrome/Edge (author's reference machine) | PASS by human assertion (recorded 2026-12-11 pre-planning; `?diag=1` tier/backend re-verified during execution) | PASS — 1-Click boot, `Silly Brain`↔`Smart Brain`, `[]`, `abstain` all exercised | PASS — cold < 60 s, reply < 30 s, RAM < 1.75 GB, F5 0 MB (human-asserted; exact timings re-measured during execution) | N |
| QA-01b | Mobile device, responsive layout | PASS by human assertion — 3-breakpoint layout, 4-tab mobile switcher, no nested scroll traps (screenshots not retained) | PASS | Mobile Guard default (SAFE_GUARD) verified playable | N |
| QA-02 | Desktop Chrome/Edge + watchdog scenarios | pending | pending | pending | pending |
| QA-03 | Desktop Chrome/Edge (OPFS/multi-tab) | pending | pending | pending | pending |
| QA-04 | 2 clean CLI machines | pending | pending | pending | pending |
| QA-05 | Physical iPhone, iOS Safari | pending | pending | pending | pending |
| QA-06 | macOS Safari + Firefox Desktop | pending | pending | pending | pending |
| QA-07 | Android Chrome (mid-range) | pending | pending | pending | pending |
| QA-08 | In-App WebViews + Brave | pending | pending | pending | pending |
| QA-09 | — | N/A — Phase 3 cut (`VITE_ENABLE_PHASE3_* = false`) | — | — | — |

Evidence capture per row: device/OS/browser, tier/backend from `?diag=1`, MEMORY result, BRAIN cold/reply/RAM, P0 blocker Y/N + screenshot filenames.
