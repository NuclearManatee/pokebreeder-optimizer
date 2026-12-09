---
id: "step-b08a-ui-eyes-mock"
title: "B08a · Web Scaffold & Give Me Eyes UI on MockBreederEngine"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b00-repo-compliance"
    - "step-b01-etl-relate"
    - "step-b02-core-dsl-solver"
  references_domains:
    - "domain-ui-decoupling"
    - "domain-ui-design-system"
    - "domain-solver-ranking"
    - "domain-infra-wasm-r2"
    - "domain-licensing-and-ip"
    - "domain-dsl-and-contracts"
    - "domain-schema-gen9-relate"
  produces_for:
    - "step-b08b-ui-eyes-wasm"
elevator_pitch: >
  Delivers the apps/web scaffold and Milestone 1a: the complete zero-LLM Eyes
  workbench on MockBreederEngine. It adds React/Vite/Tailwind v4 dependencies,
  branding SSOT, @theme tokens, the 3-breakpoint shell, 4-slot Hardware Bay,
  Service Manual and Machine Settings modals, SessionSettings versus
  ActiveQueryDraft stores, the ARIA 1.2 Guided Breeder, @xyflow/@dagre Graph
  Viewer with Result Cards, the read-only Cypher Console, and Playwright mock
  E2E. No WASM is wired here.
---

# B08a · Web Scaffold & Give Me Eyes UI on MockBreederEngine

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | UI/DSL decoupling, `BreederEnginePort` & state sync spec | `Domain Spec` | `domain-ui-decoupling` (`docs/domains/ui-decoupling.md` §§1–4) | Read §§1–4; confirm `SessionSettings` vs. `ActiveQueryDraft`, `GraphScene`, and zero-DSL rule. |
| `I1b` | Visual tokens, M1.3 Graph Viewer, ARIA 1.2 Combobox & WCAG 2.2 AA spec | `Domain Spec` | `domain-ui-design-system` (`docs/domains/ui-design-system.md` §§1–4) | Read §§1–4; confirm Tailwind v4 `@theme` cyan/cobalt workbench, non-WebGL `M1.3`, and zero nested `<button>`s. |
| `I1c` | Canonical interactive HTML/CSS/JS UI reference mockup | `Artifact` | `docs/asset/ui-mock.html` | Verify presence on disk; inspect layout, Service Manual modal, and Machine Settings modal. |
| `I2` | Full ranked `SolveResponse` & empty `[]` contract | `Domain Spec` | `domain-solver-ranking` (`docs/domains/solver-ranking.md` §§1–2) | Confirm *Eyes* renders 100% deduplicated `solutions` with `solutions[0]` highlighted. |
| `I3` | IP visual exclusions & centralized branding SSOT | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 2.2, 3.3) | Confirm zero sprites/cries/flavor text, self-hosted fonts, and `branding.ts` disclaimers. |
| `I4` | Canonical TS contracts, `TerminalSchema`, `GraphScene` mapper & `MockBreederEngine` | `Artifact` | `step-b02-core-dsl-solver` (`packages/core/src/{contracts,schema,ui-mapper,mock}/*`) | Verify `npm run typecheck` and `npm run test -w packages/core` pass with exit code `0`. |
| `I5` | Full Strict Gen 9 entity catalog | `Artifact` | `step-b01-etl-relate` (`packages/core/src/generated/catalog.ts`) | Verify `catalog.ts` compiles cleanly into `apps/web` bundle. |
| `I6` | Monorepo scaffold and `apps/web` workspace stub | `Artifact` | `step-b00-repo-compliance` (`package.json`, `apps/web/package.json`, `apps/web/src/main.ts`) | Verify `npm ci` and `npm run typecheck` pass on the scaffold. |

