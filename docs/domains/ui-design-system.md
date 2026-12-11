---
id: "domain-ui-design-system"
title: "Domain · UI Design System, Responsive Layout, Graph Viewer & Accessibility"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-ui-decoupling"
      relation: "visualizes"
    - target: "domain-licensing-and-ip"
      relation: "constrained_by"
    - target: "domain-solver-ranking"
      relation: "renders_outputs_of"
    - target: "domain-infra-wasm-r2"
      relation: "surfaces_runtime_of"
    - target: "domain-audio-voice-ears"
      relation: "specifies_controls_for"
  produces_for:
    - "step-b08a-ui-eyes-mock"
    - "step-b08b-ui-eyes-wasm"
    - "step-b09a-ui-brain-local"
    - "step-b09b-ui-brain-promotion"
    - "step-b10-voice-tts"
    - "step-b11-ears-stt"
    - "step-b12-qa-cross-device"
elevator_pitch: >
  Defines PokéBreeder's visual design system, Tailwind CSS v4 @theme tokens, self-hosted
  COEP-safe typography, 3-breakpoint responsive workbench layout, non-WebGL Graph Viewer (M1.3)
  specification, ARIA 1.2 Guided Breeder combobox, runtime loading/recovery UX, WCAG 2.2 AA
  accessibility rules, and optional Phase 3 VOICE/SPEECH controls. Anchored on the canonical
  interactive reference mockup at docs/asset/ui-mock.html, it resolves all visual
  and interaction ambiguities for B08–B12 coding agents while strictly forbidding classic red
  Pokédex trade dress and protected franchise media.
---

# Domain · UI Design System, Responsive Layout, Graph Viewer & Accessibility

## 1. Scope & Normative Invariants

This document is the single source of truth for **visual design, layout geometry, component interaction, runtime UX states, and WCAG 2.2 AA accessibility** in `apps/web`. It complements `domain-ui-decoupling` (architectural contracts and state boundaries) and `domain-licensing-and-ip` (IP and branding constraints), and pairs directly with the canonical interactive HTML reference at **`docs/asset/ui-mock.html`**.

### Canonical Reference & Asset Hygiene
* **Canonical Visual & Interaction Reference:** `docs/asset/ui-mock.html` (self-contained HTML/CSS/JS prototype implementing the approved cyan/cobalt retro-anime workbench, single-shot terminal, oscilloscope tabs, Machine Settings modal, Service Manual modal pattern, and Diag / State Lab).
* **Illustrative Stub Content:** Sample trace strings inside `docs/asset/ui-mock.html` are illustrative UI stubs; normative DSL syntax (`key: value`, newline-delimited) is governed strictly by `contracts/dsl.gbnf` (`domain-dsl-and-contracts`).
* **Superseded & Rejected Exploration Assets:** Earlier AI concept images are historical exploration only. **`page-13-img-10.png` (red hinged chassis with blue circular lens) is explicitly REJECTED** because it infringes classic Kanto Pokédex trade dress (`domain-licensing-and-ip`); coding agents must never reference it.

### Non-Negotiable Invariants
1. **Original Hardware Trade Dress (No Primary Red):** The UI represents a pre-Pokédex breeding laboratory instrument (**`BREEDER UNIT MK-I`**) in a vibrant 1980s/90s retro-anime **cyan + cobalt blue** palette with cel-shaded ink borders. Red/crimson (`#F43F5E`) is restricted strictly to micro-accents (`STOP`, error indicators, active recording dot) and never used as a primary shell surface.
2. **Zero External CDN Assets (`COEP: require-corp`):** All fonts (`.woff2` via `@fontsource`, SIL OFL 1.1) and vector icons (inline SVG) are bundled locally in Vite. Zero external font stylesheets, zero Pokémon sprites/artwork, zero Pokémon cries, and zero Pokédex *flavor text*.
3. **Zero WebGL in the Graph Viewer (`M1.3`):** Graph rendering uses DOM/SVG (`@xyflow/react` + `@dagrejs/dagre`) and never allocates a WebGL context, avoiding VRAM and GPU-driver contention with `wllama v4.0` WebGPU inference.
4. **Zero Nested Interactive Controls & WCAG 2.2 AA Contrast:** Every text/background pair meets `>= 4.5:1` (`>= 3:1` for large text and UI boundaries); every hardware slot separates its activation button and `[i]` Service Manual trigger as sibling `<button>` elements inside `role="group"`.
5. **1-Click Cold Onboarding & Lazy BRAIN Download:** Cold landing renders `MEM-A` (*MEMORY*) in an `EJECTED` state with a single prominent Hero CTA (`[ BOOT MEMORY + RUN SAMPLE CHAIN ]`) so first-time visitors see a live breeding graph in one click, while `CPU-B` (*BRAIN*, ~533 MB) never downloads until explicitly activated by the user.

