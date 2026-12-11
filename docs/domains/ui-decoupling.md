---
id: "domain-ui-decoupling"
title: "Domain · UI/DSL Decoupling, Guided Terminal & Graph View-Model"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-licensing-and-ip"
      relation: "constrained_by"
    - target: "domain-dsl-and-contracts"
      relation: "shares_ir_with"
    - target: "domain-solver-ranking"
      relation: "renders_outputs_of"
    - target: "domain-infra-wasm-r2"
      relation: "consumes_runtime_from"
    - target: "domain-audio-voice-ears"
      relation: "integrates_optionally_with"
    - target: "domain-ui-design-system"
      relation: "visualized_by"
  produces_for:
    - "step-b02-core-dsl-solver"
    - "step-b08a-ui-eyes-mock"
    - "step-b08b-ui-eyes-wasm"
    - "step-b09a-ui-brain-local"
    - "step-b09b-ui-brain-promotion"
    - "step-b11-ears-stt"
    - "step-b12-qa-cross-device"
elevator_pitch: >
  Defines the TypeScript architectural boundary separating PokéBreeder's React Web UI (MEMORY,
  Guided Terminal, Graph Viewer, and BRAIN chat) from flat DSL syntax, Cypher compilation, and
  WASM workers. By anchoring both manual controls and LLM outputs on a canonical BreederQueryIR,
  declarative TerminalFieldDescriptor widgets, purely geometric GraphScene view-models, and an
  injectable BreederEnginePort backed by a deterministic MockBreederEngine, frontend development
  proceeds in parallel with solver and ML milestones. Clear separation of persistent
  SessionSettings from per-turn overrides ensures consistent UX across Desktop and iOS SAFE_GUARD
  fallback without leaking RelateDB or wllama internals into React components.
---

# Domain · UI/DSL Decoupling, Guided Terminal & Graph View-Model

## 1. Scope & Normative Invariants

This document is the single source of truth for decoupling `apps/web` (React UI, *MEMORY* Graph Viewer, *Guided Terminal*, *Cypher Console*, Settings modal, and *BRAIN* chat) from `packages/core` internals (`CORE.1` flat DSL syntax, `CORE.2` Cypher compilation, `CORE.3-R` solver) and browser WASM workers (`INFRA-WASM`). Its primary goal is enabling `step-b08a-ui-eyes-mock` (B08a) to build, animate, and E2E-test the entire interface in parallel with `B01`–`B07a2` without rework when DSL phrasing or solver internals evolve.

### Non-Negotiable Invariants
1. **DSL Is Never UI State:** `apps/web` must never construct, parse, tokenize, or validate flat DSL strings or Cypher queries. Both manual *Guided Terminal* inputs and LLM-generated DSL converge on the canonical `BreederQueryIR` object in `packages/core/src/contracts/`.
2. **Zero Direct Runtime Imports in React:** `apps/web` components never import `@relate/relate`, `@relate/relate-wasm`, `wllama`, or `packages/relate-node`. All data operations flow through an injected `BreederEnginePort` interface plus the unified `ProgressBus`.
3. **Pure Core Solver Envelope Split (`EngineTurnResult`):** The core `SolveResponse` contract from `domain-solver-ranking` (`CORE.3-R`) remains UI-agnostic so it serves Node CLI, `tools/synth`, and `tools/eval` identically. UI view-models (`GraphScene`, `ResultCard[]`), execution traces, static `abstain` messages, and typed runtime errors are carried in the application-level `EngineTurnResult` envelope.
4. **No Dynamic `pruned` Graph Edges in v1:** When `status === "empty"` (`solutions: []`), the solver performs zero constraint relaxation and computes zero discarded candidate paths. The Graph Viewer displays the target node, clickable active-constraint chips, and `emptyReason`.
5. **Strict Visual & IP Compliance (`domain-licensing-and-ip`):** `GraphNodeVM` and UI result cards are purely typographic and geometric (zero sprite/artwork URLs, zero Pokédex *flavor text*). Branding and non-affiliation copy are centralized in `apps/web/src/config/branding.ts`, rendered inside an original retro terminal shell (no classic red Kanto Pokédex trade dress) with zero ads or trackers.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 Four Decoupling Patterns (`packages/core/src/contracts/`)

