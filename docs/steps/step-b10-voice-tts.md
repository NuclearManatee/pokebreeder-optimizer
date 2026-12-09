---
id: "step-b10-voice-tts"
title: "B10 · Give Me Voice — Optional TTS & Procedural Earcons (Stretch L1)"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b08b-ui-eyes-wasm"
    - "step-b09b-ui-brain-promotion"
  references_domains:
    - "domain-audio-voice-ears"
    - "domain-ui-design-system"
    - "domain-infra-wasm-r2"
    - "domain-licensing-and-ip"
  produces_for:
    - "step-b11-ears-stt"
    - "step-b12-qa-cross-device"
elevator_pitch: >
  Implements PokéBreeder's optional Give me voice module (Phase 3 Level 1) inside
  apps/web/src/infra/audio/, pairing zero-RAM localService-first SpeechSynthesis with procedural
  Web Audio API terminal earcons. Gated behind a mandatory hackathon entry check and feature
  flags (VITE_ENABLE_PHASE3_VOICE), it strips Markdown and Cypher syntax, chunks speech under
  180 characters to prevent Chromium hangs, unlocks Safari/iOS playback synchronously from user
  gestures, and coordinates mutual exclusion with microphone input. Strict timebox and memory
  cutoffs ensure core Eyes and Brain Plus stability is never compromised.
---

# B10 · Give Me Voice — Optional TTS & Procedural Earcons (Stretch L1)

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Optional audio architecture, tier gating, sanitizer, earcons & cut-line spec | `Domain Spec` | `domain-audio-voice-ears` (`docs/domains/domain-audio-voice-ears.md` §§1–4) | Read §§1–4; confirm `VoiceAdapter`, `EarconSynth`, `<= 180` char chunking, and cut-line rules. |
| `I1b` | `OUT-C` Hardware Bay slot, Service Manual & iOS `[ Read aloud ]` UI | `Domain Spec` | `domain-ui-design-system` (`docs/domains/ui-design-system.md` §§2.4, 3.5) | Confirm `OUT-C` sibling button/`[i]` pattern, `STANDBY` cut-line, and `SAFE_GUARD` `[ Read aloud ]`. |
| `I2` | Hardware device tiers (`FULL`, `CONSERVATIVE`, `SAFE_GUARD`) | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §3.1) | Confirm tier outputs exposed by `probeBootCapabilities()` / `preflightBrain()`. |
| `I3` | Audio IP & asset licensing exclusions | `Domain Spec` | `domain-licensing-and-ip` (`docs/domains/licensing-and-ip.md` §§1, 3.3) | Confirm zero Pokémon cries/rips and permissive-only licenses for any optional Level 3 WASM voice. |
| `I4` | Milestone 1b (*Eyes*) live on Netlify under `COOP`/`COEP` | `Artifact` | `step-b08b-ui-eyes-wasm` (`apps/web`) | **Mandatory Entry Gate:** verify *Eyes* + *Guided Terminal* + *Graph Viewer* live with `crossOriginIsolated === true`. |
| `I5` | Milestone 2b (*Brain Plus* promoted & within Chrome Desktop budget) | `Artifact` | `step-b09b-ui-brain-promotion` (`apps/web`) | **Mandatory Entry Gate:** verify *Brain Plus* (`Q4_K_M`) live on R2 and Chrome E2E passes (`< 60 s` load, `< 30 s` reply, `< 1.75 GB` RAM) before **Dec 10, 14:00 CET**. |

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Implementing `apps/web/src/infra/audio/` (`types.ts`, `gating.ts`, `text-sanitizer.ts`, `earcons.ts`, `native-voice.adapter.ts`, voice/earcon paths of `coordinator.ts`, optional Level 3 `wasm/piper-voice.adapter.ts` only if core + Levels 1–2 close by Dec 9 evening), wiring the *Give me voice* activation placard, Stop button, and manual *"Read aloud"* button (`SAFE_GUARD` / iOS), and adding unit tests.
- **Out of Scope (Non-Goals):** Implementing microphone STT (`B11`), importing audio code into `packages/core`, extracting Pokémon cries/jingles (`PokeAPI/cries`), or using `Kokoro-82M` (`kokoro-js`).
- **Hard Invariants:**
  - **Strict Entry Gate & Cut-Line (`domain-audio-voice-ears` §3.5):** Do not write Phase 3 code until `I4` and `I5` are green. Keep `VITE_ENABLE_PHASE3_VOICE=false` by default; cut immediately at **Dec 10, 14:00 CET** if core milestones slip or if Level 3 exceeds `1.75 GB` total tab RAM / `10 s` cold audio load.
  - **Zero Core Runtime Coupling (`domain-audio-voice-ears` §1):** Live strictly under `apps/web/src/infra/audio/`; never import `@relate/relate-wasm`, `wllama`, or `packages/core` internals. Consume only `DeviceTier`, final prose / static `abstain` text, and `isBrainBusy()`.
  - **Honest `SpeechSynthesis` Hardware Model:** Never attach fake Web Audio filters to `window.speechSynthesis` (which routes directly to the OS mixer); apply `BiquadFilterNode` bandpass filtering (`1400 Hz, Q=0.8`) only when Level 3 `wasm-piper` outputs PCM buffers.
  - **Zero Game Audio IP:** Synthesize all 7 terminal earcons (`boot`, `tx-start`, `tx-end`, `mic-open`, `mic-close`, `abstain`, `error`) purely via procedural Web Audio API oscillators/noise.