---

## 2. Core Contracts, Design Tokens & Layout Architecture

### 2.1 Tailwind CSS v4 `@theme` Design Tokens (`apps/web/src/styles/tokens.css`)

All surfaces, ink colors, borders, CRT monitors, and status indicators must consume these verified tokens (contrast checked against WCAG 2.2 AA):

```css
@theme {
  /* Outer Chassis & Cel-Shaded Framing */
  --color-chassis-bg: #0b111a;
  --color-chassis-surface: #111a27;
  --color-ink-border: #070b12;
  --shadow-cel-sm: 2px 2px 0 #070b12;
  --shadow-cel-md: 3px 3px 0 #070b12;

  /* Left Deck — Cyan Breeder Terminal (NEVER use white text on --color-deck-cyan) */
  --color-deck-cyan: #00a8b8;          /* Contrast with --color-ink-on-cyan: ~6.8:1 (AA Pass) */
  --color-deck-cyan-deep: #005f6b;     /* Contrast with --color-ink-light: ~6.7:1 (AA Pass) */
  --color-ink-on-cyan: #07131a;

  /* Right Deck — Cobalt Oscilloscope & Workspace */
  --color-deck-cobalt: #1b3b82;        /* Contrast with --color-ink-light: ~9.8:1 (AAA Pass) */
  --color-deck-cobalt-deep: #13295c;
  --color-ink-light: #f1f5f9;
  --color-ink-muted: #cbd5e1;

  /* Amber CRT Monitor (Single-Shot Terminal) */
  --color-crt-bg: #140e04;
  --color-crt-text: #ffb833;           /* Contrast on --color-crt-bg: ~10.9:1 (AAA Pass) */
  --color-crt-muted: #d99626;          /* Contrast on --color-crt-bg: ~7.4:1 (AAA Pass) */
  --color-crt-border: #664510;

  /* Phosphor-Green Oscilloscope (Graph, Cypher, Guided) */
  --color-scope-bg: #06160e;
  --color-scope-text: #4ade80;         /* Contrast on --color-scope-bg: ~10.7:1 (AAA Pass) */
  --color-scope-secondary: #86efac;
  --color-scope-grid: #133824;

  /* Semantic States, LEDs, Focus & Banners */
  --color-status-online: #22c55e;
  --color-status-warn: #facc15;        /* Focus ring & SAFE_GUARD bg; ink #0a0e14 (~12.7:1) */
  --color-status-error: #f43f5e;       /* Micro-accents ONLY (STOP, error badge, REC dot) */
  --color-status-off: #64748b;
  --color-ink-on-warn: #0a0e14;

  /* Self-Hosted COEP-Safe Font Stacks (SIL OFL 1.1) */
  --font-display: "Chakra Petch", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}

```

### 2.2 Typography Scale & Self-Hosted Font Policy

Install `@fontsource/chakra-petch` (weights `600`, `700`) and `@fontsource/ibm-plex-mono` (weights `400`, `500`, `700`) directly in `apps/web/package.json`. Do **not** use `Press Start 2P` (unreadable below `14px`) or `VT323` for body data.

| Role | Font Family | Size / Weight | Usage |
| --- | --- | --- | --- |
| **Hardware Deck Headers & Module Codes** | `--font-display` | `13px–16px` / `700` uppercase | `BREEDER UNIT MK-I`, `MEM-A`, `CPU-B`, modal headers, tab labels. |
| **App Title & Hero CTA** | `--font-display` | `18px–22px` / `700` | Header nameplate and 1-Click Cold Landing CTA. |
| **CRT Terminal & BRAIN Prose** | `--font-mono` | `13px–14px` / `400–500` (`lh: 1.55`) | User prompt, streaming prose, static `abstain` messages. |
| **Graph Labels, Cypher, `ResultCard[]`, Forms** | `--font-mono` | `12px–13px` / `400–700` | Node labels, Cypher table rows, combobox options, constraint chips. |
| **Telemetry & Legal Footer Disclaimer** | `--font-mono` | `11px–12px` / `400` (`lh: 1.45`) | Non-affiliation disclaimer, `OPFS` metrics, `manifest_version`. |

