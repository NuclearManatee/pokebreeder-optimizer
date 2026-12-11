---
id: "step-b12-qa-cross-device"
title: "B12 · Cross-Device Physical QA & Release Gate"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b05-eval-cli"
    - "step-b07b-r2-publish"
    - "step-b08b-ui-eyes-wasm"
    - "step-b09b-ui-brain-promotion"
  references_domains:
    - "domain-infra-wasm-r2"
    - "domain-eval-and-cli"
    - "domain-ui-decoupling"
    - "domain-ui-design-system"
    - "domain-audio-voice-ears"
  produces_for:
    - "step-b13-submission-release"
elevator_pitch: >
  Executes PokéBreeder's prioritized cross-device physical quality assurance matrix (QA-01
  through QA-09) on the live production Netlify deployment, Cloudflare R2 Custom Domain assets,
  and headless Node/TypeScript CLI. Using real production weights and RelateDB stores exclusively,
  it certifies P0 blocking gates across primary desktop WebGPU/WASM SIMD fallback, HTTP Range 206
  resume, OPFS multi-tab locks, fresh-clone CLI parity in under five minutes, and physical iPhone
  SAFE_GUARD and Crash-Sentinel resilience—plus the conditional hardware gate unlocking Q3_K_M—
  before freezing main for final submission.
---

# B12 · Cross-Device Physical QA & Release Gate

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Hardware tiers, WebGPU watchdog, OPFS & Crash-Sentinel spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§2–4) | Read §§2–4; confirm `FULL`/`CONSERVATIVE`/`SAFE_GUARD` rules and `?diag=1` telemetry. |
| `I2` | CLI reproducibility (`QA-04`) & `Q3_K_M` iOS gate (`QA-05`) rules | `Domain Spec` | `domain-eval-and-cli` (`docs/domains/eval-and-cli.md` §§1, 3.2–3.3) | Confirm `< 5 min` fresh-clone CLI parity and `ios_device_qa_verified` unlock rules. |
| `I3` | UI state sync, responsive layout, a11y & optional audio `QA-09` spec | `Domain Spec` | `domain-ui-decoupling` (§3), `domain-ui-design-system` (§§2.3, 3.3–3.4) & `domain-audio-voice-ears` (§4) | Confirm 3-breakpoint layout, WCAG 2.2 AA, recovery banners, and conditional `QA-09` checklist. |
| `I4` | Promoted `eval-report-final.json` & headless CLI (`apps/cli`) | `Artifact` | `step-b05-eval-cli` (`docs/reports/eval-report-final.json`, `apps/cli`) | Verify `brain_plus` (`Q4_K_M`) has `promotable_to_r2 === true` and `wllama` parity gate passed. |
| `I5` | Live Netlify production URL, `?diag=1` & R2 Custom Domain assets | `Artifact` | `step-b07b-r2-publish` (`netlify.toml`/`DiagHarness.tsx` via `step-b07a1-infra-eyes` + `step-b07a2-infra-brain`, R2 `manifest.json`) | Run `npm run verify:headers -- <prod-url>` (exit `0`) and confirm real seed + GGUF SHA-256s. |
| `I6` | Complete Milestone 1b (*MEMORY*), Milestone 2b (*BRAIN*), & optional Phase 3 builds | `Artifact` | `step-b08b-ui-eyes-wasm`, `step-b09b-ui-brain-promotion` (optional `step-b10-voice-tts`, `step-b11-ears-stt`) | Confirm all upstream feature work is complete and Phase 3 is frozen as of Dec 10 evening. |
| `I7` | Real physical test devices & clean secondary CLI machine | `Env/Tool` | Desktop Chrome/Edge + macOS Safari + physical iPhone(s) + Android/WebView + friend's clean machine (`docs/asset/HUMAN-SETUP.md` §6) | Collect devices for the ~5 min/device rapid QA protocol (`QA-01`..`QA-09`). |

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Executing all **P0 (Blocking)** checks (`QA-01` through `QA-05`) and **P1 (Best-Effort)** checks (`QA-06` through conditional `QA-09`) against the live production URL and real production assets, resolving any P0 blockers, recording device telemetry in the QA Execution Log (`docs/reports/qa-execution-log.md`), optionally unlocking `ios_device_qa_verified` for `Q3_K_M`, documenting known P1 browser limitations in `README.md`, and freezing `main` for `B13`.
- **Out of Scope (Non-Goals):** Running dummy-asset Docker smoke tests (`B06`), adding new product features or re-opening Phase 3 audio after Dec 10 evening, or recording the Devpost demo video (`B13`).
- **Hard Invariants:**
  - **Real Production Assets Only:** All `B12` tests run exclusively against the live Netlify URL, real R2 Custom Domain `pokedex-seed-<hash>.json.gz`, real merged GGUFs (`Q4_K_M` ~533 MB; conditional `Q3_K_M` ~465–476 MB), and tracked `data/pokedex.rl`.
  - **Zero Unresolved P0 Blockers:** `main` cannot freeze for `B13` until every P0 item in `QA-01`–`QA-05` passes with zero unhandled crashes, reload loops, or data parity divergences.
  - **Human-Operated:** `B12` is **Human-Operated (Agent-assisted audit)**; the agent prepares commands, logs and diffs, while the human executes physical-device checks and signs off.
  - **Physical Device Waiver / Substitute Rule:** If a friend's clean second machine (`QA-04`) is unavailable, the human lead may substitute a clean OS user profile, a fresh Docker container, or a fresh temp directory with cleared npm cache following only `README.md`, logging the substitution in `docs/reports/qa-execution-log.md`. If a physical iPhone (`QA-05`) is unavailable before freeze, the human lead may log a **Device Waiver** using Playwright WebKit mobile emulation (`SAFE_GUARD` + Mobile Guard UI verification) for P0 MEMORY/Mobile Guard checks, under the non-negotiable condition that `manifest.models.brain_plus.variants.q3_k_m` remains `null` (`ios_device_qa_verified: false` cannot be waived).
  - **Strict `Q3_K_M` Physical Gate (`domain-eval-and-cli` §3.3):** `Q3_K_M` may be promoted in R2 `manifest.json` (`ios_device_qa_verified: true`) **only** if it already passed B5 `Q3_K_M` thresholds **and** passes `QA-05` on physical iPhone (`0` Jetsam kills over 5 consecutive queries, Crash-Sentinel verified); otherwise `manifest.models.brain_plus.variants.q3_k_m` remains `null`.

