---
id: "step-b11-ears-stt"
title: "B11 · Give Me Ears — Optional Push-to-Talk STT (Stretch L2/L3)"
kind: "step"
viewer_visibility: "primary"
done: false
okf:
  version: "1.0"
  depends_on:
    - "step-b09b-ui-brain-promotion"
    - "step-b10-voice-tts"
  references_domains:
    - "domain-audio-voice-ears"
    - "domain-ui-decoupling"
    - "domain-ui-design-system"
  produces_for:
    - "step-b12-qa-cross-device"
elevator_pitch: >
  Implements PokéBreeder's optional Give me ears push-to-talk speech-to-text module (Phase 3
  Level 2, plus conditional Desktop-only Moonshine Tiny ONNX Level 3) inside
  apps/web/src/infra/audio/. Governed by a strict hackathon entry check and feature flags
  (VITE_ENABLE_PHASE3_EARS), it pairs browser SpeechRecognition (detecting on-device
  processLocally versus cloud transcription with mandatory inline disclosure) with
  AudioCoordinator anti-feedback and Brain-busy locks, routing transcripts cleanly into the chat
  input and TypeScript fuzzy entity matcher. Strict accuracy and deadline cutoffs protect core
  Eyes and Brain Plus reliability.
---

# B11 · Give Me Ears — Optional Push-to-Talk STT (Stretch L2/L3)

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Optional STT architecture, cloud disclosure, coordinator locks & cut-line spec | `Domain Spec` | `domain-audio-voice-ears` (`docs/domains/domain-audio-voice-ears.md` §§1–4) | Read §§1–4; confirm `EarsAdapter`, `requiresCloudDisclosure`, `busy-brain` lock, and L2/L3 cutoffs. |
| `I2` | Chat input dispatch & `BreederEnginePort` decoupling rules | `Domain Spec` | `domain-ui-decoupling` (`docs/domains/ui-decoupling.md` §§1–2) | Confirm transcripts feed `BrainChatPanel` (`askNaturalLanguage`) without touching `packages/core`. |
| `I2b` | `IN-D` Hardware Bay slot, `tap-to-toggle` & `LOCKED · BRAIN BUSY` UI | `Domain Spec` | `domain-ui-design-system` (`docs/domains/ui-design-system.md` §§2.4, 3.5) | Confirm `IN-D` sibling button/`[i]` pattern, `aria-live="polite"` interim strip, and inline consent. |
| `I3` | Milestone 2b (*Brain Plus* live & within Chrome Desktop budget) | `Artifact` | `step-b09b-ui-brain-promotion` (`apps/web/src/components/brain/BrainChatPanel.tsx`) | **Mandatory Entry Gate:** verify *Brain Plus* (`Q4_K_M`) live on R2 and Chrome E2E passes (`< 60 s` load, `< 30 s` reply, `< 1.75 GB` RAM). |
| `I4` | Audio contracts, tier gating, procedural earcons & `AudioCoordinator` | `Artifact` | `step-b10-voice-tts` (`apps/web/src/infra/audio/{types.ts,gating.ts,earcons.ts,coordinator.ts}`) | Verify `B10` `QG1`–`QG3` pass before **Dec 10, 14:00 CET** (Level 3 requires core + L1/L2 closed by Dec 9 evening). |

---

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** Implementing `apps/web/src/infra/audio/native-ears.adapter.ts` (push-to-talk `SpeechRecognition`), wiring STT methods and mutual-exclusion / `busy-brain` locks in `coordinator.ts`, optional Level 3 `apps/web/src/infra/audio/wasm/moonshine-ears.adapter.ts` (Desktop `FULL` only if core + Levels 1–2 close by Dec 9 evening), wiring the *Give me ears* placard, inline cloud-disclosure prompt, interim transcript preview, and unit tests.
- **Out of Scope (Non-Goals):** Continuous always-on listening (`continuous = true`), Whisper `tiny.en`/`base.en` WASM (rejected due to 30 s fixed padding and ~270–450+ MB heap spike), importing audio modules into `packages/core`, or modifying DSL/fuzzy-matcher thresholds (`B02`).
- **Hard Invariants:**
  - **Strict Cut-Line & Feature-Flag Rollback (`domain-audio-voice-ears` §3.5):** Default `VITE_ENABLE_PHASE3_EARS=false`. Cutoff **Dec 10, 18:00 CET** (1.5–2 h timebox for Level 2); cut immediately (`VITE_ENABLE_PHASE3_EARS=false`) if $> 50\%$ of demo Pokémon queries mis-transcribe or permission/state bugs emerge, or if Level 3 exceeds `1.75 GB` total tab RAM / `10 s` cold load.
  - **Push-to-Talk Only & Honest Cloud Disclosure (`domain-audio-voice-ears` §§1, 3.3):** Force `continuous = false`, `interimResults = true`, `maxAlternatives = 1`. Never label browser-cloud STT as offline; when `requiresCloudDisclosure === true`, display `BROWSER CLOUD STT` and require inline user confirmation before opening the microphone.
  - **Zero Core Runtime Coupling:** Live strictly under `apps/web/src/infra/audio/`; never import `@relate/relate-wasm` or `wllama`. Rely on `packages/core`'s existing alias/fuzzy matcher downstream to absorb minor phonetic spelling noise.

