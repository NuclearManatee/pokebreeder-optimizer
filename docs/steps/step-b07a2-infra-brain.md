---
id: "step-b07a2-infra-brain"
title: "B07a2 · Browser BRAIN Runtime, wllama Worker & Hardware Guards"
kind: "step"
viewer_visibility: "primary"
done: true
okf:
  version: "1.0"
  depends_on:
    - "step-b07a1-infra-eyes"
  references_domains:
    - "domain-infra-wasm-r2"
    - "domain-dsl-and-contracts"
  produces_for:
    - "step-b05-eval-cli"
    - "step-b07b-r2-publish"
    - "step-b09a-ui-brain-local"
elevator_pitch: >
  Layers the Qwen3.5-0.8B wllama v4.0 worker on B07a1: Stage-3 preflightBrain
  (OPFS .ready/.part state, stale-hash GC, quota headroom, 5 s R2 HEAD probe),
  WebGPU watchdog, Crash-Sentinel, FULL/CONSERVATIVE/SAFE_GUARD resolution with
  the n_ctx = 768 iOS floor, resumable GGUF streaming through wllama's native
  CacheManager (or opfsStreamer fallback), Mobile Guard surfaces, and the BRAIN
  controls of ?diag=1. It completes B07a's chaos verification without any R2
  production publish.
---

# B07a2 · Browser BRAIN Runtime, wllama Worker & Hardware Guards

## 1. Inputs & Preconditions

| ID | Input / Specification | Type | Source (`okf` / Path) | Pre-Flight Check |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | Green browser platform, MEMORY worker & diag shell | `Artifact` | `step-b07a1-infra-eyes` (`apps/web/src/infra/*`, `apps/web/src/diag/DiagHarness.tsx`) | Confirm `B07a1` `QG1`–`QG3` pass and `?diag=1` boots under `COOP`/`COEP`. |
| `I2` | BRAIN preflight, OPFS GC, Crash-Sentinel, `SAFE_GUARD` & watchdog spec | `Domain Spec` | `domain-infra-wasm-r2` (`docs/domains/domain-infra-wasm-r2.md` §§2.2, 3.1–3.3) | Read §§2.2, 3.1–3.3; confirm `disablePromptCache: true`, `enable_thinking=False`, Mobile Guard, and switch GC. |
| `I3` | Prompt contract & R2 manifest schema | `Contract SSOT` | `domain-dsl-and-contracts` (`contracts/prompts.json`, `contracts/schemas/manifest.schema.json`) | Verify `npm run contracts:check` exits `0`; lock `contract_version` and `dsl_gbnf_sha256`. |
| `I4` | Docker Local Test Lab & chaos E2E suite | `Artifact` | `step-b06-local-test-lab` (`infra/local-test-lab/*`, `tests/e2e/infra-chaos.spec.ts`) | Confirm the lab boots and the MEMORY half of the chaos suite is green from `B07a1`. |
| `I5` | wllama v4.0 dependency decision | `Dependency` | `domain-infra-wasm-r2` §2.2 (`THIRD_PARTY_NOTICES.md`) | Confirm `@wllama/wllama` is pinned, permissive-licensed, and attributed before implementation. |
| `I6` | Optional local GGUF for worker smoke | `Artifact` | `artifacts/models/*.gguf` (pilot, gitignored) or `LOCAL-TEST-LAB` fixture | Confirm a local GGUF is reachable for a non-production smoke; never commit weights. |

**Transitive/optional inputs:** `step-b00-repo-compliance`, `step-b01-etl-relate`, and `step-b02-core-dsl-solver` are satisfied via `I1`.

## 2. High-Level Design (Max 1,000 words)