### 2.2 Architecture, Data Flow & Integration Notes

`B12` executes a structured, time-boxed verification protocol across real hardware before locking the release branch (`I1..I7 -> D1..D3`):

**Normative `QA-01..QA-09` Master Matrix**

| ID | Priority | Target / Surface | Blocking pass criterion & domain ref |
| :-- | :--: | :-- | :-- |
| `QA-01` | P0 | Chrome / Edge Desktop (Prod URL) | 1-Click MEMORY boot; BRAIN cold load `< 60 s`, reply `< 30 s`, RAM `< 1.75 GB`; `Silly Brain` <-> `Smart Brain`, `[]`, `abstain`, F5 `0 MB` (`domain-infra-wasm-r2`, `domain-ui-design-system`). |
| `QA-02` | P0 | WebGPU & WASM SIMD fallback | Hardware WebGPU succeeds or 12–15 s watchdog blacklists GPU and degrades cleanly (`domain-infra-wasm-r2` §3.3). |
| `QA-03` | P0 | Range 206, OPFS, multi-tab & seed GC | Resume via `.part`, `seed_hash` invalidates on bump, Tab B → RAM store banner, stale-hash purge (`domain-infra-wasm-r2` §3.2). |
| `QA-04` | P0 | Fresh-clone headless CLI (2 clean machines) | Following `README.md` alone, verified query in `< 5 min`, 100% Web App parity (`domain-eval-and-cli` §2.5). |
| `QA-05` | P0/P1 | Physical iPhone (iOS Safari) | P0: MEMORY playable, `SAFE_GUARD` blocks auto-download, Crash-Sentinel stops loops. P1 (`Q3_K_M`): `?diag=1&q3_preview=1`, 5 queries at `n_ctx = 768`, 0 Jetsam kills → `ios_device_qa_verified: true`. |
| `QA-06` | P1 | macOS Safari & Firefox Desktop | `deviceMemory === undefined` resolves to `FULL` (isolated, cores `>= 4`); MEMORY + BRAIN without unhandled crash (`domain-infra-wasm-r2` §3.1). |
| `QA-07` | P1 | Android Chrome (mid-range) | Responsive `< 768px` 4-tab layout, zero nested scroll traps, `>= 44×44px` targets, `SAFE_GUARD` on `<= 4 GB` (`domain-ui-design-system` §2.3). |
| `QA-08` | P1 | In-App WebViews (Discord/Slack) & Brave | Banner warning, `SAFE_GUARD` blocks auto-download, MEMORY usable; WCAG 2.2 AA keyboard + `prefers-reduced-motion` (`domain-ui-design-system` §§3.3–3.4). |
| `QA-09` | P1 (Cond.) | Optional Phase 3 audio (`B10`/`B11`) | Only if `VITE_ENABLE_PHASE3_*=true`: Chrome long-utterance chunking + push-to-talk, iOS `[ Read aloud ]` priming, Firefox/WebView `UNAVAILABLE` (`domain-audio-voice-ears` §4). |

1. **Log Consolidation & Release Freeze (`D1`, `D2`, `D3`):**
   - Records all `?diag=1` screenshots and per-device metrics in `docs/reports/qa-execution-log.md` (`D1`, 5-col table: `Device / OS / Browser | Tier / Backend (?diag=1) | MEMORY Result | BRAIN Result (Cold / Reply / RAM) | P0 Blocker? (Y/N)`, following the 4-step ~5 min rapid friend-device protocol), updates R2 `manifest.json` (`D2`, unlocking `q3_k_m` only if `QA-05` P1 passes alongside B5), documents any P1 browser caveats in `README.md` (`D3`), and freezes `main`.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `docs/reports/qa-execution-log.md` | Root (`docs/reports/`) | `tracked` | Completed cross-device QA Execution Log (`QA-01`–`QA-09`) with `?diag=1` telemetry, timings & RAM measurements. | `QG1`, `QG2` |