### 2.2 Architecture, Data Flow & Integration Notes

`B11` adds push-to-talk voice input safely on top of `B10`'s `AudioCoordinator` (`I1..I4 -> D1..D5`):

1. **Native Push-to-Talk Adapter (`D1` — `native-ears.adapter.ts`):**
   - Wraps `SpeechRecognition || webkitSpeechRecognition` with `lang = 'en-US'`, `continuous = false`, `interimResults = true`, `maxAlternatives = 1`, setting `recognition.processLocally = true` when `probeBrowserSpeech()` confirms on-device support (`domain-audio-voice-ears` §3.1).
   - Maps `not-allowed`, `no-speech`, `network`, and `audio-capture` into typed `EarsErrorCode` states with diegetic terminal hints directing users to typing or *Guided Terminal* on Brave/offline/blocked-mic environments.
2. **Optional Level 3 WASM Upgrade (`D2` — `wasm/moonshine-ears.adapter.ts`):**
   - Gated behind `allowWasmUpgrade === true` (Desktop `FULL`, `>= 8 GB` RAM, `crossOriginIsolated`, `VITE_ENABLE_WASM_AUDIO=true`, and Dec 9 evening gate).
   - Loads self-hosted Moonshine Tiny EN ONNX weights from R2 (`COEP`-safe) on 1–2 CPU threads lazily on module activation and calls `dispose()` on deactivation.
3. **Coordinator Anti-Feedback & Brain-Busy Locks (`D3` — `coordinator.ts`):**
   - `startListening()` invokes `voice.stop()` first so *Ears* never transcribes *Voice*'s own output.
   - Rejects `startListening()` with `EarsErrorCode: "busy-brain"` when `isBrainBusy() === true` on `SAFE_GUARD` or Level 3 WASM mode, preventing RAM spikes and `SharedArrayBuffer` thread starvation during `wllama` inference.
   - Plays procedural `'mic-open'` and `'mic-close'` earcons (`B10`) and forwards `onFinal(transcript)` directly into `BrainChatPanel` (`askNaturalLanguage`).
4. **Diegetic UI Slot (`IN-D`), `tap-to-toggle` & Inline Cloud Consent (`D4`):**
   - `IN-D` (`Field Mic`) implements the sibling button + `[i]` Service Manual pattern (`STANDBY` / `UNPLUGGED` / `CONSENT_REQUIRED` / `LISTENING` / `LOCKED · BRAIN BUSY` / `UNAVAILABLE`), WCAG 2.5.7 `tap-to-toggle` push-to-talk, `aria-live="polite"` interim transcript strip above the prompt, inline **`BROWSER CLOUD STT`** consent confirmation card, `LOCKED · BRAIN BUSY` disabled state during `wllama` inference, and **`OPTIONAL HARDWARE · STANDBY`** when `VITE_ENABLE_PHASE3_EARS=false` (`domain-ui-design-system` §§2.4, 3.5).