### 2.3 Three-Breakpoint Responsive Workbench Grid

| Viewport | Tailwind Breakpoint | Layout Structure | Hardware Bay (`4` Slots) | Right Deck Views |
| --- | --- | --- | --- | --- |
| **Desktop (`16:9`)** | `>= 1024px` (`lg:`) | 2-column grid (`grid-cols-[minmax(360px,44%)_1fr]`, `gap-3`). Left Deck (Single-Shot Terminal + Slim Bay) and Right Deck (Oscilloscope + Compact Machine Settings Strip) visible side-by-side. | Compact `2×2` or `4×1` slim slot strip directly under the amber CRT (no decorative Power/Dial/Battery chrome). | 3 WAI-ARIA tabs: `GRAPH VIEW`, `CYPHER CONSOLE`, `GUIDED BREEDER`. |
| **Tablet (`3:4`)** | `768px–1023px` (`md:`) | Single vertical column: Left Deck stacked above Right Deck so both Terminal and Oscilloscope remain visible with minimal scroll. | Single horizontal row (`grid-cols-4`). | Same 3 WAI-ARIA tabs + compact Machine Settings strip below. |
| **Mobile (`9:16`)** | `< 768px` (default) | Sticky compact Header + conditional `SAFE_GUARD` banner; unified 4-tab view switcher (`TERMINAL` · `GRAPH` · `GUIDED` · `CYPHER`) preventing nested vertical scroll. | Compact `2×2` grid (`min-h-[44px]` touch targets per button). | Selected view fills primary viewport; Machine Settings button opens full-height modal. |

### 2.4 Shell Zones, Hardware Module Bay & Service Manual Pattern

* **Top System Banner Rail (`0px` height when nominal):** Renders only active runtime warnings in priority order (§3.3).
* **Rich Header Bar:** App title + mandatory subtitle (*"An Unofficial Offline Breeding-Graph Terminal for Pokémon"* from `branding.ts`), clickable `LOCAL-ONLY · OPFS` / `EPHEMERAL RAM STORE` storage badge, `Reduced Motion` toggle, and `[ Diag ]` link (opening `?diag=1` snapshot or diagnostic modal).
* **Left Deck — Single-Shot Terminal:**
* Operates in **single-shot mode** (`[ ASK ]`, `[ CLEAR ]`, `[ STOP ]`, `[ ? ]`) without decorative Power/Dial/Battery controls.
* When `MEM-A` is `EJECTED`, displays the **Cold Landing Hero Card** with 1-click CTA **`[ BOOT MEMORY + RUN SAMPLE CHAIN ]`** plus 3–4 quick sample prompt chips (*Multi-Hop Chain*, *Mirror Herb 0-Hop*, *Empty `[]`*, *Abstain*).
* Displays collapsible read-only **`DSL -> Cypher`** trace strip (`QueryExecutionTrace`) with `activeOverrides` badges and per-stage `timingsMs`.


* **Slim 4-Slot Hardware Bay:**

| Slot ID | Diegetic Label | Underlying Subsystem | States |
| --- | --- | --- | --- |
| **`MEM-A`** | `Breeder ROM` | `@relate/relate-wasm` worker + OPFS / RAM fallback | `EJECTED` · `SEEDING` · `ONLINE (OPFS)` · `ONLINE (RAM)` · `ERROR` |
| **`CPU-B`** | `Wise-Core` (`Silly Brain` / `Smart Brain`) | `wllama v4.0` worker + `Qwen3.5-0.8B` GGUF + GBNF | `EJECTED` · `DOWNLOADING` · `RESUMABLE` · `WARMING` · `ONLINE` · `SAFE_GUARD` · `ERROR` |
| **`VOICE`** | `Synth-Out` *(Optional Phase 3)* | `SpeechSynthesis` + procedural Web Audio earcons | `STANDBY` · `MUTED` · `ONLINE` · `SPEAKING` · `UNAVAILABLE` |
| **`SPEECH`** | `Field Mic` *(Optional Phase 3)* | Push-to-talk `SpeechRecognition` | `STANDBY` · `UNPLUGGED` · `CONSENT_REQUIRED` · `LISTENING` · `LOCKED (BUSY)` · `UNAVAILABLE` |