### 2.1 Scope Boundary & Hard Invariants
- **In Scope:** `apps/web/src/infra/workers/wllama.worker.ts`, Stage-3 `preflightBrain`, `crashSentinel.ts`, `webgpuGuard.ts`, GGUF streaming/GC (native `CacheManager` spike or `opfsStreamer` fallback), Mobile Guard surfaces, and the BRAIN controls of `DiagHarness.tsx`.
- **Out of Scope (Non-Goals):** Headers, seed streaming, and the RelateDB worker (`B07a1`); BRAIN chat UI and orchestration (`B09a`); production R2 promotion (`B07b`); fine-tuning or quantization (`B04a`/`B04b`).
- **Hard Invariants:**
  - **Lazy User-Triggered Model Download Only (`domain-infra-wasm-r2` §1):** Never start downloading GGUF weights on page load; `preflightBrain()` runs strictly on user activation or an explicit `SAFE_GUARD` opt-in.
  - **No Prompt Cache & No Thinking (`domain-infra-wasm-r2` §2.2):** Every wllama call sets `disablePromptCache: true` and `enable_thinking=False`, with `AbortController` support.
  - **Crash-Sentinel Write Discipline:** `'loading' -> 'ready'` is written only around a real load; a previous `'loading'` state blocks auto-load and offers `[ STAY IN GUIDED MEMORY MODE ]` / `[ BOOT ANYWAY (EXPERIMENTAL) ]`.
  - **Tier Floor:** `SAFE_GUARD` resolves `n_ctx = 768` on iOS and never bypasses the Mobile Guard silently.

### 2.2 Architecture, Data Flow & Integration Notes

`B07a2` completes the runtime started by `B07a1` (`I1..I6 -> D1..D5`):

1. **Stage-3 Preflight & Hardware Guards (`D2`):**
   - `preflightBrain` (`< 2 s`) checks OPFS `.ready`/`.part` state, runs stale-hash GC, verifies `(quota - usage) >= missingBytes * 1.3`, performs the 5 s `HEAD` reachability probe, probes hardware WebGPU (rejecting `isFallbackAdapter`/SwiftShader), and resolves `FULL`, `CONSERVATIVE`, or `SAFE_GUARD` (`n_ctx = 768` iOS floor).
   - `crashSentinel.ts` persists `brain_boot_state` transitions; `webgpuGuard.ts` enforces the 12–15 s watchdog and blacklist fallback.
2. **GGUF Streaming & GC (`D3`):**
   - Spike wllama v4.0's native OPFS `CacheManager` (`useCache: true`, `parallelDownloads: 1` on low-RAM); if resumability or SHA-256 guarantees fall short, reuse `opfsStreamer.ts` with a GGUF Range 206 path. Record the decision in the block handover notes.
   - Model switching purges the stale OPFS hash before streaming the target tier.
3. **Hardened wllama Worker (`D1`):**
   - `wllama.worker.ts` wraps `@wllama/wllama` with `enable_thinking=False`, `disablePromptCache: true`, the GBNF hook, `AbortController`, Crash-Sentinel transitions, the WebGPU watchdog, and `clearAllCache()`.
4. **Diagnostics & Guards (`D4`, `D5`):**
   - `DiagHarness.tsx` gains *Test BRAIN*, *Abort*, *Clear OPFS Cache*, and 533 MB progress/Resume surfaces, plus the `SAFE_GUARD` Mobile Guard panel.
   - Unit tests cover the tier matrix, Sentinel loop block, stale-hash purge, and GGUF resume verification.

## 3. Deliverables

| ID | Path / Artifact | Workspace / Owner | Git Policy | Scope / Contract | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `D1` | `apps/web/src/infra/workers/wllama.worker.ts` | `apps/web` | `tracked` | Dedicated wllama v4.0 worker (`GBNF`, `Abort`, `disablePromptCache`, `enable_thinking=False`, Sentinel, watchdog, `clearAllCache`). | `QG1`, `QG2-B` |
| `D2` | `apps/web/src/infra/{preflight.ts (Stage 3),crashSentinel.ts,webgpuGuard.ts}` | `apps/web` | `tracked` | `preflightBrain`, quota headroom, Crash-Sentinel, WebGPU watchdog, tier resolution. Stale-hash GC is implemented in `opfsStreamer.ts` (`purgeStaleGgufFiles`/`purgeStaleSeedFiles`) and invoked by the workers — see `D3`, not here. | `QG1`, `QG2-B` |
| `D3` | `apps/web/src/infra/{opfsStreamer.ts (GGUF path), manifest model switch}` | `apps/web` | `tracked` | Resumable GGUF streaming (wllama `CacheManager` or fallback), SHA-256 verification, stale-hash purge on switch. | `QG2-B` |
| `D4` | `apps/web/src/diag/DiagHarness.tsx` (BRAIN controls) & `apps/web/src/components/guards/*` | `apps/web` | `tracked` | *Test BRAIN*, *Abort*, *Clear OPFS Cache*, progress/Resume, `SAFE_GUARD` Mobile Guard surfaces. | `QG2-B` |
| `D5` | `apps/web/src/infra/*.test.ts` (BRAIN preflight/Sentinel/GGUF) | `apps/web` | `tracked` | Unit coverage for tier matrix, Sentinel loop block, stale-hash purge, SHA-256 rejection, and resume offsets. | `QG1` |

