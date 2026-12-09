# `tools/eval` · B05 Phase A Golden Eval authoring

Owns the Golden Eval authoring/validation helper for `contracts/golden-eval.jsonl`.
Phase B (the 13-metric `llama-server` harness, `wllama` parity gate, and headless CLI)
is implemented later and is **not** covered here.

## Authoring model

The Golden Eval Set is human-authored (`docs/domains/eval-and-cli.md` §1 invariants,
`docs/steps/step-b05-eval-cli.md` §3 `D1`). A human writes:

- `id`, `category`, `expected_intent`, `user_query`, `gold_dsl`, `must_cite_notes`
- `session_settings` only when a case exercises an explicit Settings override

The helper deterministically computes and stores:

- `gold_ir` via `parseDsl(gold_dsl, session_settings)`
- `expected_status`, `expected_total_solutions`, `expected_top1_signature` via
  `solveBreederQuery(ir, runner)` + `computeTop1Signature(solve)` on `data/pokedex.rl`

Never hand-edit a derived field. `--check` fails when stored derived fields drift from
the recomputed values.

## Commands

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

## Enforced checks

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

## Disjointness with `B03b` synthetic rows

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