All four contract modules live in `packages/core/src/contracts/` with **zero** Node, DOM, WASM, or RelateDB dependencies, verified globally via `npm run typecheck` (`tsc --noEmit`):

1. **Pattern A — Canonical Query IR (`query-ir.ts`):**
   * **BRAIN flow:** `user_text -> wllama + contracts/dsl.gbnf -> flat DSL -> parseDsl() -> BreederQueryIR -> Cypher + Solver`.
   * **Guided Terminal / iOS `SAFE_GUARD` flow:** `UI controls -> BreederQueryIR -> Cypher + Solver` (with optional `formatDsl(ir, sessionSettings)` solely to populate the read-only trace).
   * Any iteration on DSL keywords, polarity wording, or field ordering touches only `parseDsl()` / `formatDsl()` inside `packages/core`—zero edits in `apps/web`.
2. **Pattern B — Declarative Guided Terminal (`terminal-schema.ts`):**
   * `packages/core` exports `TerminalFieldDescriptor[]` and `TerminalPreset[]` driving a generic 5-widget React renderer (`entity-single`, `entity-multi`, `boolean-flag`, `enum-select`, `number-range`) backed by an abstract `CatalogProvider`.
   * Descriptors carry **conditional visibility rules** keyed on `intent` and `breeding_plan` sub-mode (`target_plan`, `hatch_booster`, `nature_lookup`), preventing flat-form clutter or invalid combinations (e.g., hiding `move` on `evolution_path` or `target` on `egg_bridge`).
   * Frozen `CORE.1` field rules (frozen CORE.1 contract): `partnerPokemon` (`partner:` in `breeding_plan` `target:` branch) is optional and mutually exclusive with `move:`, `ability:`, `nature*`, `mirror_herb:`, and `exclude:`; `natureUp` / `natureDown` (`"attack" | "defense" | "sp_atk" | "sp_def" | "speed"`) are valid in both `target:` and Pure Nature Lookup branches (individually or paired) and mutually exclusive with named `nature:`. Base `TerminalFieldDescriptor` fields: `id`, `section` (`'target' | 'requirements' | 'constraints'`), `label`, `control` (`'entity-single' | 'entity-multi' | 'boolean-flag' | 'enum-select' | 'number-range'`), `catalog?`, `required?`, `defaultValue`, `description?`, plus optional `visibleWhen` and `disabledWhen` predicates evaluated against `ActiveQueryDraft` (`domain-ui-design-system` §3.2):
   ```ts
   visibleWhen?: (draft: ActiveQueryDraft) => boolean;
   disabledWhen?: (draft: ActiveQueryDraft) => boolean;
   ```
3. **Pattern C — `BreederEnginePort` & `MockBreederEngine` (`engine-port.ts` + `packages/core/src/mock/`):**
   * `apps/web` binds exclusively to `BreederEnginePort`. During parallel B08a development, the app mounts a deterministic `MockBreederEngine` seeded with ~15–20 iconic Gen 9 Pokémon fixtures (e.g., Squirtle, Horsea, Axew, Eevee, Espeon, Pichu, Vulpix-Alola, Wooper-Paldea, Ditto) that simulates:
     * Progressive boot of *MEMORY* and *BRAIN* with realistic `ProgressBus` heartbeats (`< 250 ms`).
     * *Silly Brain* vs. *Smart Brain* toggle contrast (coarse/erroneous output on *Silly*, grounded Top-1 output on *Smart*).
     * All four `EngineTurnResult` outcomes (`solved`, `empty`, `abstained` via the real static refusal pool, and typed `error` states).
     * Configurable `BootCapabilities` / `BrainExecutionProfile` overrides (including iOS `SAFE_GUARD` Mobile Guard mode surfacing *Guided Terminal* as the primary flow).
   * Switching to production swaps only the root provider from `MockBreederEngine` to `WorkerBreederEngine`.
4. **Pattern D — Opaque Live Transparency Trace (`QueryExecutionTrace`):**
   * Live chat transparency (*DSL → Cypher → Subgraph*) renders `trace.dslText` and `trace.cypherQuery` strictly as read-only syntax-highlighted strings plus structured `activeOverrides` badges and `timingsMs` (`llm?`, `compile`, `db`, `solve`), without parsing internal grammar rules in React.

### 2.2 Responsibility Boundary Matrix