### 2.2 Architecture, Data Flow & Integration Notes

`B10` adds low-footprint spoken output and diegetic audio feedback without risking WebGPU contention or tab RAM ceilings (`I1..I5 -> D1..D5`):

1. **Tier-Aware Capability Resolution (`D1` — `types.ts`, `gating.ts`):**
   - `probeBrowserSpeech(700)` awaits `voiceschanged` with a 700 ms timeout and ranks English voices (`en-US`/`en-GB` `localService === true` -> any `en*` `localService === true` -> fallback `en*` `native-fallback` -> `unavailable`).
   - `resolveAudioCapabilities()` disables post-inference auto-speak on `SAFE_GUARD` / iOS Safari (exposing only a tap-triggered *"Read aloud"* button) and blocks Level 3 `wasm-piper` outside Desktop `FULL` (`>= 8 GB` RAM + `VITE_ENABLE_WASM_AUDIO=true`).
2. **Sanitization, Anti-Stall Chunking & Procedural Earcons (`D2` — `text-sanitizer.ts`, `earcons.ts`):**
   - `sanitizeForSpeech()` strips fenced code blocks, Markdown syntax, and raw Cypher/DSL, expanding domain shorthand (`->` -> `" to "`, `Sp. Atk` -> `"Special Attack"`, `HA` -> `"Hidden Ability"`, `SV` -> `"Scarlet and Violet"`).
   - `chunkSpeechText()` splits text on sentence/word boundaries at `<= 180` characters so `SpeechSynthesis` never triggers Chromium's ~15-second utterance stall.
   - `EarconSynth` unlocks `AudioContext` synchronously inside user gesture handlers and synthesizes the 7 procedural *Field Unit* cues (`domain-audio-voice-ears` §3.4) with mute toggle support.
