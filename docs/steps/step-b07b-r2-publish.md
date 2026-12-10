---
id: "step-b07b-r2-publish"
title: "B07b · Atomic Cloudflare R2 Promotion & Production Header Audit"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b04b-training-full"
    - "step-b05-eval-cli"
    - "step-b07a1-infra-eyes"
    - "step-b07a2-infra-brain"
  references_domains:
    - "domain-infra-wasm-r2"
    - "domain-dsl-and-contracts"
    - "domain-licensing-and-ip"
    - "domain-eval-and-cli"
    - "domain-ml-training-gguf"
  produces_for:
    - "step-b09b-ui-brain-promotion"
    - "step-b12-qa-cross-device"
    - "step-b13-submission-release"
elevator_pitch: >
  Publishes PokéBreeder's validated artifacts to Cloudflare R2 and audits the
  live production surface. It implements scripts/r2-publish.mjs, which enforces
  matching contract_version and dsl_gbnf_sha256, a promotable eval report
  (GO, CONDITIONAL_GO or WAIVED_GO), legal notice URLs, versioned manifest
  backups with rollback, optional audio assets, and an atomic manifest.json
  update. It also ships verify-deploy-headers.mjs to prove Netlify COOP/COEP and
  R2 CORP, Range 206 and legal URL availability end to end.
---

# B07b · Atomic Cloudflare R2 Promotion & Production Header Audit

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | R2 manifest, atomic promotion, staging & rollback spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§2, 3.2–3.3) | Read the manifest schema rules, staging prefix, rollback procedure and header policy. |
| `I2` | Contract pinning, `manifest.schema.json` & `WAIVED_GO` rules | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/prompts.json`, `contracts/schemas/{manifest,eval-report}.schema.json`) | Verify `npm run contracts:check` exits `0`; lock `contract_version` and `dsl_gbnf_sha256`. |
| `I3` | Apache-2.0 legal pack & bucket-scoped credential rules | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 2.2–2.4) | Confirm root `THIRD_PARTY_NOTICES.md` plus `legal/{LICENSE-APACHE-2.0.txt,MODIFICATIONS.md}` exist and are R2-ready. |
| `I4` | Compressed RelateDB WASM seed | `Artifact` | `step-b01-etl-relate` (`artifacts/db/pokedex-seed-<hash>.json.gz`) | Confirm `npm run etl:validate` (`F0.4`) passes and verify seed SHA-256. |
| `I5` | Tracked training provenance & exported GGUFs | `Artifact` | `step-b04b-training-full` (`docs/reports/training-report-final.json`, staging GGUFs) | Verify the final report validates against `training-report.schema.json` and matches `contract_version`. |
| `I6` | Promoted eval report | `Artifact` | `step-b05-eval-cli` (`docs/reports/eval-report-final.json`) | Require `gate_decision.promotable_to_r2 === true` with `status in ["GO", "CONDITIONAL_GO", "WAIVED_GO", "HACKATHON_GO"]` (a `WAIVED_GO` must carry `human_waiver: true` and pass the hard safety invariants; a `HACKATHON_GO` follows the amended `domain-eval-and-cli` §3.3 rule: `human_waiver: true`, non-empty `waiver_reason`, non-empty `failed_thresholds[]`, and the mandatory UI/README disclaimers). |
| `I7` | Green browser runtime & live Netlify production deploy | `Artifact` | `step-b07a1-infra-eyes` + `step-b07a2-infra-brain` (`netlify.toml`, `manifest.ts`, workers) | Confirm `B07a1` and `B07a2` `QG1`–`QG3` green and the Netlify production URL active. |
| `I8` | Bucket-scoped Cloudflare R2 S3 credentials | `Env/Tool` | `docs/asset/HUMAN-SETUP.md` §4 (`R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `VITE_R2_PUBLIC_URL` in `.env.local`) | Verify single-bucket Object Read/Write scope; zero Netlify PAT required. |

---

**Transitive/optional inputs:** `domain-eval-and-cli` and `domain-ml-training-gguf` govern the `I5`/`I6` reports.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Authoring `scripts/r2-publish.mjs` (gated S3 uploader with `--with-audio` and `--rollback <manifest_version>`), running the live atomic promotion, and authoring `scripts/verify-deploy-headers.mjs` for the Netlify + R2 production audit.
- **Out of Scope (Non-Goals):** Browser runtime, preflight, workers, or `?diag=1` harness (`B07a1`/`B07a2`); model evaluation itself (`B05`); UI integration (`B09a`/`B09b`); physical device QA (`B12`).
- **Hard Invariants:**
  - **Zero Unverified Promotion:** Upload immutable content-addressed binaries and legal notices first; update `manifest.json` atomically last, only after schema validation, `contract_version` / `dsl_gbnf_sha256` match, legal URL checks, and a promotable eval report.
  - **Immutable Archive & Rollback:** Before overwriting root `manifest.json`, archive the previous version at `manifests/<manifest_version>.json`; rollback re-validates and atomically restores an archived manifest.
  - **R2 Custom Domain as Primary Binary Origin:** All seeds and GGUFs are served from the R2 Custom Domain (`Range: 206`, `Accept-Ranges: bytes`, `ETag`, `CORP: cross-origin`), never from Netlify Free bandwidth.