* **Unified "Service Manual" Modal (`Inspect & Engage` / `Live Inspector`):** Every hardware slot `[i]` trigger, header badge, and secondary control opens a standardized technical modal:
* **When `EJECTED` (*Inspect & Engage*):** (1) *Under the Hood* architecture note, (2) *Live Preflight Diagnostics* (`tier`, OPFS quota, WebGPU/WASM backend, download size or `CACHED IN OPFS (0 MB)`), (3) Primary action (`[ INSERT & BOOT MODULE ]`, or on `SAFE_GUARD` / `Crash-Sentinel`: primary `[ STAY IN GUIDED MEMORY MODE ]` + secondary explicit `[ BOOT ANYWAY (EXPERIMENTAL) ]`).
* **When `ONLINE` (*Live Inspector*):** Live runtime metrics (`bootMs`, `tok/s`, `nodesVisited`, `contract_version`), active artifact hash, and `[ EJECT / UNLOAD ]` or `[ CLEAR CACHE ]`.


* **Right Deck — Compact Machine Settings Strip & Modal:**
* Displays read-only summary pills of effective constraints (`Max Hops: 3`, `Mirror Herb: OFF`, `Ditto: ON`, `Trade: OK`, `Evo Items: OK`) plus **`[ CONFIGURE SETTINGS ]`** button and conditional **`[ RESET TO SETTINGS ]`** button whenever `trace.activeOverrides.length > 0`.
* Clicking `[ CONFIGURE SETTINGS ]` opens the **Machine Settings Modal**, the sole UI surface permitted to mutate `localStorage` `SessionSettings` (`domain-ui-decoupling` §3.1).


* **Rich Footer Nameplate:** Live runtime telemetry (`wllama v4.0 · Q4_K_M · WebGPU/WASM · OPFS`), external links (`GitHub Repo`, `Devpost Relate Hackathon`, `RelateDB`, `PokéAPI`), `[ Licenses & Notices ]` modal trigger, `[ Clear OPFS ]` trigger, and the mandatory Nintendo / Creatures Inc. / GAME FREAK inc. / The Pokémon Company non-affiliation disclaimer (`branding.ts`).

---

## 3. Component Rules, Algorithms & Thresholds

### 3.1 Graph Viewer (`M1.3`) — Library, Layout & Interactions

* **Approved Library Stack (Zero WebGL):** **`@xyflow/react` (MIT)** for viewport pan/zoom/selection/custom nodes + **`@dagrejs/dagre` (MIT)** for deterministic layered layout. All nodes render as lightweight semantic HTML/SVG components styled to the Phosphor-Green Oscilloscope tokens.
* **Inference Pause Hook:** `GraphViewer` accepts `paused: boolean` bound to `BrainExecutionProfile.pauseGraphDuringInference`; when `true`, CSS pulse/edge-dash animations pause cleanly during `wllama` decode.
* **Deterministic Intent-Keyed Layouts (No Force-Directed Drift):**

| `BreederQueryIR.intent` | Layout Topology | Direction & Structure | Visual Semantics |
| --- | --- | --- | --- |
| **`breeding_plan`** | Directed Acyclic Graph (`dagre`) | `rankdir: "LR"` (`Donor -> [EggGroup] -> Bridge(s) -> Target`); `Move`/`Ability` badges anchored to donor/target nodes. | `active_path` edges in `#4ADE80` (`2.5px`, `100%` opacity); `alternative_path` edges at `30%` opacity (`dashed`). |
| **`evolution_path`** | Linear / Branching Tree (`dagre`) | `rankdir: "LR"` on Desktop/Tablet, `rankdir: "TB"` on Mobile; edges labeled with concise trigger (`Lv. 32`, `Water Stone`, `Friendship`). | Target stage highlighted with double phosphor ring; constraint-free vs. item/trade badges rendered from `node.badges`. |
| **`egg_bridge`** | Fixed 3-Column Tripartite Grid | Left: `EggGroup A`; Center: candidate bridge `:Pokemon` sorted by Evolutionary Friction ascending; Right: `EggGroup B`. | Selecting a bridge species highlights both `:IN_EGG_GROUP` spans simultaneously. |