| Responsibility | Known by `apps/web` (UI)? | Canonical Owner |
| :--- | :---: | :--- |
| `SessionSettings`, `ActiveQueryDraft`, `BreederQueryIR` | **Yes** (read/write via Settings & Guided Terminal) | `packages/core/src/contracts/query-ir.ts` |
| `TerminalFieldDescriptor[]` & `TerminalPreset[]` | **Yes** (read-only schema driving Guided Terminal) | `packages/core/src/contracts/terminal-schema.ts` |
| `CatalogItem` (`id`, `label`, `kind`, `tags`) | **Yes** (autocomplete, chips, geometric badges) | `packages/core` (mock fixture in B08a, then `generated/catalog.ts` from B01) |
| `EngineTurnResult`, `GraphScene`, `ResultCard[]`, `QueryExecutionTrace` | **Yes** (rendering results, subgraph, live trace) | `packages/core/src/contracts/engine-port.ts` & `graph-vm.ts` |
| `BootCapabilities`, `BrainExecutionProfile`, `ProgressBus` (impl), OPFS cache controls | **Yes** (LEDs, progress bars, Mobile Guard, Settings gear) | `apps/web/src/infra/` (`domain-infra-wasm-r2`; TS interface `ProgressEvent`/`ProgressBus` in `packages/core/src/contracts/engine-port.ts`) |
| Flat DSL syntax & `contracts/dsl.gbnf` | **No** (opaque `trace.dslText` string only) | `contracts/` + `packages/core/src/dsl/` |
| Fuzzy entity matching & alias normalization | **No** | `packages/core/src/dsl/` |
| Cypher compilation, `.rl` labels/edges, read-only guard | **No** (opaque `trace.cypherQuery` string only) | `packages/core/src/compiler/` |
| Deduplication, 5-key ranking, `BrainTop1Payload` (`K = 1`) | **No** | `packages/core/src/solver/` (`domain-solver-ranking`) |
| Task A/B system prompts, `wllama` params (`disablePromptCache`, `enable_thinking=False`) | **No** (read-only diagnostic flags only) | `contracts/prompts.json` + BRAIN Worker |

### 2.3 Application Envelope & Port Signatures (`packages/core/src/contracts/engine-port.ts`)

```ts
export type EngineErrorCode =
  | "CONTRACT_VERSION_MISMATCH"
  | "ENTITY_UNRESOLVED"
  | "WASM_TRAP"
  | "OOM_GUARD"
  | "R2_UNREACHABLE"
  | "ABORTED";

export interface QueryExecutionTrace {
  origin: "brain" | "guided-terminal" | "preset";
  dslText: string | null;            // opaque read-only string
  cypherQuery: string | null;        // opaque read-only string
  cypherParams?: Record<string, unknown>;
  activeOverrides: (keyof BreederQueryIR["overrides"])[];
  timingsMs: { llmTaskA?: number; compile: number; db: number; solve: number; llmTaskB?: number };
}

export type EngineTurnResult =
  | {
      kind: "solved";
      query: BreederQueryIR;         // effective IR syncing Guided Terminal
      solve: SolveResponse;          // CORE.3-R full deduplicated solutions + Top-1 payload
      graph: GraphScene;             // typographic/geometric Graph Viewer VM
      cards: ResultCard[];           // structured MEMORY cards (playable without LLM)
      trace: QueryExecutionTrace;
      prose?: string;                // populated on BRAIN turns only
    }
  | {
      kind: "empty";
      query: BreederQueryIR;
      solve: SolveResponse;          // status: "empty", solutions: [], emptyReason
      graph: GraphScene;             // target node + active-constraint chips + emptyReason
      trace: QueryExecutionTrace;
      prose?: string;
    }
  | {
      kind: "abstained";
      query: BreederQueryIR;
      reason: AbstainReason;
      staticMessage: string;         // deterministic entry from static ~12-template pool
      trace: QueryExecutionTrace;    // cypherQuery: null, zero RelateDB/Task B calls
    }
  | {
      kind: "error";
      errorCode: EngineErrorCode;
      message: string;
      trace?: QueryExecutionTrace;
    };

export interface BreederEnginePort {
  getTerminalSchema(): TerminalFieldDescriptor[];
  getPresets(): TerminalPreset[];
  searchCatalog(kind: CatalogKind, query: string, limit?: number): Promise<CatalogItem[]>;
  solveStructured(
    query: BreederQueryIR,
    sessionSettings: SessionSettings,
    signal?: AbortSignal
  ): Promise<EngineTurnResult>;
  askNaturalLanguage(
    prompt: string,
    opts: {
      brainTier: "silly" | "plus";
      sessionSettings: SessionSettings;
      onToken?: (chunk: string) => void;
    },
    signal?: AbortSignal
  ): Promise<EngineTurnResult>;
  runReadOnlyCypher(cypher: string, signal?: AbortSignal): Promise<unknown>;
  subscribeProgress(cb: (ev: ProgressEvent) => void): () => void;
}

export type ProgressEvent =
  | { stage: "seed_streaming" | "model_streaming"; bytesLoaded?: number; bytesTotal?: number; etaSeconds?: number; message?: string }
  | { stage: "ir_parsed" | "checking_header" | "warming_up" | "ready" | "error"; message?: string };
```

