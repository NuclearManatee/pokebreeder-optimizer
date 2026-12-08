---
id: "domain-audio-voice-ears"
title: "Domain · Optional Audio Modules — Voice (TTS), Ears (STT) & Procedural Earcons"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-licensing-and-ip"
      relation: "constrained_by"
    - target: "domain-infra-wasm-r2"
      relation: "gated_by_tier_from"
    - target: "domain-ui-decoupling"
      relation: "isolated_parallel_to"
    - target: "domain-solver-ranking"
      relation: "vocalizes_prose_from"
    - target: "domain-ui-design-system"
      relation: "ui_specified_in"
  produces_for:
    - "step-b10-voice-tts"
    - "step-b11-ears-stt"
    - "step-b12-qa-cross-device"
    - "step-b13-submission-release"
elevator_pitch: >
  Specifies PokéBreeder's optional Phase 3 audio architecture (Give me voice TTS and Give me ears
  STT) inside apps/web/src/infra/audio/. Decoupled from RelateDB and wllama via an AudioCoordinator
  and tier-aware capability gating, it pairs zero-RAM browser-native speech (localService-first
  SpeechSynthesis, push-to-talk SpeechRecognition with transparent cloud disclosure) and procedural
  Web Audio API earcons with an optional Desktop-only WASM upgrade (Piper and Moonshine). Built-in
  anti-feedback locks, Chrome/Safari quirk mitigations, instant feature-flag rollbacks, and a strict
  hackathon cut-line protect core Eyes and Brain Plus memory budgets and delivery timelines.
---

# Domain · Optional Audio Modules — Voice (TTS), Ears (STT) & Procedural Earcons

## 1. Scope & Normative Invariants

This document is the frozen specification (`P3.1`) for PokéBreeder's optional Phase 3 stretch modules—**Give me voice** (TTS, `B10`) and **Give me ears** (STT, `B11`)—alongside procedural Web Audio API earcons. Because `@relate/relate-wasm`, `Qwen3.5-0.8B` (`Q4_K_M`), and UI already occupy roughly **1.15–1.35 GB** of peak tab RAM on desktop (inside a `< 1.75 GB` budget), TTS and STT are decoupled into independent, tier-gated modules governed by a strict hackathon cut-line.

### Non-Negotiable Invariants
1. **Strict Monorepo Isolation (`apps/web/src/infra/audio/`):** All audio adapters, capability probes, earcons, and coordination logic live exclusively under `apps/web/src/infra/audio/`. Zero audio imports may enter `packages/core` (which stays DOM/WASM/Node-free). React components never call global Web Speech APIs directly; they bind strictly to `AudioCoordinator`.
2. **Zero Core Runtime Coupling:** The audio layer never imports `@relate/relate-wasm` or `wllama`. It consumes only `probeBootCapabilities()` / `preflightBrain()` tier outputs, final concise prose (~45–85 tokens) or static `abstain` text from `EngineTurnResult`, and a boolean `isBrainBusy()` signal.
3. **IP & License Compliance (`domain-licensing-and-ip`):** All authored audio code is MIT. Game-extracted cries (`PokeAPI/cries`), jingles, and sound effects are prohibited; all retro terminal feedback uses pure procedural Web Audio API synthesis. Any optional Level 3 ONNX weights (`piper`, `moonshine`) are declared under the optional `audio` field of `contracts/schemas/manifest.schema.json` and uploaded/rolled back via `B07b` (`scripts/r2-publish.mjs --with-audio`) only when `VITE_ENABLE_WASM_AUDIO=true`. Any optional Level 3 WASM voice/STT asset must carry a permissive license (`MIT` / `Apache-2.0` / `CC0` / `CC-BY`, never non-commercial) and be self-hosted on Cloudflare R2 / Netlify to satisfy `COEP: require-corp`.
4. **Honest Local-vs-Cloud Disclosure:** Never misrepresent browser-cloud speech recognition as offline. Whenever `SpeechRecognition` lacks verified on-device processing, the UI displays an explicit `BROWSER CLOUD STT` badge and requests inline confirmation before opening the microphone (*"Your browser routes speech recognition through its cloud service. Graph and LLM stay 100% local."*).
5. **Instant Feature-Flag Rollback:** Both modules default to disabled via build/runtime flags (`VITE_ENABLE_PHASE3_VOICE=false`, `VITE_ENABLE_PHASE3_EARS=false`, `VITE_ENABLE_WASM_AUDIO=false`). When disabled, the diegetic hardware shell renders a clean standby state (`OPTIONAL HARDWARE · STANDBY`) without loading audio code or exposing broken controls.
6. **Hardware Constraint on `SpeechSynthesis` Filtering:** Browser `window.speechSynthesis` routes audio directly to the OS mixer and exposes no `AudioNode` or `MediaStream`. True Web Audio bandpass voice filtering is supported only when PCM buffers (`Float32Array`) come from Level 3 `wasm-piper`; native TTS achieves its retro terminal character via `rate`/`pitch`, `localService === true` voices, and framing Web Audio earcons.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 Module Topology (`apps/web/src/infra/audio/`)