**Transitive/optional inputs:** `domain-infra-wasm-r2`, `domain-dsl-and-contracts`, and `domain-schema-gen9-relate` arrive through the contracts in `I4`; no browser worker is required in this block.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** The `apps/web` scaffold (React, Vite, Tailwind v4, `@xyflow/react`, `@dagrejs/dagre`, `@fontsource` dependencies, entry, routing), `tokens.css`, `branding.ts`, shell components, `sessionStore`, *Guided Breeder*, *Graph Viewer* + *Result Cards*, *Cypher Console*, and the mock Playwright E2E (`D1–D8`).
- **Out of Scope (Non-Goals):** `WorkerBreederEngine`, real RelateDB/WASM binding, and OPFS hydration (`B08b`); `wllama` and Brain chat (`B09a`–`B09b`); optional audio (`B10`–`B11`); editing `packages/core` DSL or solver rules.
- **Hard Invariants:**
  - **Zero DSL or Runtime Imports in React (`domain-ui-decoupling` §1):** React components never parse/build DSL strings and never import `@relate/*`, `packages/relate-node`, or `wllama`. All engine calls flow exclusively through `BreederEnginePort` (`MockBreederEngine` in this block).
  - **Strict `SessionSettings` vs. `ActiveQueryDraft` Separation (`domain-ui-decoupling` §3.1):** Machine Settings owns `localStorage` defaults (`allowMirrorHerb: false`, `allowDitto: true`, `forbidTrade: false`, `forbidEvoItems: false`, `maxHops: 3`); Guided Breeder tweaks and `[]` chips mutate only `ActiveQueryDraft` and call `solveStructured()` with zero LLM dependency.
  - **No Dynamic `pruned` Edges on `[]` in v1:** When `EngineTurnResult.kind === "empty"`, render the target node, `emptyReason`, and interactive active-constraint chips without computing discarded paths.
  - **Original Trade Dress, Zero WebGL, Zero CDN & Zero Nested Buttons (`domain-ui-design-system` §§1, 3.4):** Cyan/cobalt `BREEDER UNIT MK-I` workbench, `@xyflow/react` + `@dagrejs/dagre` DOM/SVG Graph Viewer, self-hosted `@fontsource` fonts (`COEP: require-corp`), zero sprites/cries/flavor text, and sibling `<button>` controls inside `role="group"` Hardware Bay slots.

### 2.2 Architecture, Data Flow & Integration Notes

`B08a` is the documented early-unlock phase: it runs in parallel with the ML and infrastructure tracks using `MockBreederEngine` from `B02` (`I1..I6 -> D1..D8`):

1. **Scaffold, Tokens & Branding (`D1`–`D3`):**
   - `D1` establishes the React entry, router, and every dependency; it is the single owner of `package.json` and the lockfile for the UI lanes.
   - `tokens.css` implements Tailwind v4 `@theme` and the 3-breakpoint layout (`>= 1024px` 2-column, `768–1023px` vertical stack, `< 768px` unified 4-tab `TERMINAL | GRAPH | GUIDED | CYPHER` switcher).
   - Shell renders the Left Deck single-shot shell (`ASK / CLEAR / STOP / ?`), 1-Click Cold Landing Hero CTA (`[ BOOT EYES + RUN SAMPLE CHAIN ]`, `CPU-B` lazy), slim 4-slot Hardware Bay (`MEM-A`, `CPU-B`, `OUT-C`, `IN-D` with sibling `[i]` Service Manual triggers), Right Deck Machine Settings strip/modal, `branding.ts` header/footer copy, OPFS vs. `EPHEMERAL RAM STORE` indicator slot, `Reduced Motion` toggle, and `?diag=1` link.
2. **State Architecture (`D4`):**
   - `sessionStore.ts` decouples `SessionSettings` from `ActiveQueryDraft`, displays yellow **`TURN OVERRIDE`** pills on `trace.activeOverrides` with one-click `[ Reset to Settings ]`, and attaches a fresh `AbortSignal` to every `solveStructured()` and `runReadOnlyCypher()` call.
3. **Three Eyes Surfaces (`D5`–`D7`):**
   - **Guided Breeder:** generic 5-widget renderer with ARIA 1.2 Combobox (`role="combobox"` + `role="listbox"`, max 8 ranked suggestions, regional/dimorphism pills), `visibleWhen`/`disabledWhen` conditional fields, and preset chips driven by `catalog.ts`.
   - **Graph Viewer & Result Cards:** `@xyflow/react` + `@dagrejs/dagre` deterministic intent layouts (`breeding_plan` LR DAG, `evolution_path` LR/TB Tree, `egg_bridge` 3-column Tripartite), `[+] [-] [FIT] [RESET]` controls, `>= 44×44px` node targets, anchored capability popover, `ResultCard[]` Top-1 + full selection, and `[]` constraint chips.
   - **Cypher Console:** parameterized read-only Cypher 25 execution via `runReadOnlyCypher()` with starter templates and `CompilerReadOnlyError` feedback.