### 2.4 Graph Viewer View-Model (`packages/core/src/contracts/graph-vm.ts`)

`packages/core` maps `SolveResponse` into a purely semantic, DSL-agnostic `GraphScene` containing `GraphNodeVM[]`, `GraphEdgeVM[]`, `GraphPathVM[]` (with `solutions[0]` pre-highlighted as the Top-1 route while all deduplicated routes remain inspectable), and typed `GraphAction` callbacks (e.g., selecting an alternate route, excluding a node in `ActiveQueryDraft`, or toggling an active constraint chip on `[]`).
* **Verified `packages/core/src/contracts/graph-vm.ts` Interfaces (frozen contract, omitting v1 `'pruned'`):**
  ```ts
  export type NodeVisualRole =
    | "target" | "donor" | "bridge" | "intermediate" | "excluded" | "context";

  export type EdgeVisualRole =
    | "active_path" | "alternative_path" | "context";

  export type NodeCapability =
    | "inspect" | "set-as-target" | "exclude-pokemon" | "include-pokemon";

  export interface GraphNodeVM {
    id: string;
    kind: "pokemon" | "egg_group" | "move" | "ability" | "nature";
    label: string;
    subtitle?: string;
    role: NodeVisualRole;
    badges?: Array<{ text: string; tone: "neutral" | "accent" | "warn" | "blocked" }>;
    capabilities: NodeCapability[];
    meta?: Record<string, string | number | boolean>;
  }

  export interface GraphEdgeVM {
    id: string;
    source: string;
    target: string;
    label: string;
    role: EdgeVisualRole;
    constraintTag?: string; // e.g. "trade", "evo_items"
  }

  export interface GraphPathVM {
    id: string;
    rank: number;
    title: string;
    nodeIds: string[];
    edgeIds: string[];
  }

  export interface GraphScene {
    nodes: GraphNodeVM[];
    edges: GraphEdgeVM[];
    paths: GraphPathVM[];
    activePathId: string | null;
  }
  ```
  `GraphAction` supports 5 action names (`SELECT_PATH`, `INSPECT`, `EXCLUDE_ENTITY`, `SET_TARGET`, `TOGGLE_CONSTRAINT_TAG`), frozen as:
  ```ts
  export type GraphAction =
    | { type: "SELECT_PATH"; pathId: string }
    | { type: "INSPECT"; nodeId: string }
    | { type: "EXCLUDE_ENTITY"; familyBaseSlug: string }
    | { type: "INCLUDE_ENTITY"; familyBaseSlug: string }
    | { type: "SET_TARGET"; pokemonSlug: string }
    | { type: "TOGGLE_CONSTRAINT_TAG"; constraintKey: keyof BreederQueryIR["overrides"] };

  export interface ResultCard {
    id: string;
    rank: number;                       // 1-based rank matching SolveResponse.solutions index
    pathId: string;                     // links directly to GraphPathVM.id
    isTop1: boolean;                    // true iff rank === 1 (matches BRAIN K = 1 payload)
    title: string;                      // e.g. "Horsea -> Squirtle"
    subtitle?: string;                  // e.g. "1 hop · Water 1 · Level-Up (Lv. 45)"
    badges: Array<{ text: string; tone: "neutral" | "accent" | "warn" | "blocked" }>;
    steps: string[];                    // ordered action-oriented breeding/evolution steps
    notes: string[];                    // domain NOTES (HA 60%, Everstone, Light Ball, hatch cycles)
  }
  ```