```text
apps/web/src/infra/audio/
├── types.ts                  # VoiceAdapter, EarsAdapter, AudioCapabilityMatrix, EarconSynth
├── gating.ts                 # probeBrowserSpeech() & resolveAudioCapabilities() over 3 tiers
├── text-sanitizer.ts         # Markdown/Cypher stripping, Pokémon term expansion, <=180 char chunker
├── earcons.ts                # Procedural Web Audio API sound cues (boot, tx, mic, abstain, error)
├── native-voice.adapter.ts   # SpeechSynthesis (localService-first, chunk queue, iOS/Safari priming)
├── native-ears.adapter.ts    # SpeechRecognition (push-to-talk, local vs cloud detection)
├── coordinator.ts            # AudioCoordinator (mutual exclusion, Brain-busy lock, cloud disclosure)
└── wasm/                     # [Optional Level 3 — only if core + Levels 1–2 close early]
    ├── piper-voice.adapter.ts      # Piper ONNX CPU (1–2 threads) + Web Audio bandpass filter
    └── moonshine-ears.adapter.ts   # Moonshine Tiny EN ONNX CPU (1–2 threads, lazy load + dispose)
```

### 2.2 Canonical TypeScript Contracts (`apps/web/src/infra/audio/types.ts`)

```ts
export type DeviceTier = "FULL" | "CONSERVATIVE" | "SAFE_GUARD";

export type VoiceBackendMode =
  | "native-local"     // OS SpeechSynthesis with localService === true
  | "native-fallback"  // OS SpeechSynthesis without localService guarantee (UI disclosure)
  | "wasm-piper"       // Optional Level 3: Piper ONNX CPU + Web Audio bandpass filter
  | "unavailable";

export type EarsBackendMode =
  | "native-local"     // On-device SpeechRecognition (e.g., Firefox 160+ or Chrome 139+ processLocally)
  | "native-cloud"     // Browser vendor cloud SpeechRecognition (mandatory badge + consent)
  | "wasm-moonshine"   // Optional Level 3: Moonshine Tiny EN ONNX CPU
  | "unavailable";

export interface PreflightAudioInput {
  tier: DeviceTier;
  crossOriginIsolated: boolean;
  isIOS: boolean;
  isInAppWebView: boolean;
  deviceMemoryGb?: number; // map from BootCapabilities.deviceMemoryGB ?? undefined
  wasmAudioFlagEnabled?: boolean; // default: false
}

export interface AudioCapabilityMatrix {
  tier: DeviceTier;
  voice: {
    enabled: boolean;
    mode: VoiceBackendMode;
    allowAutoSpeakAfterInference: boolean; // false on SAFE_GUARD / iOS Safari
    allowWasmUpgrade: boolean;
    supportsWebAudioVoiceFilter: boolean;  // true only on wasm-piper
    badge: string;
  };
  ears: {
    enabled: boolean;
    mode: EarsBackendMode;
    pushToTalkOnly: boolean;               // always true (continuous = false)
    requiresCloudDisclosure: boolean;
    allowWasmUpgrade: boolean;
    badge: string;
    unavailableReason?: string;
  };
  earconsEnabled: boolean;
}

export type VoiceStatus = "idle" | "loading" | "speaking" | "error" | "unavailable";
export type EarsStatus = "idle" | "loading" | "listening" | "processing" | "error" | "unavailable";

export interface SpeakOptions {
  rate?: number;        // default: 1.05
  pitch?: number;       // default: 0.92
  volume?: number;      // default: 0.95
  playEarcons?: boolean;
}

export interface VoiceAdapter {
  readonly mode: VoiceBackendMode;
  init(): Promise<void>;
  /** Must execute synchronously inside a user click/tap handler (Safari/iOS unlock). */
  primeFromUserGesture(): void;
  speak(rawText: string, opts?: SpeakOptions, signal?: AbortSignal): Promise<void>;
  stop(): void;
  getStatus(): VoiceStatus;
  subscribe(cb: (status: VoiceStatus) => void): () => void;
  dispose(): Promise<void>;
}

export type EarsErrorCode =
  | "not-allowed"
  | "no-speech"
  | "network"
  | "audio-capture"
  | "aborted"
  | "unsupported"
  | "busy-brain";

export interface EarsCallbacks {
  onInterim?: (transcript: string) => void;
  onFinal: (transcript: string) => void;
  onError?: (code: EarsErrorCode, message: string) => void;
}

export interface EarsAdapter {
  readonly mode: EarsBackendMode;
  readonly requiresCloudDisclosure: boolean;
  init(): Promise<void>;
  start(callbacks: EarsCallbacks): Promise<void>;
  stop(): void;
  abort(): void;
  getStatus(): EarsStatus;
  subscribe(cb: (status: EarsStatus) => void): () => void;
  dispose(): Promise<void>;
}

export type EarconKind =
  | "boot"
  | "tx-start"
  | "tx-end"
  | "mic-open"
  | "mic-close"
  | "abstain"
  | "error";

export interface EarconSynth {
  unlockFromUserGesture(): void;
  play(kind: EarconKind): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  dispose(): Promise<void>;
}
```