---

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/infra/audio/native-ears.adapter.ts` | `apps/web` | `tracked` | Push-to-talk `SpeechRecognition` adapter (`continuous = false`, `processLocally` support, typed error mapping). | `QG1`, `QG2` |
| `D2` | `apps/web/src/infra/audio/wasm/moonshine-ears.adapter.ts` *(optional Level 3)* | `apps/web` | `tracked` | Conditional Desktop `FULL` CPU ONNX adapter (1–2 threads, R2 self-hosted, lazy load + `dispose()`). | `QG2` |
| `D3` | `apps/web/src/infra/audio/coordinator.ts` (Ears orchestration hooks) | `apps/web` | `tracked` | Anti-feedback `voice.stop()`, `busy-brain` guard, cloud disclosure state, earcon cues, and transcript dispatch. | `QG1`, `QG2` |
| `D4` | `apps/web/src/components/audio/EarsModuleControls.tsx` (wired in `TerminalShell.tsx`) | `apps/web` | `tracked` | Push-to-talk control, `LOCAL`/`BROWSER CLOUD`/`UNAVAILABLE` badge, inline cloud consent prompt, interim readout. | `QG2`, `QG3` |
| `D5` | `apps/web/src/infra/audio/__tests__/ears.test.ts` (and extended `coordinator.test.ts`) | `apps/web` | `tracked` | Unit tests for push-to-talk flags, error mapping, mutual exclusion, `busy-brain` rejection, and cloud consent gate. | `QG1` |

---

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D3`, `D5` | Unit tests for adapter, locks & consent | `npm run test -w apps/web -- src/infra/audio` | Exit `0`; enforces `continuous === false`, rejects `startListening()` during `busy-brain`, cancels active `Voice`, and gates `native-cloud` behind consent. |
| `D2` | Conditional Level 3 RAM & `COEP` check | Chrome Task Manager + `?diag=1` (`VITE_ENABLE_WASM_AUDIO=true`) | Executed only if Dec 9 gate met; cold load `< 10 s`, total tab RAM `< 1.75 GB`, zero `COEP` errors. |
| `D4` | Cross-browser degradation & flag rollback test | `VITE_ENABLE_PHASE3_EARS=false npm run build -w apps/web` + browser check | Renders `OPTIONAL HARDWARE · STANDBY` when disabled; verifies `tap-to-toggle`, `LOCKED · BRAIN BUSY`, and `UNAVAILABLE` on Firefox / WebView. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Audio Isolation & Coordinator Unit Gate:**
  - **Covers:** `D1`, `D3`, `D5`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web -- src/infra/audio` + static import scan on `apps/web/src/infra/audio/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero `@relate/*`, `wllama`, or `packages/core` internal imports; 100% unit test pass.
- **`QG2` · Demo Pokémon Transcription & Anti-Feedback Gate:**
  - **Covers:** `D1`, `D2`, `D3`, `D4`
  - **Command / Procedure:** Test 6–8 canonical spoken demo queries (e.g., *"How do I breed Dragon Dance onto Squirtle without trade evolutions?"*) on Chrome Desktop and iOS Safari push-to-talk.
  - **Blocking Threshold (Pass/Fail):** $\ge 50\%$ of demo queries transcribe cleanly into valid `BreederQueryIR` resolutions via `packages/core` fuzzy matcher; zero mic-speaker feedback loops; total tab RAM `< 1.75 GB`.
- **`QG3` · Cut-Line & Repo Compliance Gate:**
  - **Covers:** `D1`–`D5`
  - **Command / Procedure:** Check clock against **Dec 10, 18:00 CET** cutoff and run `npm run check:all`.
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; if accuracy `< 50\%` or cutoff exceeded, `VITE_ENABLE_PHASE3_EARS=false` is committed cleanly.

---

## 5. Definition of Done (Max 250 words)

- [ ] Mandatory Entry Gate (`I3` + `I4`) verified green prior to implementation, and all deliverables `D1..D5` created at their exact paths respecting `Git Policy` (`tracked` in Git).
- [ ] All Section 4.1 deliverable checks and blocking gates `QG1`–`QG3` pass with exit code `0` within the **Dec 10, 18:00 CET** cutoff (or rolled back cleanly via `VITE_ENABLE_PHASE3_EARS=false`).
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (strict isolation in `apps/web/src/infra/audio/`, `continuous = false` push-to-talk only, transparent `BROWSER CLOUD STT` disclosure, `AudioCoordinator` mutual exclusion & `busy-brain` lock, `< 1.75 GB` tab RAM ceiling).
- [ ] Handover ready for conditional `QA-09` verification in `step-b12-qa-cross-device` and final freeze in `step-b13-submission-release`.