4. **Mock End-to-End Suite (`D8`):** Playwright covers `solved` (multi-hop + Top-1 + full list), `empty` (`[]` chips), `SAFE_GUARD` mobile layout, and the Cypher Console against `MockBreederEngine`.

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/{package.json,index.html}`, `apps/web/src/main.tsx`, `apps/web/src/app/*` | `apps/web` | `tracked` | React/Vite/Tailwind v4 dependency ownership, entry, routing, test harness config. | `QG1`, `QG2` |
| `D2` | `apps/web/src/config/branding.ts` | `apps/web` | `tracked` | Single source of truth for title, subtitle, Nintendo/TPC non-affiliation, and local-storage notice. | `QG1`, `QG4` |
| `D3` | `apps/web/src/styles/tokens.css` & `apps/web/src/components/shell/*` (`TerminalShell.tsx`, `HardwareBay.tsx`, `ServiceManualModal.tsx`, `MachineSettingsModal.tsx`, `FooterDisclaimer.tsx`) | `apps/web` | `tracked` | Tailwind v4 `@theme` tokens, self-hosted `@fontsource` imports, 3-breakpoint shell, 4-slot Hardware Bay, modals. | `QG1`, `QG2` |
| `D4` | `apps/web/src/state/sessionStore.ts` | `apps/web` | `tracked` | `SessionSettings` (`localStorage`) vs. `ActiveQueryDraft` (`"Turn override"` badges, `"Reset to Settings"`, `AbortController`). | `QG1`, `QG2` |
| `D5` | `apps/web/src/components/eyes/GuidedTerminal.tsx` | `apps/web` | `tracked` | Declarative 5-widget renderer + `catalog.ts` autocomplete + presets driving `solveStructured()` with zero LLM. | `QG2` |
| `D6` | `apps/web/src/components/eyes/{GraphViewer.tsx,ResultCards.tsx}` | `apps/web` | `tracked` | Typographic/geometric subgraph (`Top-1` highlight + full `solutions` list + interactive `[]` constraint chips). | `QG2` |
| `D7` | `apps/web/src/components/eyes/CypherConsole.tsx` | `apps/web` | `tracked` | Interactive read-only Cypher 25 editor, starter queries, result table, and read-only guard feedback. | `QG2` |
| `D8` | `tests/e2e/eyes-mock-e2e.spec.ts` | Root (`tests/e2e/`) | `tracked` | Playwright suite for `solved`, `[]`, `SAFE_GUARD`, and Cypher against `MockBreederEngine`. | `QG2` |

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`–`D3` | Build, branding & settings reset check | `npm run build -w apps/web && npm run test -w apps/web -- src/components/shell` | Bundle builds; disclaimer and local-only disclosure render from `branding.ts`; *"Clear local cache / OPFS"* invokes the port's `clearAllCache()`. |
| `D4` | `SessionSettings` vs. `ActiveQueryDraft` isolation test | `npm run test -w apps/web -- src/state` | Per-turn overrides render `"Turn override"` badges without mutating `localStorage` `SessionSettings`; `"Reset to Settings"` restores defaults. |
| `D5`–`D8` | Component & Playwright E2E on `MockBreederEngine` | `npm run test -w apps/web` + `npx playwright test tests/e2e/eyes-mock-e2e.spec.ts` | Exercises `solved` (multi-hop + Top-1 + full list), `empty` (`[]` chips), `SAFE_GUARD` mobile layout, and the Cypher Console. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Strict Decoupling & Boundary Audit Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`
  - **Command / Procedure:** `npm run typecheck` + static import scan across `apps/web/src/components/` and `apps/web/src/state/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero imports of `@relate/*`, `packages/relate-node`, `wllama`, or `parseDsl` inside React components/state; all engine access via `BreederEnginePort`.
- **`QG2` · Parallel UI, Accessibility & Mobile `SAFE_GUARD` Suite (`MockBreederEngine`):**
  - **Covers:** `D3`–`D8`
  - **Command / Procedure:** Vitest + Playwright UI/a11y suite against `MockBreederEngine` (Desktop `16:9` + Mobile `9:16` `SAFE_GUARD` viewport + `prefers-reduced-motion`)
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass across ARIA 1.2 combobox, full `solutions` + Top-1 highlight, `[]` chips, Cypher Console, zero nested `<button>` violations in Hardware Bay, WCAG 2.2 AA contrast/`:focus-visible`/modal focus-trap/keyboard shortcuts (`/`, `Ctrl/Cmd+Enter`, `Escape`), `prefers-reduced-motion` animation disablement, and zero WebGL context creation in `M1.3`.
- **`QG4` · IP & Repo Hygiene Gate:**
  - **Covers:** `D1`–`D8`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero sprite/artwork URLs, zero *flavor text*, zero external font requests.

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D8` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git).
- [ ] `/THIRD_PARTY_NOTICES.md` is updated with `@xyflow/react`, `@dagrejs/dagre`, `@fontsource/chakra-petch`, and `@fontsource/ibm-plex-mono`.
- [ ] All Section 4.1 checks and blocking gates `QG1`, `QG2`, `QG4` pass with exit code `0`, certifying Milestone 1a (playable zero-LLM Eyes on `MockBreederEngine`).
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (zero DSL/WASM/Node imports in React, strict `SessionSettings` vs. `ActiveQueryDraft` separation, no dynamic `pruned` edges on `[]` in v1, purely typographic/geometric Graph Viewer, full `SAFE_GUARD` mobile parity).
- [ ] Handover ready to unblock `step-b08b-ui-eyes-wasm` (`D7`/`QG3`) and `step-b09a-ui-brain-local` (shell + stores).