### 2.3 Engine Evaluation & Approved vs. Rejected Backends

| Module | Approved Default (Levels 1–2) | Approved Optional WASM (Level 3, Desktop `FULL` Only) | Explicitly Rejected Engines |
| :--- | :--- | :--- | :--- |
| **Voice (TTS)** | Browser `SpeechSynthesis` (`localService === true` preferred; `0 MB` extra download/RAM, ~50 ms start) + Web Audio procedural earcons | **Piper WASM (`vits-web` / ONNX CPU, 1–2 threads):** ~40–70 MB download, ~150–200 MB extra RAM, warm ~200–350 ms, zero WebGPU contention, real Web Audio bandpass filter | **Kokoro-82M (`kokoro-js`):** ~330–520 MB extra RAM/VRAM, risks WebGPU `device.lost` / TDR resets alongside `wllama`. **Kitten TTS Nano:** unvalidated pronunciation on Pokémon proper nouns. |
| **Ears (STT)** | Browser `SpeechRecognition` (push-to-talk `continuous = false`; prefers on-device `processLocally: true` where supported, else `BROWSER CLOUD STT` badge) | **Moonshine Tiny EN (ONNX CPU, 1–2 threads, lazy load + dispose):** ~45–70 MB download, ~180–280 MB extra RAM, ~250–600 ms on short commands without fixed 30 s padding | **Whisper `tiny.en`/`base.en`:** fixed 30 s audio padding causes ~1.5–5 s CPU latency and ~270–450+ MB heap pressure alongside `wllama`. |

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Tier-Based Capability Gating (`gating.ts`)

`probeBrowserSpeech(timeoutMs = 700)` awaits `speechSynthesis` voice enumeration (`voiceschanged` with 700 ms timeout), checks English local voices (`lang.startsWith("en")` and `localService === true`), detects `SpeechRecognition || webkitSpeechRecognition`, and defensively probes `SpeechRecognition.available({ langs: ['en-US'], processLocally: true })`. `resolveAudioCapabilities()` then applies the deterministic matrix below:

| Tier | Default *Voice* | Auto-Speak After Inference | Default *Ears* | Level 3 WASM Upgrade | Diegetic Status Badges |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`FULL`** *(Desktop $\ge 8\text{ GB}$, `crossOriginIsolated`, `!isIOS`, `!isInAppWebView`)* | `native-local` (fallback `native-fallback`) | Allowed (when toggle active) | `native-local` if verified, else `native-cloud` | Allowed **only** if `wasmAudioFlagEnabled === true` and `deviceMemoryGb >= 8` | `LOCAL OS VOICE` / `SYSTEM VOICE (NON-LOCAL)` / `LOCAL WASM VOICE` · `LOCAL BROWSER STT` / `BROWSER CLOUD STT` / `LOCAL WASM STT` |
| **`CONSERVATIVE`** *(4–8 GB laptop, 6+ GB Android, single-thread)* | `native-local` / `native-fallback` | Allowed (when toggle active) | `native-local` / `native-cloud` if exposed | **Blocked** (protects `wllama` `n_ctx: 1024`) | `LOCAL OS VOICE` / `SYSTEM VOICE (NON-LOCAL)` · `BROWSER CLOUD STT` |
| **`SAFE_GUARD`** *(iOS/iPadOS, $\le 4\text{ GB}$ Android, In-App WebView)* | `native-local` / `native-fallback` | **Disabled** (manual *"Read aloud"* button on user tap only) | **Blocked** on WebView / Firefox Android; push-to-talk `native-cloud` on iOS Safari | **Blocked** | `HARDWARE SAFE MODE — LOCAL OS VOICE` / `SYSTEM VOICE (NON-LOCAL)` · `BROWSER CLOUD STT` (iOS Safari) / `STT UNAVAILABLE` (WebView/Firefox) |

### 3.2 Speech Sanitization & Anti-Stall Chunking (`text-sanitizer.ts`)
1. **Sanitization (`sanitizeForSpeech`):** Strip fenced code blocks (` ```...``` `), inline backticks, Markdown link syntax (keeping link text), and formatting symbols (`*_~#>`); expand `->` / `→` to `" to "`, `Sp. Atk` to `"Special Attack"`, `Sp. Def` to `"Special Defense"`, `HA` to `"Hidden Ability"`, and `SV` to `"Scarlet and Violet"`. Never vocalize raw Cypher dumps, DSL blocks, or solver tables.
2. **Anti-Stall Chunking (`chunkSpeechText`, `MAX_CHUNK_CHARS = 180`):** Split sanitized prose on sentence boundaries (falling back to word boundaries if a sentence exceeds 180 characters) so every utterance stays safely below Chrome's ~15-second `SpeechSynthesis` stall threshold without truncating words.

### 3.3 `AudioCoordinator` Mutual Exclusion & Lifecycle Rules (`coordinator.ts`)
1. **Anti-Feedback Lock:** `speak()` invokes `ears.abort()` first; `startListening()` invokes `voice.stop()` first. Voice and Ears can never run concurrently.
2. **Brain-Busy Guard:** While `isBrainBusy() === true`, reject `startListening()` with `EarsErrorCode: "busy-brain"` on `SAFE_GUARD` or whenever Level 3 WASM engines are active, preventing RAM spikes and `SharedArrayBuffer` thread contention with `wllama`.
3. **Cloud STT Consent Gate:** When `capabilities.ears.requiresCloudDisclosure === true`, block first microphone capture in a session until the user confirms the inline cloud-disclosure notice.
4. **Abstention Integration:** When `EngineTurnResult.kind === "abstained"`, play the `'abstain'` earcon and—if *Voice* is active and `allowAutoSpeakAfterInference === true`—vocalize `staticMessage`.
5. **UI Control Contract (`domain-ui-design-system` §§2.4, 3.5):** `OUT-C` (`Synth-Out`) and `IN-D` (`Field Mic`) Hardware Bay slot states (including disabled `OPTIONAL HARDWARE · STANDBY` rendering when `VITE_ENABLE_PHASE3_*=false`), WCAG 2.5.7 `tap-to-toggle` push-to-talk behavior, `aria-live="polite"` interim transcript preview strip, inline `BROWSER CLOUD STT` consent confirmation, `LOCKED · BRAIN BUSY` disabled state during `wllama` inference, and the explicit iOS `SAFE_GUARD` `[ Read aloud ]` priming button are normatively specified in `domain-ui-design-system`.

