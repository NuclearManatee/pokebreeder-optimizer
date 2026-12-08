---
id: "step-b13-submission-release"
title: "B13 · Pre-Submission Freeze, Compliance Audit & Devpost Release"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b01-etl-relate"
    - "step-b04-training-gguf"
    - "step-b05-eval-cli"
    - "step-b07b-r2-publish"
    - "step-b12-qa-cross-device"
  references_domains:
    - "domain-licensing-and-ip"
    - "domain-schema-gen9-relate"
    - "domain-dsl-and-contracts"
    - "domain-eval-and-cli"
    - "domain-infra-wasm-r2"
    - "domain-ml-training-gguf"
    - "domain-audio-voice-ears"
  produces_for: []
elevator_pitch: >
  Executes PokéBreeder's final pre-submission freeze (B13-PRE), repository and license audit,
  live header verification, and Devpost release before the December 11, 2026 deadline. It
  verifies reproducible ETL and data/pokedex.rl integrity, zero tracked binaries or secrets,
  four-tier licensing attributions, public GitHub visibility with the mandatory relate topic
  tag, and complete README and Devpost disclosures across all 100 judging points. Locking main
  through judging ensures judges can inspect, run, and verify PokéBreeder offline without
  surprises.
---

# B13 · Pre-Submission Freeze, Compliance Audit & Devpost Release

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | 4-tier licensing, IP exclusions, `THIRD_PARTY_NOTICES.md` & hygiene spec | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1–4) | Read §§1–4; confirm MIT/Apache-2.0/BSD-3-Clause/OFL split and zero prohibited assets. |
| `I2` | Strict Gen 9 `.rl` persistence & `F0.4` parity rules | `Domain Spec` | `domain-schema-gen9-relate` (`docs/domains/schema-gen9-relate.md` §§2–3) | Confirm `data/pokedex.rl` is tracked and passes `npm run etl:validate`. |
| `I3` | Contract pinning & `npm run contracts:check` rules | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/`, `scripts/check-contracts.mjs`) | Verify `npm run contracts:check` exits `0`. |
| `I4` | Promoted evaluation reports & `< 5 min` CLI rules | `Artifact` | `domain-eval-and-cli` (`docs/reports/eval-report-final.json`, `comparison-summary.md`, `apps/cli`) | Confirm `promotable_to_r2 === true` and fresh-clone CLI check passes. |
| `I5` | Live Netlify + R2 Custom Domain headers & R2 legal files | `Artifact` | `domain-infra-wasm-r2` (`netlify.toml`, `scripts/r2-publish.mjs`, `scripts/verify-deploy-headers.mjs`) | Confirm R2 legal notice URLs are live and `manifest.json` is published. |
| `I6` | Frozen `main` branch & completed cross-device QA log | `Artifact` | `step-b12-qa-cross-device` (`docs/reports/qa-execution-log.md`) | Confirm all P0 (`QA-01`–`QA-05`) checks pass and `main` is frozen. |
| `I7` | Official Devpost hackathon rules, deadline & judging rubric | `Env/Tool` | `relate.devpost.com` & `relate.devpost.com/rules` (deadline `2026-12-11 18:00 PST` / `2026-12-12 03:00 CET`; winners `2026-12-17`; `docs/asset/HUMAN-SETUP.md` §6) | Target internal submission cutoff **Friday, Dec 11, 2026, 22:00 CET**. |

---

**Transitive/optional inputs:** `step-b01-etl-relate`, `step-b04-training-gguf`, `step-b05-eval-cli`, `step-b07b-r2-publish` (checked through `D1`/`I5`), plus `domain-audio-voice-ears` and `domain-ml-training-gguf` normative context.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Executing the post-`B12` pre-submission freeze audit (`B13-PRE`, including final English-only `IT -> EN` audit), completing `README.md` with Devpost-aligned sections (*Use case*, *How it uses Relate*, *Setup and run*, *Where the data lives*, *License & Attribution*, *AI & Third-Party Disclosure*, *Unofficial Project & IP Disclaimer*, plus live-judging *Eyes* + `< 5 min` CLI fallback path), verifying live deploy headers and public GitHub repository visibility + `relate` topic tag, completing the Devpost submission form (`B13-SUB`) ahead of the internal **Dec 11, 2026, 22:00 CET** cutoff, and holding `main` and R2 assets steady through winner announcement on **December 17, 2026**. It also includes **`[DISCUSS IT WITH HUMAN]`** coordination of the `<= 2:00` hackathon demo video (script, capture flow, and live unlisted/public URL verification) alongside `B13-PRE` and `B13-SUB`.
- **Out of Scope (Non-Goals):** Adding new features or re-opening model training (`B04`), or re-running synthetic generation (`B03`).
- **Hard Invariants:**
  - **Zero Unverified Release Artifacts:** Never submit before all `B12` P0 checks, `npm run check:all`, license checks, and `scripts/verify-deploy-headers.mjs` pass cleanly.
  - **Mandatory Public Repo & `relate` Topic Tag:** GitHub repository must be **Public** in an incognito window and carry topic **`relate`** (plus recommended `relate-neo4j-hackathon`) through December 17, 2026.
  - **Strict 4-Tier Licensing & IP Hygiene (`domain-licensing-and-ip` §1):** Never mislabel Apache-2.0 weights or SIL OFL fonts as MIT; never commit `.gguf`/`.safetensors`/secrets/raw PokéAPI JSONs/vendored `unsloth*` code; enforce zero protected sprites, cries, artwork, logos, or *flavor text* and include mandatory non-affiliation and AI disclosures in both `README.md` and Devpost.
  - **Judging Window Stability (`Dec 12–16, 2026`):** Do not push breaking changes, rotate R2 URLs, purge buckets, or alter Netlify headers during judging.
  - **Human-Operated Submission:** Devpost submission, public GitHub toggle/`relate` topic, and demo video link verification are **Human-Operated** (agent-assisted audit), while `B13-PRE` CLI/hygiene/license checks are agent-executable.

### 2.2 Architecture, Data Flow & Integration Notes

`B13` serves as the final verification and release gate across repository, cloud hosting, and Devpost (`I1..I7 -> D1..D3`):

1. **Pre-Submission Reproducibility, Hygiene & License Audit (`D1` — `B13-PRE`):**
   - Re-runs offline ETL determinism and `npm run etl:validate` (`F0.4` counts, dimorphism/Light Ball/stone invariants, 15–20 Golden Cypher dual-store parity), verifies tracked `data/pokedex.rl` at its documented path plus tracked `docs/reports/training-report-final.json` and `docs/reports/eval-report-final.json`, confirms fresh-clone CLI parity (`< 5 min`), checks zero heavy binaries/secrets/raw PokéAPI JSONs/vendored `unsloth*` files or rejected red Pokédex exploration images (e.g., `page-13-img-10.png`) in Git/public paths, confirms `THIRD_PARTY_NOTICES.md` includes `@fontsource/chakra-petch` (SIL OFL 1.1), `@fontsource/ibm-plex-mono` (SIL OFL 1.1), `@xyflow/react` (MIT), and `@dagrejs/dagre` (MIT), runs an **English-only (`IT -> EN`) final audit** across `apps/web`, `apps/cli`, `README.md`, and Devpost copy (zero leftover Italian strings), confirms RunPod instances are **Terminated** with zero lingering Network Volumes, and runs `npm run check:all` plus `npx license-checker-rseidelsohn --production --failOn "GPL;AGPL;LGPL;CC-BY-NC"`.
2. **Devpost-Aligned `README.md` & Live Endpoint Verification (`D2`):**
   - Finalizes `README.md` with *Use case*, *How it uses Relate* (persistent `.rl` store for CLI/judges + `@relate/relate-wasm` OPFS in browser + 5-node/4-edge graph model), *Setup and run* (`< 5 min`), *Where the data lives* (`data/pokedex.rl`), live-judging fallback path (*Eyes* + *Guided Terminal* + *Cypher Console* + `< 5 min` CLI on `data/pokedex.rl` when VPN/iOS blocks `.gguf`), *License & Attribution* (MIT code, Apache-2.0 weights + R2/HF `LICENSE-APACHE-2.0.txt` / Qwen `NOTICE` / `MODIFICATIONS.md`, BSD-3-Clause + factual-data note for `.rl`/seed, SIL OFL 1.1 fonts), *AI & Third-Party Disclosure* (Relate, `wllama`, `Qwen3.5-0.8B`, `PokeAPI/api-data`, `deepseek-v4.1-flash`, `gpt-oss:120b`, `gemma4` via Ollama Cloud Pro, Unsloth + TorchAO, AI coding tools), a judge *"Where to find what"* table, and the non-affiliation disclaimer.
   - Runs `node scripts/verify-deploy-headers.mjs <prod-netlify-url>` against live Netlify (`COOP: same-origin`, `COEP: require-corp`) and R2 Custom Domain (`200`/`206`, `Accept-Ranges: bytes`, `ETag`, `CORP: cross-origin`), and verifies R2 `attribution` legal URLs return HTTP `200`.
3. **Public GitHub Check, Devpost Submission & Judging Lock (`D3`):**
   - Verifies GitHub repo is **Public** in incognito with topic **`relate`** visible on `github.com/topics/relate` and `relate-neo4j-hackathon` added.
   - **`[DISCUSS IT WITH HUMAN]` Demo Video Coordination:** the agent drafts/refines the `<= 2:00` (~220–240 words, 6-beat rubric-aligned) walkthrough script and shot list **with the human owner**, pauses for the human to record and upload the video, and verifies the resulting URL loads cleanly in incognito (`<= 2:00` duration) before closing `QG3`.
   - Completes all required Devpost fields (title, *"An Unofficial Offline Breeding-Graph Terminal for Pokémon"*, story covering *"what connects to what"* and Relate usage across the **100-pt rubric** [Relate 30, Functionality 25, Usefulness 20, Docs/Reproducibility 15, Creativity 10], *Built With* tags [`RelateDB`, `Cypher`, `TypeScript`, `React`, `Vite`, `WebAssembly`, `WebGPU`], public GitHub URL, live Netlify URL, `<= 2:00` demo video link, 2–4 screenshots, AI disclosure, IP disclaimer, unmodified Relate/Neo4j brand if shown) before **Friday, Dec 11, 2026, 22:00 CET** (well ahead of **Dec 12, 03:00 CET** / **Dec 11, 18:00 PST**), verifies links in incognito after submission, and locks `main` and R2 through **Dec 17, 2026**.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `docs/reports/b13-pre-audit.md` *(or release audit note)* | Root (`docs/reports/`) | `tracked` | Recorded `B13-PRE` reproducibility, hygiene, license-checker, and header-audit verification output. | `QG1`, `QG2` |
| `D2` | `README.md` | Root | `tracked` | Complete Devpost-structured README (`Use case`, `How it uses Relate`, `Setup and run`, `Where the data lives`, licenses, AI/IP disclosures). | `QG1`, `QG3` |
| `D3` | Live GitHub repo (`topic: relate`) + R2 prod assets + submitted Devpost entry | GitHub / `R2` / Devpost | `tracked` / `R2` | Public repo with `relate` topic, live isolated app + R2 store, and submitted Devpost entry locked through Dec 17, 2026. | `QG2`, `QG3` |
| `D4` | Demo Video Script & Verified Live URL (`<= 2:00`) **`[DISCUSS IT WITH HUMAN]`** | Human + Root (`docs/reports/demo-video-script.md`) | `tracked` (script) / external URL | Rubric-aligned `<= 2:00` video script agreed with the human + human-recorded live video link attached to Devpost. | `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | Full repo hygiene, contract & license gate | `npm run check:all && npx license-checker-rseidelsohn --production --failOn "GPL;AGPL;LGPL;CC-BY-NC"` | Exit `0`; zero binaries/secrets/raw PokéAPI JSONs/vendored `unsloth*` files in Git; RunPod terminated. |
| `D2` | Live deployment header & R2 legal URL audit | `node scripts/verify-deploy-headers.mjs <prod-netlify-url>` + HTTP `200` check on R2 legal files | Exit `0`; `COOP`/`COEP`/`CORP`/`Range: 206` verified live; `README.md` has all required sections and disclaimers. |
| `D3` | Incognito visibility & Devpost link audit | Incognito check on GitHub (`github.com/topics/relate`), live app, video link, and submitted Devpost page | Public repo and `relate` topic visible; all URLs load with zero 404s or auth walls prior to deadline. |
| `D4` | **`[DISCUSS IT WITH HUMAN]`** Demo video script & live URL check | Human sign-off + incognito playback | Script agreed with the human; live video URL plays in incognito and is `<= 2:00`. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Reproducibility, Hygiene & 4-Tier Licensing Gate (`B13-PRE`):**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** `npm run etl:validate && npm run contracts:check && npm run check:all && npx license-checker-rseidelsohn --production --failOn "GPL;AGPL;LGPL;CC-BY-NC"` + `IT -> EN` copy audit + fresh-clone CLI check (`< 5 min`)
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `data/pokedex.rl` present and deterministic; `THIRD_PARTY_NOTICES.md` attributes `@fontsource/*`, `@xyflow/react`, and `@dagrejs/dagre`; zero rejected red Pokédex exploration images in shipped/public paths; zero copyleft/IP/secret violations or leftover Italian strings.
- **`QG2` · Live Infrastructure & Public GitHub Discovery Gate:**
  - **Covers:** `D1`, `D2`, `D3`
  - **Command / Procedure:** `node scripts/verify-deploy-headers.mjs <prod-netlify-url>` + incognito verification of public GitHub repo and `https://github.com/topics/relate`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; production headers and R2 range/CORP responses pass live; GitHub repo is public with `relate` topic active.
- **`QG3` · On-Time Devpost Submission & Judging Lock Gate:**
  - **Covers:** `D2`, `D3`, `D4`
  - **Command / Procedure:** Submit Devpost form before **Friday, Dec 11, 2026, 22:00 CET**; verify confirmation, incognito links, and the `[DISCUSS IT WITH HUMAN]` demo video (human sign-off + incognito playback `<= 2:00`); lock `main` and R2 through **Dec 17, 2026**.
  - **Blocking Threshold (Pass/Fail):** Submission confirmed before `2026-12-12 03:00 CET` (`2026-12-11 18:00 PST`) with zero broken links, a verified `<= 2:00` demo video, and complete AI/IP disclosures.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D4` completed and verified respecting `Git Policy` and release rules (including `D4` `[DISCUSS IT WITH HUMAN]` demo video sign-off).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0`.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (public GitHub repo with `relate` topic tag, tracked `data/pokedex.rl`, zero binaries/secrets/vendored `unsloth*` code in Git, 4-tier license & IP compliance, AI & third-party disclosures complete, submission completed ahead of deadline, and `main`/R2 locked through December 17, 2026).
- [ ] Hackathon submission complete and ready for judging (`December 12–16, 2026`) and winner announcement (`December 17, 2026`).