* **Visual Design System, Workbench Layout & Non-WebGL `M1.3` Renderer:**
  * All visual tokens (Tailwind CSS v4 `@theme`), self-hosted typography, 3-breakpoint responsive layout, and retro-anime cyan/cobalt **`BREEDER UNIT MK-I`** workbench chrome—single-shot terminal, slim 4-slot Hardware Bay (`MEM-A`, `CPU-B`, `VOICE`, `SPEECH`), Service Manual modal pattern, and Machine Settings modal—are normatively specified in **`domain-ui-design-system` (§§2–3)** and **`docs/asset/ui-mock.html`**.
  * `GraphViewer` (`M1.3`) consumes `GraphScene` through a **non-WebGL** renderer (`@xyflow/react` + `@dagrejs/dagre`, `domain-ui-design-system` §3.1) and honors `paused` bound to `BrainExecutionProfile.pauseGraphDuringInference`.

---

## 3. Algorithms, Rules & Thresholds

### 3.1 State Synchronization: `SessionSettings` vs. `ActiveQueryDraft`

To preserve the precedence rule (*Settings = session defaults; DSL = per-turn override*) cleanly when users alternate between *BRAIN* chat, *Guided Terminal*, and the Settings modal, the React store maintains two separate state slices:

| State Slice | Persistence & Mutation Owner | Default Values | Synchronization Behavior |
| :--- | :--- | :--- | :--- |
| **`SessionSettings`** | Persisted in `localStorage`; mutated **exclusively** inside the Settings modal. | `allowMirrorHerb: false`, `allowDitto: true`, `forbidTrade: false`, `forbidEvoItems: false`, `maxHops: 3` (`1..3`, Settings-only) | Never silently overwritten by a chat turn's DSL overrides or a manual Guided Terminal experiment. |
| **`ActiveQueryDraft`** | Ephemeral React state powering *Guided Terminal* controls. | Initialized from `SessionSettings` + selected `intent` / preset | On every `EngineTurnResult` (`solved` or `empty`), `ActiveQueryDraft` hydrates from `result.query` (`BreederQueryIR`) and renders a **`"Turn override"`** badge on every field listed in `trace.activeOverrides` (fields differing from `SessionSettings`). |

* **Zero-LLM Manual Tweaking:** Editing any field in *Guided Terminal* (or clicking a constraint chip in the *Graph Viewer* on `[]`) mutates only `ActiveQueryDraft` and invokes `solveStructured(draft, sessionSettings)` immediately—bypassing `wllama` for sub-second interactive refinement.
* **One-Click Re-Alignment:** A **`"Reset to Settings"`** action resets all constraint fields in `ActiveQueryDraft` back to the current `SessionSettings` defaults and clears all `"Turn override"` badges.

