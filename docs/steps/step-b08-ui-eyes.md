---
id: "step-b08-ui-eyes"
title: "B08 · Web App Shell & Give Me Eyes UI (Milestone 1)"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b00-repo-compliance"
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
    - "step-b07a-infra-wasm"
  references_domains:
    - "domain-ui-decoupling"
    - "domain-ui-design-system"
    - "domain-solver-ranking"
    - "domain-infra-wasm-r2"
    - "domain-licensing-and-ip"
    - "domain-dsl-and-contracts"
    - "domain-schema-gen9-relate"
  produces_for:
    - "step-b09-ui-brain"
    - "step-b10-voice-tts"
    - "step-b12-qa-cross-device"
elevator_pitch: >
  Delivers Milestone 1 (Give me eyes): PokéBreeder's progressive-disclosure retro terminal Web UI
  and zero-LLM interactive RelateDB workspace inside apps/web. Built strictly against
  BreederEnginePort, canonical BreederQueryIR, and geometric GraphScene view-models—first
  validated in parallel on MockBreederEngine and then bound to the real @relate/relate-wasm OPFS
  worker—it unlocks the typographic Graph Viewer, declarative Guided Terminal, read-only Cypher
  Console, and Settings modal with zero downloaded model weights. Full desktop and mobile
  SAFE_GUARD support ensures judges and players can inspect complete ranked Gen 9 breeding chains
  immediately upon opening the app.
---

# B08 · Web App Shell & Give Me Eyes UI (Milestone 1)

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | UI/DSL decoupling, `BreederEnginePort` & state sync spec | `Domain Spec` | `domain-ui-decoupling` (`docs/domains/ui-decoupling.md` §§1–4) | Read §§1–4; confirm `SessionSettings` vs. `ActiveQueryDraft`, `GraphScene`, and zero-DSL rule. |
| `I1b` | Visual tokens, M1.3 Graph Viewer, ARIA 1.2 Combobox & WCAG 2.2 AA spec | `Domain Spec` | `domain-ui-design-system` (`docs/domains/ui-design-system.md` §§1–4) | Read §§1–4; confirm Tailwind v4 `@theme` cyan/cobalt workbench, non-WebGL `M1.3`, and zero nested `<button>`s. |
| `I1c` | Canonical interactive HTML/CSS/JS UI reference mockup | `Artifact` | `docs/asset/ui-mock.html` | Verify presence on disk; inspect layout, Service Manual modal, and Machine Settings modal. |
| `I2` | Full ranked `SolveResponse` & empty `[]` contract | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§1–2) | Confirm *Eyes* renders 100% deduplicated `solutions` with `solutions[0]` highlighted. |
| `I3` | RelateDB WASM worker, `ProgressBus` & OPFS cache lifecycle | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§3.1–3.3) | Confirm `in-memory` multi-tab banner, `< 250 ms` heartbeats, and *"Clear local cache / OPFS"*. |
| `I4` | IP visual exclusions & centralized branding SSOT | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 2.2, 3.3) | Confirm zero sprites/cries/flavor text, self-hosted fonts, and `branding.ts` disclaimers. |
| `I5` | Canonical TS contracts, `TerminalSchema`, `GraphScene` mapper & `MockBreederEngine` | `Artifact` | `step-b02-core-dsl-solver` (`packages/core/src/{contracts,schema,ui-mapper,mock}/*`) | Verify `npm run typecheck` and `npm run test -w packages/core` pass with exit code `0`. |
| `I6` | Full Strict Gen 9 entity catalog | `Artifact` | `step-b01-etl-relate` (`packages/core/src/generated/catalog.ts`) | Verify `catalog.ts` compiles cleanly into `apps/web` bundle. |
| `I7` | Real `@relate/relate-wasm` worker, OPFS streamer & `manifest.ts` | `Artifact` | `step-b07a-infra-wasm` (`apps/web/src/infra/*`) | Verify `B07a` `QG1`–`QG3` pass (parallel UI build starts on `MockBreederEngine` from `I5` first). |

---