### 3.4 Procedural Earcon Profiles (`earcons.ts`)

Synthesized purely via `AudioContext`, `OscillatorNode`, `GainNode`, and `BiquadFilterNode` (unlocked synchronously on user gesture):

| `EarconKind` | Acoustic Profile (*Field Unit*) | Indicative Web Audio Parameters |
| :--- | :--- | :--- |
| **`boot`** | Ascending module power-on double blip | Low-pass filtered `square` (1800 Hz): 440 Hz (60 ms) -> 660 Hz (80 ms), gain `0.08` with anti-click ramp-down |
| **`tx-start`** | Voice transmission carrier lock | `triangle` 880 Hz -> 1046 Hz (55 ms) + bandpass white-noise squelch (1200 Hz, Q=3, 35 ms) |
| **`tx-end`** | End-of-transmission radio squelch | Bandpass white noise (950 Hz, Q=2.5, 45 ms) + 520 Hz blip (40 ms) |
| **`mic-open`** | Mechanical switch + listen chime | `sine` 740 Hz (45 ms) -> 980 Hz (55 ms), gain `0.07` |
| **`mic-close`** | Descending capture-end tone | `sine` 880 Hz (40 ms) -> 580 Hz (55 ms), gain `0.06` |
| **`abstain`** | Neutral out-of-scope double tone | `triangle` 330 Hz (70 ms) + 35 ms pause + 290 Hz (90 ms), gain `0.08` |
| **`error`** | Short hardware fault tone | Filtered `sawtooth` (900 Hz), 220 Hz -> 165 Hz (140 ms), gain `0.07` |

*(Level 3 `wasm-piper` voice filter chain: `AudioBufferSourceNode -> BiquadFilterNode (bandpass, 1400 Hz, Q=0.8) -> GainNode -> destination`.)*

### 3.5 Hackathon Entry Gate & 3-Level Cut-Line Schedule

**Mandatory Entry Gate:** Zero lines of Phase 3 code may start until all three core milestones are green: (1) *Eyes* + *Guided Terminal* + *Graph Viewer* live on Netlify under `COEP: require-corp`, (2) *Brain Plus* (`Q4_K_M`) promoted by `B05` Eval and published to Cloudflare R2, and (3) at least one full Chrome Desktop E2E run passes core budgets (cold load `< 60 s`, reply `< 30 s`, tab RAM `< 1.75 GB`).

| Level | Exact Scope | Timebox | Cutoff Window | Immediate Kill Condition |
| :--- | :--- | :---: | :--- | :--- |
| **Level 1 — Native *Voice* + Earcons** | `NativeVoiceAdapter` (`localService`-first + chunker + Safari priming) + `earcons.ts` + toggle & Stop button | **2–3 h** | **Dec 10, 14:00 CET** | Cut all of Phase 3 if *Brain Plus* or CLI/ETL are not yet closed by Dec 10 morning. |
| **Level 2 — Native *Ears* (Push-to-Talk)** | `NativeEarsAdapter` (`continuous = false`) + `LOCAL` / `BROWSER CLOUD` badge + WebView/Firefox disable + auto-mute during *Voice* | **1.5–2 h** | **Dec 10, 18:00 CET** | Flip `VITE_ENABLE_PHASE3_EARS=false` immediately (render `"OPTIONAL HARDWARE · STANDBY"`) if $> 50\%$ of demo Pokémon queries mis-transcribe or permission/state bugs appear. |
| **Level 3 — WASM Upgrade (`Piper` / `Moonshine`)** | CPU-only ONNX workers (1–2 threads) hosted on R2, Desktop `FULL` only, real Web Audio bandpass filter on `Piper` | **Max 4 h** | Start **only** if core + Levels 1–2 close by **Dec 9 evening** | Immediate kill if Chrome Task Manager tab RAM exceeds **1.75 GB** (*Eyes* + *Brain* + *Audio*), cold audio load exceeds **10 s**, or any `COEP`/CORS error occurs. |

* **Final Freeze:** From **Dec 10 evening** through submission (**Dec 11, 2026**, internal target 22:00 CET), Phase 3 is strictly frozen; all remaining hours are reserved for `B12` physical QA and `B13` release/video capture.