* **Viewport Controls & Touch Ergonomics:**
* Corner oscilloscope toolbar: `[ + ]` (zoom in), `[ - ]` (zoom out), `[ FIT ]` (`fitView` with `16px` padding), `[ RESET ]` (restore default transform).
* Every interactive node guarantees a minimum **`44×44px`** clickable/touch target (WCAG 2.5.8).


* **Anchored Node Context Menu (DSL-Agnostic `GraphAction`):**
* Clicking a node (or pressing `Enter`/`Space` while focused) opens an anchored popover displaying **only** capabilities present in `GraphNodeVM.capabilities`: `Inspect`, `Set as Target` (`SET_TARGET`), `Exclude Pokémon` (`EXCLUDE_ENTITY`), or `Include Pokémon` (`INCLUDE_ENTITY`).
* Selecting a mutating action calls `applyGraphAction(activeQueryDraft, action)` -> `solveStructured()` without invoking `wllama`.


* **Multi-Path `ResultCard[]` Synchronization:**
* Ranked `ResultCard[]` strip below/beside the oscilloscope displays `solutions[0]` (*Top-1*) highlighted by default while exposing 100% of deduplicated solutions (`#1`, `#2`, `#3`...).
* Selecting any card dispatches `SELECT_PATH(path.id)`, updating `GraphScene.activePathId` locally (0 ms, zero solver re-execution).


* **Empty State `[]` Layout (No Dynamic `pruned` Edges in v1):**
* Renders the centered `Target` node with an amber dashed border (`#FACC15`), displays `solve.emptyReason`, and renders interactive **Active Constraint Chips** (e.g., `[ × Forbid Trade ]`, `[ × Forbid Evo Items ]`, `[ + Allow Mirror Herb ]`, `[ × Exclude: <slug> ]`). Clicking any chip toggles that constraint in `ActiveQueryDraft` and immediately re-runs `solveStructured()`.



### 3.2 Guided Terminal & ARIA 1.2 Combobox UX

* **Large-Catalog Autocomplete (~700 Pokémon / ~600 Moves):**
* Never use native `<select>` for Pokémon or Move fields. Implement an **ARIA 1.2 Combobox** (`role="combobox"`, `aria-autocomplete="list"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`) paired with `role="listbox"` / `role="option"` backed by `BreederEnginePort.searchCatalog(kind, query, 8)`.
* Rank matches by: (1) exact/prefix canonical name, (2) English alias match (`"Alolan Vulpix"` -> `vulpix-alola`), (3) substring match; bold/highlight matched characters.
* Keyboard behavior: `ArrowDown` / `ArrowUp` cycle options, `Enter` commits highlighted option, `Escape` closes listbox without clearing committed value.


* **Functional Variant Disambiguation:** Format option rows as `Label` + compact secondary pill for region/type/gender—e.g. `Vulpix` `[Fire]` vs. `Vulpix (Alola)` `[Ice · Everstone]`, `Wooper` `[Water/Ground]` vs. `Wooper (Paldea)` `[Poison/Ground]`, `Indeedee (Male)` `[♂ Only]` vs. `Indeedee (Female)` `[♀ Only]`.
* **Conditional Fields (`TerminalFieldDescriptor`):** Extend `TerminalFieldDescriptor` with optional `visibleWhen` and `disabledWhen` predicates evaluated against `ActiveQueryDraft` (e.g., `egg_bridge` reveals `Egg Group A` / `Egg Group B` and hides `Target` / `Move`; `evolution_path` reveals `From` / `To`). Apply a `120ms` opacity/height transition disabled under `prefers-reduced-motion`.
* **Turn Override Visibility:** Any field in `ActiveQueryDraft` whose effective value diverges from `SessionSettings` (`trace.activeOverrides`) displays a high-contrast yellow **`TURN OVERRIDE`** pill next to its label; **`[ Reset to Settings ]`** restores all defaults in one click without mutating `localStorage`.

### 3.3 Runtime Loading, Error & Recovery State Matrix (`INFRA-WASM`)