**Transitive/optional inputs:** `step-b00-repo-compliance` (scaffold), `domain-dsl-and-contracts` and `domain-schema-gen9-relate` (via `I5`/`I7`).

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Building the cyan/cobalt `BREEDER UNIT MK-I` workbench (`apps/web`), `apps/web/src/styles/tokens.css` (`@theme` + self-hosted `@fontsource/chakra-petch` & `@fontsource/ibm-plex-mono`), `apps/web/src/config/branding.ts`, state stores (`SessionSettings` in `localStorage` + ephemeral `ActiveQueryDraft`), the 5-widget *Guided Breeder* + ARIA 1.2 Combobox, Service Manual / Live Inspector modals, non-WebGL *Graph Viewer* (`@xyflow/react` + `@dagrejs/dagre`) + *Result Cards* (Top-1 + 100% deduplicated `solutions`), *Cypher Console*, Machine Settings modal (*Local-Only & Storage*, diagnostics, *"Clear local cache / OPFS"*), and `WorkerBreederEngine` (*Eyes* path binding `packages/core` to `relate.worker.ts`).
- **Out of Scope (Non-Goals):** Loading `wllama` or wiring *Give me brain* chat streaming and *Silly Brain* <-> *Brain Plus* toggle (`B09`); optional Phase 3 TTS/STT audio modules (`B10`–`B11`); editing `packages/core` DSL or solver rules (`B02`).
- **Hard Invariants:**
  - **Zero DSL or Runtime Imports in React (`domain-ui-decoupling` §1):** React components never parse/build DSL strings and never import `@relate/*`, `packages/relate-node`, or `wllama`. All engine calls flow exclusively through `BreederEnginePort` (`MockBreederEngine` -> `WorkerBreederEngine`).
  - **Strict `SessionSettings` vs. `ActiveQueryDraft` Separation (`domain-ui-decoupling` §3.1):** Machine Settings modal owns `localStorage` defaults (`allowMirrorHerb: false`, `allowDitto: true`, `forbidTrade: false`, `forbidEvoItems: false`, `maxHops: 3`); Guided Breeder tweaks and `[]` chips mutate only `ActiveQueryDraft` and call `solveStructured()` with zero LLM dependency.
  - **No Dynamic `pruned` Edges on `[]` in v1:** When `EngineTurnResult.kind === "empty"`, render the target node, `emptyReason`, and interactive active-constraint chips without computing discarded paths.
  - **Original Trade Dress, Zero WebGL, Zero CDN & Zero Nested Buttons (`domain-ui-design-system` §§1, 3.4):** Cyan/cobalt `BREEDER UNIT MK-I` workbench (no primary red surfaces or `page-13-img-10.png` Pokédex trade dress), `@xyflow/react` + `@dagrejs/dagre` DOM/SVG Graph Viewer (no WebGL context), self-hosted `@fontsource` fonts (`COEP: require-corp`), zero sprites/cries/*flavor text*, and sibling `<button>` controls inside `role="group"` Hardware Bay slots.

### 2.2 Architecture, Data Flow & Integration Notes

`B08` executes in two phases—parallel UI development against `MockBreederEngine` (`D1–D6` + `QG1–QG2` can start right after `B00 + B02`), followed by swap-in of `relate.worker.ts` (`D7` + `QG3` wait for `B01 + B07a`; `I1..I8 -> D1..D8`)—conforming to `domain-ui-design-system` §§2–3 and `docs/asset/ui-mock.html`:

1. **Responsive Workbench Shell, Tokens & Branding (`D1`, `D2`):**
   - Implements `tokens.css` (Tailwind v4 `@theme`) and 3-breakpoint layout (`>= 1024px` 2-column, `768–1023px` vertical stack, `< 768px` unified 4-tab switcher `TERMINAL | GRAPH | GUIDED | CYPHER`).
   - Renders Left Deck single-shot shell (`ASK / CLEAR / STOP / ?`, no decorative Power/Dial/Battery chrome), 1-Click Cold Landing Hero CTA (`[ BOOT EYES + RUN SAMPLE CHAIN ]`, keeping `CPU-B` lazy), slim 4-slot Hardware Bay (`MEM-A`, `CPU-B`, `OUT-C`, `IN-D` with sibling `[i]` Service Manual triggers), and Right Deck compact Machine Settings strip expanding into the Machine Settings Modal.
   - Surfaces `branding.ts` header/footer copy, `OPFS` vs. `EPHEMERAL RAM STORE` indicator, `Reduced Motion` toggle, and `?diag=1` link.
2. **State Architecture (`D3` — `apps/web/src/state/`):**
   - Decouples `SessionSettings` from `ActiveQueryDraft` (displaying yellow **`TURN OVERRIDE`** pills on `trace.activeOverrides` + one-click `[ Reset to Settings ]`), attaching a fresh `AbortSignal` to every `solveStructured()` and `runReadOnlyCypher()` call.
3. **Three *Eyes* Inspection Surfaces (`D4`, `D5`, `D6`):**
   - **Guided Breeder (`D4`):** Generic 5-widget renderer with **ARIA 1.2 Combobox** (`role="combobox"` + `role="listbox"`, max 8 ranked suggestions, regional/dimorphism pills), `visibleWhen`/`disabledWhen` conditional fields, and preset chips.
   - **Graph Viewer (`M1.3`) & *Result Cards* (`D5`):** `@xyflow/react` + `@dagrejs/dagre` deterministic intent layouts (`breeding_plan` LR DAG, `evolution_path` LR/TB Tree, `egg_bridge` 3-column Tripartite), `[+] [-] [FIT] [RESET]` controls, `>= 44×44px` node targets, anchored node capability popover, `ResultCard[]` Top-1 + full selection, and `[]` constraint chips.
   - **Read-Only *Cypher Console* (`D6`):** Parameterized read-only Cypher 25 execution via `runReadOnlyCypher()` with starter templates and `CompilerReadOnlyError` feedback.
4. **Real RelateDB WASM Adapter (`D7` — `WorkerBreederEngine` *Eyes* Engine):**
   - Implements `BreederEnginePort` over `catalog.ts` (`B01`), `packages/core` (`B02`), and `relate.worker.ts` (`B07a`), swapping out `MockBreederEngine` at the app root.

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/config/branding.ts` | `apps/web` | `tracked` | Single source of truth for app title, subtitle, Nintendo/TPC non-affiliation copy, and local-storage notice. | `QG1`, `QG4` |
| `D2` | `apps/web/src/styles/tokens.css` & `apps/web/src/components/shell/*` (`TerminalShell.tsx`, `HardwareBay.tsx`, `ServiceManualModal.tsx`, `MachineSettingsModal.tsx`, `FooterDisclaimer.tsx`) | `apps/web` | `tracked` | Tailwind CSS v4 `@theme` tokens, self-hosted `@fontsource` imports, 3-breakpoint shell, 4-slot Hardware Bay, Service Manual & Machine Settings modals. | `QG1`, `QG2` |
| `D3` | `apps/web/src/state/sessionStore.ts` | `apps/web` | `tracked` | Separated `SessionSettings` (`localStorage`) vs. `ActiveQueryDraft` (`"Turn override"` badges, `"Reset to Settings"`, `AbortController`). | `QG1`, `QG2` |
| `D4` | `apps/web/src/components/eyes/GuidedTerminal.tsx` | `apps/web` | `tracked` | Declarative 5-widget renderer + `catalog.ts` autocomplete + presets driving `solveStructured()` with zero LLM. | `QG2`, `QG3` |
| `D5` | `apps/web/src/components/eyes/{GraphViewer.tsx,ResultCards.tsx}` | `apps/web` | `tracked` | Typographic/geometric subgraph (`Top-1` highlight + full `solutions` list + interactive `[]` constraint chips). | `QG2`, `QG3` |
| `D6` | `apps/web/src/components/eyes/CypherConsole.tsx` | `apps/web` | `tracked` | Interactive read-only Cypher 25 editor, starter queries, result table, and read-only guard feedback. | `QG2`, `QG3` |
| `D7` | `apps/web/src/engine/workerBreederEngine.ts` | `apps/web` | `tracked` | Production `BreederEnginePort` binding `packages/core` + `catalog.ts` + `relate.worker.ts` (`@relate/relate-wasm` OPFS). | `QG1`, `QG3` |
| `D8` | `tests/e2e/eyes-e2e.spec.ts` | Root (`tests/e2e/`) | `tracked` | Playwright E2E suite testing Eyes against `MockBreederEngine` (solved, `[]`, `SAFE_GUARD`, Cypher) and the real OPFS seed in `LOCAL-TEST-LAB`. | `QG2`, `QG3` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2` | Branding, zero-CDN & Settings reset check | `npm run test -w apps/web -- src/components/shell` | Disclaimer & local-only disclosure render from `branding.ts`; *"Clear local cache / OPFS"* invokes `clearAllCache()`. |
| `D3` | `SessionSettings` vs. `ActiveQueryDraft` isolation test | `npm run test -w apps/web -- src/state` | Per-turn overrides render `"Turn override"` badges without mutating `localStorage` `SessionSettings`; `"Reset to Settings"` restores defaults. |
| `D4`, `D5`, `D6`, `D8` | Component & Playwright E2E on `MockBreederEngine` | `npm run test -w apps/web` + `npx playwright test tests/e2e/eyes-e2e.spec.ts` | Exercises `solved` (multi-hop + Top-1 highlight + full list), `empty` (`[]` constraint chips), `SAFE_GUARD` mobile layout, and Cypher Console. |
| `D7` | Real `@relate/relate-wasm` OPFS integration test | Playwright E2E against `LOCAL-TEST-LAB` (`https://app.test`) | Hydrates real `pokedex-seed-<hash>.json.gz` into OPFS, runs multi-hop Guided Terminal & Cypher Console queries with zero errors. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Strict Decoupling & Boundary Audit Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D7`
  - **Command / Procedure:** `npm run typecheck` + static import scan across `apps/web/src/components/` and `apps/web/src/state/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero imports of `@relate/*`, `packages/relate-node`, `wllama`, or `parseDsl` inside React components/state; all engine access via `BreederEnginePort`.
- **`QG2` · Parallel UI, Accessibility & Mobile `SAFE_GUARD` Suite (`MockBreederEngine`):**
  - **Covers:** `D2`, `D3`, `D4`, `D5`, `D6`, `D8`
  - **Command / Procedure:** Run Vitest + Playwright UI/a11y suite against `MockBreederEngine` (Desktop `16:9` + Mobile `9:16` `SAFE_GUARD` viewport + `prefers-reduced-motion`).
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass across ARIA 1.2 combobox, full `solutions` + Top-1 highlight, `[]` chips, Cypher Console, zero nested `<button>` violations in Hardware Bay, WCAG 2.2 AA contrast/`:focus-visible`/modal focus-trap/keyboard shortcuts (`/`, `Ctrl/Cmd+Enter`, `Escape`), `prefers-reduced-motion` animation disablement, and zero WebGL context creation in `M1.3`.
- **`QG3` · Milestone 1 Real RelateDB WASM End-to-End Gate:**
  - **Covers:** `D4`, `D5`, `D6`, `D7`, `D8`
  - **Command / Procedure:** Run Playwright E2E with `WorkerBreederEngine` wired to real `pokedex-seed-<hash>.json.gz` (`B01`) + `relate.worker.ts` (`B07a`).
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; cold *Give me eyes* hydration succeeds cleanly, multi-hop Egg Move query returns identical ranked donors to `data/pokedex.rl`, reload (`F5`) reuses OPFS (`0 MB` re-downloaded), and zero `COEP` blocked-asset errors occur.
- **`QG4` · IP & Repo Hygiene Gate:**
  - **Covers:** `D1`–`D8`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero sprite/artwork URLs, zero *flavor text*, zero external font requests.

---

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D8` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git).
- [ ] `/THIRD_PARTY_NOTICES.md` is updated with `@xyflow/react`, `@dagrejs/dagre`, `@fontsource/chakra-petch`, and `@fontsource/ibm-plex-mono`.
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG4` pass with exit code `0`, certifying Milestone 1 (*Give me eyes*) playable end-to-end with zero LLM dependency.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (zero DSL or WASM/Node imports in React, strict `SessionSettings` vs. `ActiveQueryDraft` separation, no dynamic `pruned` edges on `[]` in v1, purely typographic/geometric Graph Viewer, full `SAFE_GUARD` mobile parity).
- [ ] Handover ready to unblock `step-b09-ui-brain`, `step-b10-voice-tts`, and `step-b12-qa-cross-device`.