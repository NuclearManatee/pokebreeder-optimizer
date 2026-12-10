# `tools/eval` · B05 Golden Eval authoring + Phase B harness

This workspace owns **two** things:

1. **Phase A (`D1`)** — the Golden Eval authoring/validation helper for
   `contracts/golden-eval.jsonl`.
2. **Phase B (`D2`)** — the 13-metric Go/No-Go evaluation harness
   (`npm run eval:run`), implemented with mocked adapters in C06a and wired to
   live `llama-server` + B04b GGUFs in C06b. The browser `wllama` parity gate
   (`D3`, Metric #13) lives in `wllama-parity.spec.ts` (C08) and is *not*
   produced by the runner: the harness records it as `executed: false`, which
   forces the gate to `NO_GO` until the parity spec passes.

## Phase A — Golden Eval authoring model

The Golden Eval Set is human-authored (`docs/domains/eval-and-cli.md` §1
invariants, `docs/steps/step-b05-eval-cli.md` §3 `D1`). A human writes:

- `id`, `category`, `expected_intent`, `user_query`, `gold_dsl`, `must_cite_notes`
- `session_settings` only when a case exercises an explicit Settings override

The helper deterministically computes and stores:

- `gold_ir` via `parseDsl(gold_dsl, session_settings)`
- `expected_status`, `expected_total_solutions`, `expected_top1_signature` via
  `solveBreederQuery(ir, runner)` + `computeTop1Signature(solve)` on `data/pokedex.rl`

Never hand-edit a derived field. `--check` fails when stored derived fields drift from
the recomputed values.

### Commands

```bash
npm run golden:validate -w tools/eval
npm run golden:validate -w tools/eval -- --write
npm run golden:validate -w tools/eval -- --check
npm run golden:validate -w tools/eval -- --vs artifacts/datasets/pilot/train.jsonl
npm run test -w tools/eval -- golden-set
```

| Flag | Meaning |
| :--- | :--- |
| `--file <path>` | Golden JSONL (default `contracts/golden-eval.jsonl`) |
| `--write` | Rewrite the file with enriched cases, only when every check passes |
| `--check` | Fail on stale/missing derived fields |
| `--vs <path>` | Advisory B03b disjointness pre-check against a synthetic split JSONL |
| `--min <n>` | Minimum cases for authoring runs (default 250, maximum 250) |
| `--no-coverage` | Skip the coverage matrix |
| `--no-schema` | Skip `golden-eval.schema.json` validation |
| `--verbose` | Log each case before solving |

Exit codes: `0` pass, `1` validation/disjointness/drift failure, `2` missing golden file.

### Enforced checks

- Ajv (Draft 2020-12) validation against `contracts/schemas/golden-eval.schema.json`.
- 250 cases, exact §2.2 category quotas, all 4 intents, abstain-only-in-
  `out_of_scope_abstain`.
- `impossible_empty` cases must solve to `empty`; `ok` cases must have a Top-1 signature.
- Signature format per prefix (`bp`, `bn`, `hb`, `ep`, `eb`), and sorted `eb` groups.
- Hop histogram (from `bp:` signatures): `h2`/`h3` and `multi_hop_hard` 2-3 hop coverage
  are errors (spec §2.2 cat. 6); `h0`/`h1` floors are advisory warnings.
- Feature minimums (Mirror Herb, Ditto, Baby partners, regional forms + Everstone notes,
  forbidden options), abstain near-boundary/hard split, `maxHops` 1/2 overrides, pure
  Settings inheritance are errors. The hidden-ability count and Hatch Booster ability
  variety are advisory warnings.
- `expected_status: "empty"` is allowed outside `impossible_empty` (hard topologies and
  Settings-induced empties are legitimate); only `impossible_empty` is required to be empty.
- Internal near-duplicate rejection at 4-gram Jaccard ≥ `GOLDEN_NEAR_DUP_THRESHOLD`.

### Disjointness with `B03b` synthetic rows

The pre-check reuses the exact helpers from `tools/synth/src/sampler/dedup.ts`:

- exact: normalized query equality (NFD, diacritics stripped, lowercase, punctuation
  collapsed);
- near-duplicate: 4-gram (character + `w:` word) Jaccard ≥ `0.68`;
- entity-pair holdout: canonical `bp:` / `partner:` / `ep:` / `eb:` keys, excluding
  `ICONIC_DEMO_PAIRS`, at least ~35% unseen in `train`.

This pre-check is advisory. Authoritative enforcement is `B03b QG3`
(`npm run synth:full -w tools/synth -- --verify-only`), which runs the sampler holdout,
the `QueryDeduplicator` golden filter, the progress abort, and the exporter disjointness
validation. Re-run `QG3` after any change to `contracts/golden-eval.jsonl`.

## Phase B — 13-metric harness (`npm run eval:run`)

### Module map (`src/`)

| Module | Role |
| :--- | :--- |
| `llama-client.ts` | Stateless llama-server `/completion` client. Forces `temperature = 0`, `cache_prompt = false`, `enable_thinking = false`, attaches raw `contracts/dsl.gbnf` **per request on Task A only** (Task B throws if a grammar is passed), and builds byte-identical prompts via pure functions. |
| `eval-runner.ts` | Per-case flow (domain §3.1): Task A → `parseDsl()` + Settings merge → `abstain` short-circuit (1 LLM call, 0 solver calls, 0 Task B) → read-only solver on `data/pokedex.rl` → Task B (also for `empty` payloads, so `[]` honesty is auditable) → judge. All adapters are injected (mockable, no model required). |
| `scorer-deterministic.ts` | All deterministic metrics (#1–#10, #12): graph result equivalence (dedup family-set equality **and** exact Top-1 signature), constraint/negation slot F1, field spuriousness, empty-result honesty, abstention precision/recall, catalog entity-hallucination scan, token/latency aggregation. Uncomputable metrics aggregate to `0` (fail-closed). |
| `judge-gemma4.ts` | `gemma4` hostile judge (Metric #11) using the shared transport/retry/verdict contract from `domain-synthetic-apigen.md` §3.3. Strict verdict parsing (`PASS` iff `OK`), 2 malformed-retries, fatal on auth/quota errors. Untrusted query/payload/prose are JSON-fenced. |
| `report-builder.ts` | Provenance (git sha, `contract_version`, recomputed `dsl_gbnf_sha256` cross-checked against `contracts/prompts.json`, `pokedex_rl_sha256`, golden sha), the 7-item category breakdown, the Go/No-Go decision (domain §3.2/§3.3 thresholds, transcribed verbatim), Ajv validation against `contracts/schemas/eval-report.schema.json`, comparison summary + failure traces. |
| `cli.ts` | Locked CLI flags (`--models`, repeatable `--model`, `--llama-url`, `--golden`, `--out`, `--promote`, `--json`, `--help`). |

### Commands

```bash
npm run test -w tools/eval          # unit suites (mocked llama/gemma4/solver only)
npm run typecheck -w tools/eval
npm run eval:run -w tools/eval -- --help
npm run eval:run -w tools/eval -- --models models-config.json --llama-url http://127.0.0.1:8080 --json
```

`models-config.json` shape (domain §2.5):

```json
{
  "models": [
    { "role": "silly_brain", "quant": "Q4_K_M", "path": "artifacts/models/qwen3.5-0.8b-base.q4_k_m.gguf", "trainingRunId": null },
    { "role": "brain_plus", "quant": "Q4_K_M", "path": "artifacts/models/pokebreeder-qwen3.5-0.8b.q4_k_m.gguf", "trainingRunId": "train-..." }
  ]
}
```

Exit codes: `0` pass, `1` schema-validation failure, `2` argument/missing-model/live-runtime failure.

Promoted runs (C06b) write gitignored `artifacts/eval/eval-report-<role>-<quant>.json`
iteratively; `--promote` additionally writes the tracked
`docs/reports/eval-report-final.json`, `docs/reports/comparison-summary.md`, and
`docs/reports/failures-<role>-<quant>.jsonl` **only** when `brain_plus Q4_K_M` is
promotable. `--no-schema`-style bypasses do not exist for the eval runner.

### Go/No-Go thresholds

All thresholds are transcribed verbatim from `docs/domains/eval-and-cli.md` §3.2/§3.3
(`Q4_K_M_THRESHOLDS`, `Q3_K_M_THRESHOLDS`, `Q4_K_S_MAX_DROP_PP_VS_Q4KM` in
`report-builder.ts`). They are never weakened in code or tests. Key behavior:

- `browser_wllama_parity.executed === false` ⇒ hard gate failure ⇒ `NO_GO`
  (no silent pass while C08 is pending).
- `CONDITIONAL_GO` requires every hard safety/runtime gate to pass, a decisive
  `+25 pp` graph-equivalence win over Silly Brain, and at most **one** non-critical
  metric trailing by ≤ 2 pp.
- `WAIVED_GO` is honored only for `Q4_K_M`, only with an explicit human waiver reason,
  and only when the hard safety gates pass and Silly Brain is beaten.
- `Q3_K_M` never sets `promotable_to_r2: true` without `ios_device_qa_verified`
  (B12 QA-05) and a ≤ 6 pp drop vs `Q4_K_M` graph equivalence.

## Dependency note (B05-M7): eval → synth cross-tool reuse

Two `tools/synth` modules are deliberately reused by `tools/eval` instead of being
vendored or duplicated. Keep this dependency direction (`eval → synth`) — `synth` never
imports `eval`:

| Import | Consumer | Why |
| :--- | :--- | :--- |
| `tools/synth/src/sampler/dedup.ts` | `golden-set.ts` (disjointness pre-check) and the golden helpers in `eval-runner` consumers | Reuses the *exact* normalization, 4-gram Jaccard near-dup threshold (`GOLDEN_NEAR_DUP_THRESHOLD = 0.68`), entity-pair key extraction and `ICONIC_DEMO_PAIRS` that `B03b QG3` enforces. A vendored copy would drift and let a near-duplicate slip past `golden:check`. |
| `tools/synth/src/apigen/stage1-format.ts` (`findCatalogEntitiesInProse`) | `scorer-deterministic.ts` (Metric #10 entity-hallucination scan) and `report-builder.ts` (failure traces) | Reuses the single proven catalog grounding extractor (multi-word case-insensitive, single-word capitalized matching, alias handling). Eval and synth must not disagree about what counts as a "mentioned entity". |
| `tools/synth/src/ts-resolve-hook.mjs` | package scripts (`eval`, `golden:*`) | Node ESM loader hook that falls back from `.js` to `.ts` specifiers, required because `@pokebreeder/core`'s internal imports use `.js` specifiers against `.ts` sources. Every `node` entry point of this workspace must be launched through it (see the `scripts` block in `package.json`). |

These are dev/tooling-time dependencies only (no runtime or browser code path depends on
`tools/synth`), they stay within the monorepo's native-`npm` workspaces, and they are
exercised by the unit suites whenever `tools/synth` changes.