3. **Native Voice Adapter, Coordinator & UI Controls (`D3`, `D4`):**
   - `NativeVoiceAdapter` primes WebKit synchronously on click/tap (`speechSynthesis.cancel()` + silent `" "` utterance at `volume = 0`), queues `<= 180`-char chunks sequentially, and supports immediate `stop()` / `AbortSignal` cancellation.
   - `AudioCoordinator` enforces mutual exclusion (canceling active *Ears* capture before speaking) and auto-speaks `EngineTurnResult.prose` or `staticMessage` (`abstain`) only when `allowAutoSpeakAfterInference === true`.
   - `OUT-C` (`Synth-Out`) uses the sibling button + `[i]` Service Manual pattern (`STANDBY` / `MUTED` / `ONLINE` / `SPEAKING` / `UNAVAILABLE`), rendering **`OPTIONAL HARDWARE · STANDBY`** when `VITE_ENABLE_PHASE3_VOICE=false` and an explicit **`[ Read aloud ]`** priming button on completed responses under iOS `SAFE_GUARD` (`domain-ui-design-system` §§2.4, 3.5).

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/infra/audio/{types.ts,gating.ts}` | `apps/web` | `tracked` | Audio TypeScript interfaces, `probeBrowserSpeech(700)`, and 3-tier `AudioCapabilityMatrix` resolver. | `QG1`, `QG2` |
| `D2` | `apps/web/src/infra/audio/{text-sanitizer.ts,earcons.ts}` | `apps/web` | `tracked` | Markdown/Cypher sanitizer, `<= 180`-char anti-stall chunker, and 7 procedural Web Audio API earcons. | `QG1` |
| `D3` | `apps/web/src/infra/audio/{native-voice.adapter.ts,coordinator.ts}` (+ optional `wasm/piper-voice.adapter.ts`) | `apps/web` | `tracked` | `localService`-first `SpeechSynthesis` queue, Safari gesture priming, `AudioCoordinator` mutual exclusion, optional Level 3 Piper. | `QG1`, `QG2` |
| `D4` | `apps/web/src/components/audio/VoiceModuleControls.tsx` (wired in `TerminalShell.tsx`) | `apps/web` | `tracked` | *Give me voice* placard, `LOCAL OS VOICE` / `SYSTEM VOICE (NON-LOCAL)` badge, Stop button, tap-triggered *"Read aloud"* on `SAFE_GUARD`, feature-flag standby state. | `QG2`, `QG3` |
| `D5` | `apps/web/src/infra/audio/__tests__/{text-sanitizer,gating,coordinator}.test.ts` | `apps/web` | `tracked` | Unit test suite covering chunking (`<= 180` chars), tier gating, Safari/WebView rules, and coordinator locks. | `QG1` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2`, `D5` | Unit tests for sanitizer, gating & coordinator | `npm run test -w apps/web -- src/infra/audio` | Exit `0`; every chunk `<= 180` chars without mid-word splits; `SAFE_GUARD` disables auto-speak; `FULL`/`CONSERVATIVE` block Level 3 unless opted in. |
| `D3` | Gesture priming & cancellation smoke | Component/browser test on `NativeVoiceAdapter` | `primeFromUserGesture()` executes synchronously; `stop()` halts active chunk queue immediately; zero WebGPU contention. |
| `D4` | Feature-flag rollback & UI state test | `VITE_ENABLE_PHASE3_VOICE=false npm run build -w apps/web` | Renders `OPTIONAL HARDWARE · STANDBY` cleanly with sibling `[i]` Service Manual trigger and zero broken controls. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Audio Isolation & Unit Verification Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D5`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web -- src/infra/audio` + static import scan on `apps/web/src/infra/audio/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero imports of `@relate/*`, `wllama`, or `packages/core` internals; 100% unit test pass.
- **`QG2` · Memory Budget, `COEP` & Desktop/Mobile Playback Gate:**
  - **Covers:** `D1`, `D3`, `D4`
  - **Command / Procedure:** Manual/Playwright verification on Chrome Desktop (long reply > 300 chars + `abstain` earcon) and iOS Safari (`SAFE_GUARD` tap-to-prime + *"Read aloud"*).
  - **Blocking Threshold (Pass/Fail):** Zero Chromium `SpeechSynthesis` stalls; zero `COEP: require-corp` asset errors; total Chrome tab RAM remains `< 1.75 GB` (with Level 3 Piper, if active, loading `< 10 s` on CPU threads only).
- **`QG3` · Cut-Line & Repo Compliance Gate:**
  - **Covers:** `D1`–`D5`
  - **Command / Procedure:** Check clock against **Dec 10, 14:00 CET** cut-line and run `npm run check:all`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero prohibited audio assets (`PokeAPI/cries` or jingles); if cut-line is exceeded, `VITE_ENABLE_PHASE3_VOICE=false` is locked cleanly.

---

## 5. Definition of Done (Max 250 words)

- [ ] Mandatory Entry Gate (`I4` + `I5`) verified green prior to implementation, and all deliverables `D1..D5` created at their exact paths respecting `Git Policy` (`tracked` in Git).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0` within the **Dec 10, 14:00 CET** timebox (or rolled back cleanly via `VITE_ENABLE_PHASE3_VOICE=false`).
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (strict isolation in `apps/web/src/infra/audio/`, zero core runtime imports, zero game audio IP, `<= 180`-char chunking, synchronous Safari gesture priming, `< 1.75 GB` tab RAM budget).
- [ ] Handover ready to unblock optional `step-b11-ears-stt` and conditional `QA-09` in `step-b12-qa-cross-device`.