### 3.2 UI Streaming, Rendering, Onboarding & Fallback Rules
* **Judge "Zero-to-Wow" Onboarding (1-Click Hero CTA):** Replace any empty initial screen (`MEM-A EJECTED`) with a prominent 1-click Hero CTA inside the diegetic shell: **"Boot MEMORY + Run Sample Chain"** (hydrates the lightweight RelateDB WASM seed and executes a showcase multi-hop chain such as `Squirtle + Dragon Dance` in one click—preserving the MEMORY progressive-disclosure narrative while reaching an interactive breeding graph within seconds). Keep the ~533 MB BRAIN weight download strictly lazy on user click.
* **Live-Judging Fallback Visibility:** Surface a clear, non-intrusive fallback callout whenever `R2_UNREACHABLE` (e.g., corporate VPN blocking `.gguf`) or `SAFE_GUARD` (iPhone) triggers, routing judges straight to full *MEMORY* + *Guided Terminal* + *Cypher Console* (plus linking to the `< 5 min` headless CLI in `README.md`).
* **Token Streaming & Markdown Hygiene (*BRAIN* Chat):** Buffer `onToken` chunks with `requestAnimationFrame` throttling and sanitize rendered output via an AST Markdown sanitizer (zero raw HTML injection); never open streaming UI state on `kind: "abstained"` since the static refusal pool returns instantaneously.
* **Mandatory Branding & Compliance Surfaces (`apps/web/src/config/branding.ts`):**
  * Hero subtitle: *"An Unofficial Offline Breeding-Graph Terminal for Pokémon"*.
  * Persistent footer: non-affiliation disclaimer naming Nintendo, Creatures Inc., GAME FREAK inc., and The Pokémon Company.
  * Settings gear modal: *"Local-Only & Storage"* disclosure, diagnostic snapshot (`BootCapabilities` / `manifest_version` / `contract_version`), and *"Clear local cache / OPFS"* action.
  * Official Relate / Neo4j logo or mascot, if displayed anywhere in the UI, must be rendered completely unmodified.

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Silent Settings Pollution After a Chat Override:** If a user asks *"How do I breed Dragon Dance onto Squirtle using Mirror Herb?"*, mutating `SessionSettings.allowMirrorHerb = true` globally would silently collapse all subsequent classic multi-hop queries into 0-hop Picnic routes. Guardrail: keep `SessionSettings` immutable outside the Settings modal, write per-turn overrides strictly into `ActiveQueryDraft`, and highlight them with `"Turn override"` badges.
* **Graph Viewer Coupling to Raw Cypher Properties:** Checking raw properties like `edge.requiresTrade` or scanning `dslText.includes("trade: forbid")` inside React components breaks whenever Cypher schemas or DSL keywords evolve. Guardrail: map all visual badges, edge styles, and interactive actions into `GraphScene` inside `packages/core` so React renders strictly semantic view-model fields.
* **Empty Result (`[]`) Dead-End UX:** Showing a blank canvas on `status === "empty"` leaves players unsure which constraint blocked the chain, whereas computing dynamic `pruned` paths would add Cypher complexity and risk contradicting the no-relaxation invariant. Guardrail: render the target node, `emptyReason`, and interactive active-constraint chips that let the user manually toggle a constraint in `ActiveQueryDraft` and re-run `solveStructured()` directly.
* **iOS `SAFE_GUARD` Feature Parity Without BRAIN:** On iOS Safari and low-RAM Android devices where *BRAIN* is gated behind Mobile Guard, the application must still deliver full hackathon value. Guardrail: *MEMORY* (*Graph Viewer*, *Guided Terminal*, *Cypher Console*, and `ResultCard[]`) operates with zero dependency on `wllama`, verified early using `MockBreederEngine`'s `SAFE_GUARD` profile override.
* **Stale Async Turn Overwriting Newer Input:** Rapid manual edits in *Guided Terminal* or clicking `Abort` during a slow *BRAIN* generation can return out-of-order promises. Guardrail: pass a fresh `AbortSignal` into every `solveStructured()` and `askNaturalLanguage()` call and discard superseded turn results cleanly.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b02-core-dsl-solver` (B02):** Publishes the four canonical TypeScript contract files in `packages/core/src/contracts/`, the `SolveResponse -> GraphScene / ResultCard[]` mapper, `TerminalFieldDescriptor[]`, `TerminalPreset[]`, and `MockBreederEngine`.
* **`step-b08a-ui-eyes-mock` (B08a):** Builds the progressive-disclosure Web App Shell, *MEMORY* (*Graph Viewer*, *Guided Terminal*, *Cypher Console*, Settings modal, `branding.ts`) against `BreederEnginePort` + `MockBreederEngine`.
* **`step-b08b-ui-eyes-wasm` (B08b):** Wires the same shell to the real RelateDB WASM Worker through `WorkerBreederEngine` and proves OPFS reload reuse.
* **`step-b09a-ui-brain-local` (B09a):** Connects *BRAIN* chat streaming, *Silly Brain* <-> *Smart Brain* toggle, live `QueryExecutionTrace` transparency panel, `"Turn override"` synchronization into *Guided Terminal*, and instant `abstain` static-pool rendering via `WorkerBreederEngine` on the pilot GGUF substitute.
* **`step-b09b-ui-brain-promotion` (B09b):** Re-runs the BRAIN experience on the promoted R2 weights and enforces the Chrome Desktop budget gate.
* **`step-b11-ears-stt` (B11):** Dispatches finalized STT transcripts into `BrainChatPanel` -> `BreederEnginePort.askNaturalLanguage()` without coupling audio code to `packages/core` internals.
* **`step-b12-qa-cross-device` (B12):** Validates Desktop and iOS `SAFE_GUARD` UX flows, `"Turn override"` / `"Reset to Settings"` behavior, empty `[]` interactive chips, and UI branding/disclaimer compliance across devices.