| Condition / State | Trigger Source | Visual Surface | User Copy & Required Actions |
| --- | --- | --- | --- |
| **In-App WebView** | `probeBootCapabilities().isInAppWebView` | Top Banner Rail (Priority 1, amber) | `"IN-APP BROWSER DETECTED — OPEN IN SYSTEM BROWSER FOR LOCAL AI"` + `[ Copy URL ]`. *MEMORY* stays playable. |
| **Post-Jetsam / LMK (`Crash-Sentinel`)** | `sessionStorage.brain_boot_state === "loading"` on boot | Top Banner Rail (Priority 2, amber) + `CPU-B` Modal | `"PREVIOUS SESSION INTERRUPTED BY BROWSER MEMORY LIMIT — SAFE MODE ACTIVE"`; blocks auto-load; modal offers primary `[ STAY IN GUIDED MEMORY MODE ]` + secondary `[ BOOT ANYWAY (EXPERIMENTAL) ]`. |
| **Iframe / No `crossOriginIsolated`** | `!self.crossOriginIsolated` | Top Banner Rail (Priority 3, amber) | `"SINGLE-THREAD MODE (SLOWER)"` + `[ Open in Full Tab ]`. |
| **Multi-Tab OPFS Lock** | `navigator.locks` (`'pokebreeder-storage'`) busy | Top Banner Rail (Priority 4, cyan/amber) + Header Badge | `"TERMINAL ALREADY ACTIVE IN ANOTHER TAB — EPHEMERAL RAM STORE"`; *MEMORY* boots cleanly in RAM. |
| **533 MB Cold Download (`CPU-B`)** | `ProgressBus` (`< 250 ms` heartbeat) | `CPU-B` Slot Bar + Service Manual Modal | Segmented progress bar showing `MB / 533 MB`, `MB/s`, `ETA`, phase (`Streaming to OPFS` -> `Checking GGUF header` -> `Warming up`), and `[ ABORT ]`. |
| **Interrupted / Aborted Download** | Network drop or user `[ ABORT ]` with `.part` in OPFS | `CPU-B` Slot (`RESUMABLE`) | Preserves `.part` offset; button switches to **`[ RESUME (xxx / 533 MB) ]`** via HTTP `Range: 206` + `If-Range: ETag`. |
| **Model Switch (`Silly` <-> `Smart`)** | User selects alternate `brainTier` | `CPU-B` Modal / Status Strip | Displays `"Purging stale OPFS model hash..."` before streaming the target GGUF so quota is never doubled. |
| **`CONTRACT_VERSION_MISMATCH`** | `EngineErrorCode` | `CPU-B` Error Card + Modal | `"Cached bundle out of date with app contract."` Primary CTA: **`[ CLEAR OPFS CACHE & RELOAD ]`**. |
| **`R2_UNREACHABLE`** | 5 s `HEAD` preflight timeout / CORS block | `CPU-B` Error Card + Banner | `"MODEL CDN UNREACHABLE (NETWORK / VPN) — USE GUIDED BREEDER (MEMORY)"`; primary CTA **`[ OPEN GUIDED BREEDER ]`**, secondary `[ Retry CDN Check ]`. |
| **WebGPU Watchdog / `device.lost`** | 12–15 s stall or fallback adapter rejected | Non-blocking Toast + Telemetry Strip | Auto-sets `localStorage['pokebreeder_gpu_blacklisted'] = '1'`, falls back silently to CPU WASM SIMD, displays `"WebGPU unavailable — switched to CPU WASM SIMD"`. |
| **`OOM_GUARD` / `WASM_TRAP`** | Worker allocation failure / trap | Terminal Error Card (zero page reload) | Cleanly terminates worker; offers `[ Retry Conservative Mode ]` and `[ Switch to Guided Breeder ]`. |
| **`QuotaExceededError`** | OPFS quota check `< 1.3×` artifact size | Top Banner + Storage Modal | `"INSUFFICIENT LOCAL STORAGE — CLEAR CACHE OR USE MEMORY"` + `[ Clear OPFS ]`. |

### 3.4 Accessibility (WCAG 2.2 AA) & Keyboard Shortcuts

* **Landmarks & Skip Navigation:** First focusable element is `<a href="#main-workbench" class="skip-link">Skip to main workbench</a>`. Page uses `<header>`, `<main id="main-workbench">`, `<section aria-labelledby="...">`, and `<footer>`.
* **Focus Indicator:** Global `:focus-visible { outline: 3px solid #facc15; outline-offset: 2px; }` on every interactive element (never `outline: none`).
* **Hardware Bay ARIA Pattern (Zero Nested Buttons):**
```html
<div role="group" aria-labelledby="slot-mem-title" class="module-slot">
  <button type="button" aria-pressed="true" aria-describedby="slot-mem-status">
    <span id="slot-mem-title">MEM-A · Breeder ROM</span>
    <span id="slot-mem-status">ONLINE (OPFS)</span>
  </button>
  <button type="button" aria-label="Open Technical Service Manual for MEM-A Breeder ROM">
    [i]
  </button>
</div>

```