### 2.2 Architecture, Data Flow & Integration Notes

`B07b` is the only block allowed to touch the production R2 bucket (`I1..I8 -> D1..D2`):

1. **Gated Publisher (`D1` — `scripts/r2-publish.mjs`):**
   - Reads `docs/reports/training-report-final.json` and `docs/reports/eval-report-final.json`, asserting identical `contract_version` / `dsl_gbnf_sha256` against `contracts/prompts.json`.
   - Requires `gate_decision.promotable_to_r2 === true`; accepts `status` `GO`, `CONDITIONAL_GO`, or `WAIVED_GO` (the latter only with `human_waiver: true`, a non-empty `waiver_reason`, and the hard safety invariants satisfied: GBNF pass `>= 99%`, entity hallucination `<= 2%`, browser `wllama` parity passed with zero hangs), or the amended `HACKATHON_GO` hackathon-release verdict (`domain-eval-and-cli` §3.3: `human_waiver: true`, non-empty `waiver_reason`, non-empty `failed_thresholds[]` — undercompliance recorded, never hidden). `Q3_K_M` remains `null` unless `ios_device_qa_verified === true`.
   - Verifies legal URLs return `200`, uploads seed, approved GGUFs and `legal/*` (plus optional `audio/*` with `--with-audio`), writes `manifests/<manifest_version>.json`, then atomically replaces `manifest.json` (`Cache-Control: public, max-age=60`).
   - `--rollback <manifest_version>` validates the archived manifest and atomically re-copies it to root.
2. **Live Audit (`D2` — `scripts/verify-deploy-headers.mjs`):**
   - Checks the production Netlify HTML for `COOP: same-origin` / `COEP: require-corp`, and the R2 Custom Domain for `200`/`206`, `Accept-Ranges: bytes`, `ETag`, `Content-Length`, `Content-Range`, `CORP: cross-origin`, and HTTP `200` on every legal notice URL referenced by `manifest.json`.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `scripts/r2-publish.mjs`, `scripts/r2-publish.test.mjs` | Root (`scripts/`) | `tracked` | Gated S3 R2 uploader (`npm run r2:publish`), `--with-audio`, `--rollback`, versioned archives, atomic `manifest.json`. | `QG1`, `QG2`, `QG3` |
| `D2` | `scripts/verify-deploy-headers.mjs` + live R2 `manifest.json`, `manifests/<version>.json`, legal files, seed & promoted GGUFs | Root (`scripts/`) & `R2` | `tracked` (script) / `R2` (assets) | Live HTTP `COOP`/`COEP`/`CORP`/`Range: 206`/legal-URL auditor (`npm run verify:headers`) + published R2 artifacts. | `QG2`, `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Negative promotion & schema validation test | Unit test on `scripts/r2-publish.mjs` | Refuses publish if `promotable_to_r2: false`, `status: NO_GO`, mismatched `contract_version`, `WAIVED_GO` without `human_waiver`/hard-gate proof, or missing legal URLs; rollback restores a validated archive. |
| `D2` | Live Netlify + R2 Custom Domain HTTP audit | `npm run verify:headers -- <prod-netlify-url>` | Exit `0`; HTML returns `COOP`/`COEP`, R2 returns `200`/`206` + `Accept-Ranges: bytes` + `ETag` + `CORP: cross-origin`, all legal URLs `200`. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Negative Promotion & Contract Gate:**
  - **Covers:** `D1`
  - **Command / Procedure:** `npx vitest run scripts/r2-publish.test.mjs` (mocked S3 client)
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; every rejection path (non-promotable eval, mismatched contract, missing legal URL, invalid `WAIVED_GO`) and the rollback path are covered.
- **`QG2` · Atomic R2 Promotion & Live Header Parity Gate:**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** `npm run r2:publish` followed by `npm run verify:headers -- <prod-netlify-url>`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; root `manifest.json` validates against `manifest.schema.json`, archive exists, legal URLs return `200`, and live Netlify + R2 pass all `COOP`/`COEP`/`CORP`/`Range: 206` checks.
- **`QG3` · Global Repo & License Compliance Gate:**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero credentials or heavy binaries committed to Git.

---

## 5. Definition of Done (Max 250 words)

- [ ] Both deliverables `D1..D2` created at their exact paths and owners respecting `Git Policy` (script `tracked`; manifest, seed, GGUFs and legal copies on `R2`).
- [ ] All Section 4.1 checks and blocking gates `QG1`–`QG3` pass with exit code `0`.
- [ ] Root R2 `manifest.json` is live, schema-valid, archived, and rollback-tested.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (no promotion without a promotable eval report, immutable archive before overwrite, R2 Custom Domain as sole binary origin).
- [ ] Handover ready to unblock `step-b09b-ui-brain-promotion`, `step-b12-qa-cross-device`, and `step-b13-submission-release`.