## 4. Testing & Quality Gates

### 4.1 Deliverable-Level Verification

| Deliverable | Verification Type | Test Suite / Command | Pass Criterion |
| :--- | :--- | :--- | :--- |
| `D1`, `D2`, `D5` | Unit tests for BRAIN preflight, Sentinel, watchdog & tiering | `npm run test -w apps/web -- src/infra` | Verifies `SAFE_GUARD` `n_ctx` floor, Sentinel loop block, stale-hash purge, WebGPU fallback, and quota rejection. |
| `D3` | GGUF resume & verification test | `npm run test -w apps/web -- src/infra` + lab range proxy | Mid-stream interruption resumes from the `.part` offset; corrupt magic/SHA-256 is rejected. |
| `D1`, `D4` | Worker smoke & `?diag=1` verification | `npm run lab:test` (Playwright against `https://app.test/?diag=1`) | wllama smoke loads the local fixture, streams tokens with `Abort` honored, and `SAFE_GUARD` renders the Mobile Guard panel. |

### 4.2 Block-Level Quality Gates (Cross-Deliverable & Go/No-Go)

- **`QG1` · Stateless Inference & Platform Boundary Gate:**
  - **Covers:** `D1`, `D2`, `D5`
  - **Command / Procedure:** `npm run typecheck && npm run test -w apps/web -- src/infra` + static import audit on `apps/web/src/infra/`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; zero Pokémon domain imports and zero `packages/relate-node` imports; `disablePromptCache: true` and `enable_thinking=False` are enforced at every call site.
- **`QG2-B` · BRAIN `LOCAL-TEST-LAB` Docker Chaos E2E Gate (B07a close):**
  - **Covers:** `D1`, `D2`, `D3`, `D4`, `D5`
  - **Command / Procedure:** `npm run lab:test && npm run lab:down` (full `tests/e2e/infra-chaos.spec.ts`)
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; 100% pass across GGUF `Range: 206` resume, stale-hash purge, Crash-Sentinel reload block, WebGPU fallback, `SAFE_GUARD` floor, 5 s `HEAD` `R2_UNREACHABLE`, multi-tab degradation, plus the MEMORY scenarios from `B07a1` re-run green.
- **`QG3` · Global Repo & License Compliance Gate:**
  - **Covers:** `D1`, `D2`, `D4`
  - **Command / Procedure:** `npm run check:all`
  - **Blocking Threshold (Pass/Fail):** Exit code `0`; `@wllama/wllama` is attributed in `THIRD_PARTY_NOTICES.md`; zero credentials or heavy binaries committed.

## 5. Definition of Done (Max 250 words)

- [ ] All deliverables `D1..D5` created at their exact paths and workspace owners respecting `Git Policy` (`tracked` in Git; GGUF weights gitignored).
- [ ] All Section 4.1 checks and blocking gates `QG1`, `QG2-B`, `QG3` pass with exit code `0`.
- [ ] Global verification `npm run check:all` passes cleanly with exit code `0` under Node >= 22.
- [ ] Zero violations of Section 2.1 *Hard Invariants* (lazy user-triggered download, no prompt cache/thinking, Sentinel write discipline, `SAFE_GUARD` floor).
- [ ] The resumable-GGUF mechanism decision (`wllama CacheManager` spike or `opfsStreamer` fallback) is recorded.
- [ ] `B06`'s chaos suite executes end-to-end against the real `DiagHarness.tsx` (`?diag=1`).
- [ ] Handover ready to unblock `step-b05-eval-cli` (`QG3` wllama parity), `step-b07b-r2-publish`, and `step-b09a-ui-brain-local`.