* **Live Regions:** `aria-live="polite"` on `ProgressBus` download readout, terminal response container, and Phase 3 interim transcript strip; `aria-live="assertive"` on fatal errors and `Abort` confirmations.
* **Modal Dialog Contract:** All modals (*Service Manual*, *Machine Settings*, *Licenses*, *Diag*) implement `role="dialog" aria-modal="true" aria-labelledby="..."`, full `Tab`/`Shift+Tab` focus trapping, `Escape` and backdrop dismissal, and focus restoration to the invoking element.
* **Reduced Motion:** `@media (prefers-reduced-motion: reduce)` automatically disables CRT scanlines, phosphor flicker, LED pulse animations, and panel transitions; a manual header toggle mirrors the same `data-reduced-motion="true"` root attribute.
* **Keyboard Shortcut Map (Active only outside text inputs unless noted):**

| Shortcut | Scope | Action |
| --- | --- | --- |
| **`/`** | Global (outside inputs) | Focuses single-shot terminal prompt input. |
| **`Ctrl/Cmd + Enter`** | Prompt input / Cypher editor | Executes `[ ASK ]` or runs read-only Cypher query. |
| **`Escape`** | Global | Closes active modal, node popover, or combobox; if none open during inference, triggers `[ STOP / ABORT ]`. |
| **`ArrowLeft` / `ArrowRight` / `Home` / `End`** | Oscilloscope / Mobile Tabs | Standard WAI-ARIA tablist navigation. |
| **`ArrowUp` / `ArrowDown` / `Enter`** | Guided Breeder Combobox | Navigates and selects autocomplete entity options. |

### 3.5 Phase 3 *VOICE* & *SPEECH* UI Specification (`B10` / `B11`, Optional Stretch)

* **Feature-Flag Cut-Line (`VITE_ENABLE_PHASE3_VOICE=false` / `VITE_ENABLE_PHASE3_EARS=false`):** Slots `VOICE` and `SPEECH` remain visibly seated in the Hardware Bay in a disabled **`OPTIONAL HARDWARE · STANDBY`** state (zero broken buttons; clicking `[i]` explains that the module is disabled in this build).
* **Push-to-Talk Ergonomics (`SPEECH`, WCAG 2.5.7 Compliant):** Primary interaction is **`tap-to-toggle`** (single click/tap starts recording with `continuous = false` auto-stop on silence; second click/tap stops early). Optional `press-and-hold` may be layered without breaking tap-to-toggle.
* **Interim Transcript Preview:** Active capture displays a compact `aria-live="polite"` strip directly above the single-shot prompt showing italic interim speech (`Listening: "how do i pass dragon dance..."`). On finalization, the transcript fills the prompt input without auto-submitting blindly if the user wants to correct a Pokémon spelling, or submits via explicit `[ ASK ]`.
* **Inline `BROWSER CLOUD STT` Consent:** When `capabilities.ears.requiresCloudDisclosure === true`, the first tap on `SPEECH` opens an inline confirmation card inside the bay/modal: *"Your browser routes speech recognition through its cloud service. Graph traversal and local LLM stay 100% offline."* Microphone capture starts only after explicit user confirmation.
* **`busy-brain` & Anti-Feedback Locks:** While `wllama` is generating, `SPEECH` transitions to `disabled` with status **`LOCKED · BRAIN BUSY`**; starting `VOICE` speech automatically cancels active `SPEECH` capture.
* **iOS `SAFE_GUARD` *VOICE* Control:** When `capabilities.voice.allowAutoSpeakAfterInference === false`, auto-speak is off and every completed terminal answer renders an explicit **`[ Read aloud ]`** button that performs synchronous Safari `speechSynthesis` priming inside the tap handler.

---

## 4. Edge Cases, Failure Modes & Guardrails