| `D2` | Updated `docs/reports/eval-report-final.json` & R2 `manifest.json` *(only if `Q3_K_M` unlocked)* | Root (`docs/reports/`) & `R2` | `tracked` / `R2` | Sets `ios_device_qa_verified: true` and promotes `q3_k_m` in R2 manifest iff `QA-05` P1 passes; else keeps `q3_k_m: null`. | `QG2` |
| `D3` | `README.md` (Known Cross-Browser / Mobile Limitations & CLI Quickstart verified) | Root | `tracked` | Documents verified `< 5 min` fresh-clone CLI steps (`QA-04`) and any P1 browser/mobile caveats. | `QG1`, `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1` | QA matrix completeness & zero-P0 audit | Manual inspection of `docs/reports/qa-execution-log.md` | All `QA-01`–`QA-05` P0 rows recorded with `PASS`, concrete timings/RAM, and `0` unresolved P0 blockers. |
| `D2` | Conditional `Q3_K_M` schema & header check | `npm run contracts:check && npm run verify:headers -- <prod-url>` | Exit `0`; `eval-report-final.json` and live R2 `manifest.json` pass schema validation with consistent `q3_k_m` state. |
| `D3` | Fresh-clone CLI reproducibility verification (`QA-04`) | Clean directory `git clone` following `README.md` commands | Reaches verified query result on `data/pokedex.rl` + `llama-server` in `< 5 min` with 100% Web App parity. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · P0 Desktop, Network Chaos & Fresh-Clone CLI Gate (`QA-01`–`QA-04`):**
  - **Covers:** `D1`, `D3`
  - **Command / Procedure:** Execute `QA-01` (Chrome/Edge Desktop), `QA-02` (WebGPU + WASM SIMD fallback), `QA-03` (Range 206 resume, OPFS commit, multi-tab lock, switch GC), and `QA-04` (2 clean machines fresh-clone CLI) against production URL & real assets.
  - **Blocking Threshold (Pass/Fail):** `100%` P0 pass; cold *BRAIN* load `< 60 s`, reply latency `< 30 s`, tab RAM `< 1.75 GB`, `F5` reload `0 MB` re-downloaded, fresh-clone CLI `< 5 min` with exact Web App parity. Timings are measured on the author's primary Desktop reference machine (`>= 8 GB RAM`, broadband/fiber) with hardware specs recorded in `docs/reports/qa-execution-log.md`.
- **`QG2` · Physical Mobile, UI/A11y & Conditional `Q3_K_M` Safety Gate (`QA-05`–`QA-09`):**
  - **Covers:** `D1`, `D2`
  - **Command / Procedure:** Execute rapid friend-device protocol (`?diag=1` -> *MEMORY* -> *BRAIN* Mobile Guard / optional `Q3_K_M` -> Crash-Sentinel check) on physical iPhone (`QA-05`), plus Desktop/Tablet/Mobile layout, 1-Click Cold Landing, WCAG 2.2 AA keyboard/`prefers-reduced-motion`, and runtime recovery banners (`QA-06`–`QA-09`).
  - **Blocking Threshold (Pass/Fail):** All `QA-05` P0 checks pass (`MEMORY` playable, `SAFE_GUARD` Mobile Guard shown by default, Crash-Sentinel prevents reload loops); `Q3_K_M` promoted to R2 **only** if `0` Jetsam kills occur across 5 consecutive queries; zero nested scroll traps, `>= 44×44px` touch targets, and zero unhandled crashes in P1 browsers.
- **`QG3` · Code Freeze & Umbrella Hygiene Gate:**
  - **Covers:** `D1`, `D2`, `D3`
  - **Command / Procedure:** `npm run check:all` on frozen `main` branch.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `main` branch tagged/frozen for `B13` Pre-Submission audit and demo video capture.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D3` created/updated at their exact paths respecting `Git Policy` (`tracked` in Git; R2 `manifest.json` updated only if `Q3_K_M` passes both B5 and `QA-05`).
- [ ] Human-Operated sign-off: the `QA-01..QA-09` matrix is complete and every device substitution or device waiver is logged in `docs/reports/qa-execution-log.md` (`q3_k_m` stays `null` under any iPhone waiver).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0`, with every P0 row (`QA-01` through `QA-05` P0) marked **PASS** on real production assets.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (real production URL and real weights/seed used exclusively, zero unresolved P0 crashes or reload loops, strict `Q3_K_M` physical verification rule enforced, and all P1 findings resolved or documented in `README.md`).
- [ ] `main` branch frozen and handover ready to unblock final audit and Devpost submission in `step-b13-submission-release`.