---

## 4. Edge Cases, Failure Modes & Guardrails

* **Safari/iOS Async Autoplay Blocking:** Starting `SpeechSynthesis` or `AudioContext` asynchronously 5–15 seconds after a user click (when `wllama` finishes inference) is silently blocked by WebKit. Guardrail: call `earcons.unlockFromUserGesture()` and `voice.primeFromUserGesture()` (`speechSynthesis.cancel()` + silent `" "` utterance at `volume = 0`) synchronously inside click/tap handlers, and disable post-inference auto-speak on `SAFE_GUARD` / iOS in favor of a manual *"Read aloud"* button.
* **Chrome `SpeechSynthesis` Mid-Utterance Stall (> ~15 s):** Long utterances hang Chromium's synthesizer silently until reload. Guardrail: enforce `chunkSpeechText()` (`<= 180` chars per chunk), queue chunks sequentially via `onend`/`onerror`, and cancel cleanly via `AbortSignal`.
* **Empty Initial `getVoices()` & Linux/Firefox-Android Missing Voices:** `speechSynthesis.getVoices()` frequently returns `[]` on the first tick, and some Linux/mobile environments ship zero voices. Guardrail: await `voiceschanged` with a 700 ms timeout; rank `en-US`/`en-GB` `localService === true` -> any `en*` `localService === true` -> fallback `en*` (`SYSTEM VOICE (NON-LOCAL)`) -> `unavailable`.
* **STT Proper-Noun Corruption & Mic-Speaker Feedback Loops:** Lightweight STT engines often mangle Pokémon names (*Garchomp*, *Dragapult*, *Mirror Herb*), and leaving the mic open while TTS speaks loops the terminal's own reply back into input. Guardrail: force `continuous = false` push-to-talk, rely on `packages/core`'s alias/fuzzy matcher for minor phonetic errors, enforce `AudioCoordinator` mutual exclusion, and allow immediate Level 2 cut if demo accuracy drops below 50%.
* **Brave / In-App WebView / Offline `SpeechRecognition` Errors:** `SpeechRecognition` throws `network` or `not-allowed` errors in Brave, WebViews, or offline sessions. Guardrail: hard-block STT inside In-App WebViews during `resolveAudioCapabilities()` and map `not-allowed` / `network` to non-blocking diegetic hints directing users to type or use *Guided Terminal*.
* **ONNX WASM Thread Starvation & `COEP` Asset Failures (Level 3):** Default `onnxruntime-web` CDN fetches violate `COEP: require-corp`, and unconstrained multi-threading competes with `wllama`'s `SharedArrayBuffer` pool. Guardrail: self-host all `.onnx` and `ort-wasm*` files on R2/Netlify, cap audio workers at `1–2` CPU threads, lazy-load on module activation, `dispose()` on deactivate, and enforce the `1.75 GB` RAM kill switch.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b10-voice-tts` (B10):** Implements `types.ts`, `gating.ts`, `text-sanitizer.ts`, `earcons.ts`, `native-voice.adapter.ts`, `coordinator.ts` (voice path), unit tests (`apps/web/src/infra/audio/__tests__/{text-sanitizer,gating,coordinator}.test.ts`), and optional Level 3 `piper-voice.adapter.ts`.
* **`step-b11-ears-stt` (B11):** Implements `native-ears.adapter.ts`, cloud-disclosure consent UI, `coordinator.ts` mutual-exclusion & `busy-brain` hooks, `apps/web/src/infra/audio/__tests__/ears.test.ts`, and optional Level 3 `moonshine-ears.adapter.ts`.
* **`step-b12-qa-cross-device` (B12):** Executes conditional `QA-09` (Chrome Desktop long-utterance & push-to-talk check, iOS Safari `SAFE_GUARD` priming & *"Read aloud"*, Firefox/WebView `STT UNAVAILABLE` check) when Phase 3 feature flags are enabled.
* **`step-b13-submission-release` (B13):** Verifies Phase 3 feature-flag state (`false` if cut, or green `QA-09` if enabled), zero prohibited game audio assets, and permissive license attribution for any active Level 3 WASM voice assets.