* **White Text on Saturated Cyan Contrast Failure:** Rendering `#FFFFFF` on `#00A8B8` yields only ~`2.8:1` contrast (failing WCAG AA). Guardrail: enforce `--color-ink-on-cyan: #07131A` (`~6.8:1`) on `#00A8B8` surfaces, or use `--color-deck-cyan-deep: #005F6B` (`~6.7:1`) whenever light text (`#F1F5F9`) is required.
* **Nested `<button>` Inside Hardware Slot Cards:** Nesting the `[i]` Service Manual button inside a clickable slot `<button>` violates HTML5 validity and breaks screen-reader navigation. Guardrail: always render sibling `<button>` elements inside `<div role="group">`, audited in `B08a` unit tests.
* **WebGL Context Contention & Mobile GPU Crashes:** Introducing Sigma.js, Three.js, or a WebGL canvas for `M1.3` competes directly with `wllama` WebGPU buffers and increases iOS Jetsam risk. Guardrail: lock `M1.3` to `@xyflow/react` + `@dagrejs/dagre` (SVG/DOM only) and wire `paused` to `pauseGraphDuringInference`.
* **Nested Scroll Trap on Mobile Viewports:** Stacking an interactive pan/zoom graph above a chat terminal and a 4-slot bay on `< 768px` screens causes touch-scroll trapping. Guardrail: enforce the unified 4-tab mobile view switcher (`TERMINAL | GRAPH | GUIDED | CYPHER`) and expose explicit `[ + ] [ - ] [ FIT ]` buttons alongside touch gestures.
* **COEP Blocking External Fonts or Icons:** Importing Google Fonts or third-party SVG CDNs under `COEP: require-corp` silently breaks typography on Safari/Chrome. Guardrail: bundle `@fontsource/chakra-petch` and `@fontsource/ibm-plex-mono` locally and verify zero external asset requests in `B08a` `QG4`.
* **Silent `SessionSettings` Pollution via Guided Breeder or Graph Chips:** Allowing Guided Breeder edits or Empty `[]` constraint chips to mutate `localStorage` corrupts user defaults. Guardrail: mutate strictly `ActiveQueryDraft`, surface yellow **`TURN OVERRIDE`** pills, and restrict `localStorage` writes exclusively to the Machine Settings Modal.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b08a-ui-eyes-mock` (B08a):** Implements the web scaffold, `apps/web/src/styles/tokens.css`, `@fontsource` self-hosted fonts, the 3-breakpoint workbench shell, 1-Click Cold Landing CTA, slim 4-slot Hardware Bay (zero nested buttons), Service Manual modal pattern, Machine Settings modal, `@xyflow/react` + `@dagrejs/dagre` Graph Viewer (`M1.3`), ARIA 1.2 Guided Breeder combobox, and WCAG 2.2 AA compliance matching `docs/asset/ui-mock.html` against `MockBreederEngine`.
* **`step-b08b-ui-eyes-wasm` (B08b):** Binds the same shell to `WorkerBreederEngine` and the OPFS-hydrated RelateDB seed, proving real multi-hop queries and reload reuse without changing the visual contract.
* **`step-b09a-ui-brain-local` (B09a):** Wires `CPU-B` 533 MB resumable progress UI (`MB/s`, `ETA`, `Abort`/`Resume`), *Silly Brain* <-> *Smart Brain* OPFS GC notice, `SAFE_GUARD` Mobile Guard + `Crash-Sentinel` recovery banners, typed `EngineErrorCode` cards, and `TURN OVERRIDE` syncing into the Left Deck single-shot terminal on the authorized pilot GGUF.
* **`step-b09b-ui-brain-promotion` (B09b):** Re-validates those surfaces against the promoted R2 GGUFs and enforces the Chrome Desktop latency/RAM budget before Milestone 2 closes.
* **`step-b10-voice-tts` (B10):** Implements `VOICE` slot states (`STANDBY` / `ONLINE` / `SPEAKING`), iOS `SAFE_GUARD` manual **`[ Read aloud ]`** button, and Service Manual audio diagnostics behind `VITE_ENABLE_PHASE3_VOICE`.
* **`step-b11-ears-stt` (B11):** Implements `SPEECH` `tap-to-toggle` push-to-talk button, inline `BROWSER CLOUD STT` consent card, `aria-live="polite"` interim transcript strip, and `LOCKED · BRAIN BUSY` state behind `VITE_ENABLE_PHASE3_EARS`.
* **`step-b12-qa-cross-device` (B12):** Verifies Desktop (`16:9`), Tablet (`3:4`), and Mobile (`9:16`) responsive layouts, WCAG 2.2 AA contrast & keyboard navigation, `prefers-reduced-motion`, 1-Click onboarding, and all runtime banner/recovery flows across physical devices.
