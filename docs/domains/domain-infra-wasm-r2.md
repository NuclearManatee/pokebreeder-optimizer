---
id: "domain-infra-wasm-r2"
title: "Domain · Browser WASM Infrastructure, Cloudflare R2 & Local Test Lab"
kind: "domain"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "domain-licensing-and-ip"
      relation: "constrained_by"
    - target: "domain-schema-gen9-relate"
      relation: "hydrates_seed_for"
    - target: "domain-dsl-and-contracts"
      relation: "validates_manifest_against"
    - target: "domain-ml-training-gguf"
      relation: "serves_weights_from"
    - target: "domain-eval-and-cli"
      relation: "gated_by_promotion_from"
    - target: "domain-audio-voice-ears"
      relation: "coexists_with"
    - target: "domain-ui-design-system"
      relation: "surfaced_by"
  produces_for:
    - "step-b06-local-test-lab"
    - "step-b07a1-infra-eyes"
    - "step-b07a2-infra-brain"
    - "step-b07b-r2-publish"
    - "step-b08a-ui-eyes-mock"
    - "step-b08b-ui-eyes-wasm"
    - "step-b09a-ui-brain-local"
    - "step-b09b-ui-brain-promotion"
    - "step-b10-voice-tts"
    - "step-b12-qa-cross-device"
    - "step-b13-submission-release"
elevator_pitch: >
  Defines PokéBreeder's client-side browser runtime infrastructure (INFRA-WASM), Cloudflare R2
  asset distribution, and Dockerized Local Test Lab. It specifies COOP/COEP cross-origin isolation
  for SharedArrayBuffer WASM threads, atomic R2 manifest and Range 206 streaming into OPFS with
  SHA-256 and magic-header verification, WebGPU-to-WASM fallback watchdogs, multi-tab storage
  locks, and mobile Crash-Sentinel guards protecting iOS and Android devices from Jetsam/LMK
  reload loops. By mirroring production headers, RustFS S3 storage, and Toxiproxy network faults
  locally under Caddy TLS, coding agents validate RelateDB WASM and wllama workers deterministically
  before Netlify deployment.
---

# Domain · Browser WASM Infrastructure, Cloudflare R2 & Local Test Lab

## 1. Scope & Normative Invariants

This document is the single source of truth for the domain-agnostic browser runtime platform (`INFRA-WASM`, `B07a1`/`B07a2`/`B07b`) and its reproducible local chaos-testing harness (`LOCAL-TEST-LAB`, `B06`). It covers Netlify hosting headers, Cloudflare R2 asset distribution, atomic OPFS streaming, hardware capability tiering, WebGPU/WASM worker management, multi-tab locking, Crash-Sentinel protection, and the `?diag=1` diagnostic harness.

### Non-Negotiable Invariants
1. **Strict Cross-Origin Isolation (`COOP` / `COEP`):** Production (`netlify.toml`), local preview (`apps/web/vite.config.ts`), and `LOCAL-TEST-LAB` (`Caddyfile`) must serve `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` so `crossOriginIsolated === true` and `SharedArrayBuffer` unlocks multi-threaded WASM. Zero third-party scripts, external CDN fonts, or unisolated media URLs may break `require-corp`.
2. **Cloudflare R2 + Custom Domain as Primary Binary Origin:** Both merged GGUF weights (*Silly Brain* and *Smart Brain*) and the compressed RelateDB WASM seed (`pokedex-seed-<hash>.json.gz`) are served from Cloudflare R2 behind a Custom Domain (preferably a sibling subdomain of the app to minimize corporate firewall splits). Never serve the WASM DB seed or GGUF binaries as primary assets from Netlify Free (300 credits/month, 20 credits/GB) or Hugging Face Hub (CORS/redirect/rate-limit risks; HF Hub is an optional public mirror/model card only).
3. **Zero Unverified Asset Promotion:** `scripts/r2-publish.mjs` uploads content-addressed binaries first and updates `manifest.json` atomically last—only after validating `contracts/schemas/manifest.schema.json`, verifying matching `contract_version` / `dsl_gbnf_sha256`, confirming live Apache-2.0 legal notice URLs, and verifying a passing `eval-report.json` (`promotable_to_r2 === true`).
4. **Domain-Agnostic Runtime Platform:** `apps/web/src/infra/` contains zero Pokémon domain logic, zero dual-model routing (no 350M/270M split), and zero Pokédex UI components. Verification runs in isolation through `apps/web/src/diag/DiagHarness.tsx` (`?diag=1`).
5. **Dual Dedicated Web Workers & Non-Blocking Main Thread:** `@relate/relate-wasm` (*MEMORY*) and `wllama v4.0` (*BRAIN*, lazy-loaded strictly on user action) run in separate ES module Web Workers communicating with the UI via a unified `ProgressBus` with `< 250 ms` anti-stall heartbeats.
6. **Least-Privilege Cloud Operations:** Coding agents never receive a Netlify PAT (deploys flow through the repo-scoped Netlify GitHub App; optional Build Hook URL only) and receive strictly an R2 Object Read/Write S3 token scoped to a single bucket inside gitignored `.env.local`.

---

## 2. Core Contracts, Schemas & Data Structures

### 2.1 HTTP Header & R2 CORS Contracts

#### Production & Preview App Headers (`netlify.toml` & `apps/web/vite.config.ts`)
* `Cross-Origin-Opener-Policy: same-origin`
* `Cross-Origin-Embedder-Policy: require-corp`
* **Partial Baseline (`netlify.toml` & `apps/web/vite.config.ts`):**
  * `netlify.toml` applies `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on `/*`, long-lived immutable caching (`Cache-Control: public, max-age=31536000, immutable`) on `/assets/*`, SPA fallback routing, and a `[build] ignore` command (skipping deploys when `git diff` touches only `docs/`, `ml/`, or root `*.md`) to conserve the Netlify Free 300 credits/month budget.
  * `apps/web/vite.config.ts` duplicates `COOP`/`COEP` in both `server.headers` and `preview.headers`, sets `worker: { format: 'es' }`, adds `@relate/relate-wasm` and `@wllama/wllama` to `optimizeDeps.exclude`, and excludes `vendor/`, `artifacts/`, and `ml/`.
  * `/index.html` is served with `Cache-Control: public, max-age=0, must-revalidate` (fresh bundle / `contract_version` pickup after every deploy).
  * `netlify.toml` SPA fallback: `[[redirects]]` with `from = "/*"`, `to = "/index.html"`, `status = 200`, `force = false`, so static `/assets/*` and `.wasm` files resolve directly.

#### Cloudflare R2 Custom Domain Response & CORS Policy
R2 Custom Domain responses must return HTTP `200` and `206` with `Accept-Ranges: bytes`, `ETag`, `Content-Length`, `Content-Range`, and `Cross-Origin-Resource-Policy: cross-origin` (**mandatory Cloudflare Response Header Transform Rule** on the R2 Custom Domain, since R2 Bucket CORS JSON alone does not emit `CORP: cross-origin`), plus `Cache-Control: public, max-age=60` (or `no-cache`) on `manifest.json` and `Cache-Control: public, max-age=31536000, immutable` on content-addressed seeds/GGUFs.

```json
[
  {
    "AllowedOrigins": [
      "http://localhost:5173",
      "http://localhost:4173",
      "https://*.netlify.app"
    ],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Range", "If-Range", "If-None-Match", "Cache-Control"],
    "ExposeHeaders": [
      "Content-Length",
      "Content-Range",
      "ETag",
      "Accept-Ranges",
      "Content-Type"
    ],
    "MaxAgeSeconds": 7200
  }
]
```
*(Add the production custom app origin to `AllowedOrigins` when deploying behind a custom domain; R2 supports a single `*` wildcard per origin pattern.)*

### 2.2 Atomic R2 Asset Manifest (`contracts/schemas/manifest.schema.json`)

Emitted by `scripts/r2-publish.mjs` and fetched by `apps/web/src/infra/manifest.ts` from `VITE_R2_PUBLIC_URL`:

| Field / Section | Schema Constraint | Runtime / Compliance Purpose |
| :--- | :--- | :--- |
| `schema_version`, `manifest_version` | Semver; `^rel-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{7}$` | Monotonic atomic release identifier. |
| `published_at`, `git_sha` | RFC 3339 date-time; 40-hex SHA | Audit provenance back to Git commit. |
| `contract_version`, `dsl_gbnf_sha256` | `^dsl-v[0-9]+-[a-f0-9]{12}$`; 64-hex SHA | Blocks incompatible model loading if bundle contract differs from R2 manifest. |
| `attribution` | `upstream_model` (`Qwen/Qwen3.5-0.8B`), `license` (`Apache-2.0`), `license_url`, `notice_url`, `modifications_url`, `data_attribution` | Machine-readable Apache-2.0 and BSD-3-Clause/IP legal pack hosted on R2. |
| `database.seed` | `url`, `filename` (`^pokedex-seed-[a-f0-9]{12}\.json\.gz$`), `sizeBytes` ($\ge 10\text{ KB}$), `sha256`, `compression` (`"gzip"`), `uncompressedSizeBytes`, `domainPerimeter` (`"strict-gen9-scarlet-violet"`) | Immutable compressed seed streamed into `@relate/relate-wasm` OPFS store. |
| `models.silly_brain` | `display_name`, `base_model`, `variants.q4_k_m` (`ModelVariant`) | Unmodified base `Qwen/Qwen3.5-0.8B` (`Q4_K_M`) for side-by-side comparison. |
| `audio` *(optional)* | `piper: AudioAssetSpec \| null`, `moonshine: AudioAssetSpec \| null` | Optional Level 3 ONNX voice assets (`AudioAssetSpec`: `url`, `filename`, `sizeBytes`, `sha256`, `license`, `notice_url`); omitted or `null` whenever `VITE_ENABLE_WASM_AUDIO=false`, uploaded/rolled back via `scripts/r2-publish.mjs --with-audio` in `B07b`. |
| `models.brain_plus` | `display_name`, `base_model`, `training_run_id`, `eval_id`, `variants: { q4_k_m, q4_k_s \| null, q3_k_m \| null }` | Fine-tuned checkpoint; nullable `q4_k_s` and `q3_k_m` degrade cleanly to `q4_k_m` / Mobile Guard when absent. Each `ModelVariant` carries `url`, `filename` (`^[a-z0-9._-]+\.gguf$`), `quant` (`Q4_K_M \| Q4_K_S \| Q3_K_M`), `sizeBytes` ($\ge 100\text{ MB}$), `sha256`, `recommendedMinRamMb` ($\ge 2048$), and `targetTier` (`desktop_default \| desktop_compact \| ios_experimental`). |

#### R2 Staging & Rollback Mechanics
* **Staging (`B04a`/`B04b` -> `B12 QA-05`):** Staging artifacts live under `https://<r2-domain>/staging/<run_id>/` with staging index `https://<r2-domain>/staging/manifest-staging.json`. Opening `https://<app-domain>/?diag=1&q3_preview=1` instructs `manifest.ts` to fetch `staging/manifest-staging.json` strictly for interactive `DiagHarness.tsx` verification (never cached as the production default).
* **Atomic Production Rollback (`B07b`):** Before overwriting root `manifest.json`, `scripts/r2-publish.mjs` writes an immutable archive copy at `manifests/<manifest_version>.json`. Rolling back runs `npm run r2:publish -- --rollback <previous_manifest_version>`, which validates and atomically re-copies it to root `manifest.json` (`Cache-Control: public, max-age=60`).

### 2.3 Monorepo Infrastructure Modules & Scripts

| Path | Workspace / Role | Responsibility |
| :--- | :--- | :--- |
| `apps/web/src/infra/manifest.ts` | `apps/web` | Fetches and validates R2 `manifest.json`, checks `contract_version` + `dsl_gbnf_sha256` parity, resolves active model variant. |
| `apps/web/src/infra/*` *(preflight, guards, workers/)* | `apps/web` | Capability detection (`BootCapabilities`), tier/profile resolver (`BrainExecutionProfile`), OPFS storage/`navigator.locks` guard, Crash-Sentinel, WebGPU watchdog, RelateDB & `wllama` workers, and `ProgressBus` (see module tree & preflight interfaces below). (a) `opfsStreamer.ts` + `r2Client.ts` handle the 5 s `HEAD` probe and resumable `Range: 206` + `If-Range: ETag` `.part -> .ready` streaming for `pokedex-seed-<12-hex>.json.gz`, while `wllama.worker.ts` delegates GGUF caching/download to `wllama v4.0`'s native OPFS `CacheManager` (`useCache: true`, `parallelDownloads: 1` on low-RAM) paired with pre-download quota checks and stale-hash GC on model switch; (b) internal module helper signatures (`crashSentinel.ts`, `storageGuard.ts`, `webgpuGuard.ts`, `progressBus.ts`, internal worker RPC message unions) are implementation-owned by `B07a1`/`B07a2` so long as they satisfy the frozen `BootCapabilities`, `BrainExecutionProfile`, `ProgressBus`, and `BreederEnginePort` contracts. |
| `apps/web/src/diag/DiagHarness.tsx` | `apps/web` | Diagnostic route activated via `?diag=1`; displays `crossOriginIsolated`, `hasSharedArrayBuffer`, `tier`, `webgpuStatus`, `backend`, OPFS quota, R2 5 s `HEAD` probe, and worker smoke controls for Playwright and physical QA. |
| `scripts/r2-publish.mjs` | Root ops script | Validates `training-report.json` + `eval-report.json` + legal notices, uploads immutable DB seed & GGUFs to R2, and atomically writes `manifest.json`. |
| `scripts/verify-deploy-headers.mjs` | Root ops script | Audits live Netlify URL (`COOP`, `COEP`) and R2 Custom Domain (`200`, `206`, `Accept-Ranges: bytes`, `ETag`, `Content-Length`, `Content-Range`, `CORP: cross-origin`). |
| `scripts/docker-seed-r2.mjs` | Root ops script | Seeds local RustFS S3 bucket with dummy or real test artifacts and `manifest.json` inside `LOCAL-TEST-LAB`. |
| `infra/local-test-lab/` | Local test lab (`B06`) | `docker-compose.test.yml` (RustFS, r2-seed, Toxiproxy, `netlify serve`, Caddy, Playwright), `Caddyfile` (`app.test`, `r2.test`, `embedder.test` with `tls internal`), and `run-e2e.sh`. |
| `tests/e2e/infra-chaos.spec.ts` | E2E suite (`B06`/`B07a1`/`B07a2`) | Automated Playwright chaos suite verifying headers, Range 206 resume, OPFS commit, WebGPU fallback, multi-tab lock, Crash-Sentinel, and `embedder.test` isolation. |

#### Verified Module Tree & Preflight TypeScript Interfaces (`apps/web/src/infra/`)
* **Canonical files (source reconciliation):** `manifest.ts`, `preflight.ts` (`probeBootCapabilities()`, `preflightEyes()`, `preflightBrain(modelMeta)`), `crashSentinel.ts`, `storageGuard.ts`, `r2Client.ts` (or reconciled `opfsStreamer.ts` + `tiering.ts`), `webgpuGuard.ts`, `progressBus.ts`, `workers/relate.worker.ts`, `workers/wllama.worker.ts` (note: audio guards live under `apps/web/src/infra/audio/` per `domain-audio-voice-ears`).
```ts
export type DeviceTier = 'FULL' | 'CONSERVATIVE' | 'SAFE_GUARD';

export interface BootCapabilities {
  isIOS: boolean;                  // UA iPhone/iPad/iPod OR (MacIntel && maxTouchPoints > 1)
  isAndroid: boolean;
  isSafariDesktop: boolean;
  isFirefox: boolean;
  isBrave: boolean;                // await navigator.brave?.isBrave() ?? false
  isInAppWebView: boolean;         // UA regex: Discord|Slack|LinkedInApp|Twitter|FBAN|Instagram|wv
  isIframe: boolean;               // window.self !== window.top
  crossOriginIsolated: boolean;    // self.crossOriginIsolated === true
  hasSharedArrayBuffer: boolean;   // typeof SharedArrayBuffer !== 'undefined'
  hasWasmSimd: boolean;            // WebAssembly.validate(minimalSimdModuleBytes)
  deviceMemoryGB: number | null;   // navigator.deviceMemory ?? null (Chromium only)
  hardwareConcurrency: number;     // clamp(navigator.hardwareConcurrency || 2, 1, 8)
  connectionHint: { effectiveType: string | null; downlinkMbps: number | null; saveData: boolean };
  previousBrainCrash: boolean;     // sessionStorage.getItem('brain_boot_state') === 'loading'
  gpuBlacklisted: boolean;         // localStorage.getItem('pokebreeder_gpu_blacklisted') === '1'
  hasAudioContext: boolean;
  hasSpeechSynthesis: boolean;
  hasSpeechRecognition: boolean;   // SpeechRecognition || webkitSpeechRecognition
}

export interface EyesPreflightResult {
  opfsAvailable: boolean;          // getDirectory + createSyncAccessHandle probe in worker
  tabLockAcquired: boolean;        // Web Locks API ('pokebreeder-storage', ifAvailable: true)
  relateStorageMode: 'opfs' | 'in-memory';
  quotaBytes: number | null;
  usageBytes: number | null;
  warnings: string[];              // e.g. 'INCOGNITO_EPHEMERAL_MODE', 'MULTI_TAB_DETECTED'
}

export interface BrainExecutionProfile {
  tier: DeviceTier;
  canRunLocally: boolean;
  requiresUserOptIn: boolean;      // true on iOS, WebView, previousBrainCrash, Android <=4GB, saveData
  optInReasons: string[];
  r2Reachable: boolean;            // 5s HEAD probe
  supportsRangeResume: boolean;    // Accept-Ranges: bytes
  cacheState: 'ready' | 'partial' | 'none';
  resumeOffsetBytes: number;
  hasEnoughQuota: boolean;         // (quota - usage) >= requiredBytes * 1.3
  modelVariant: 'q4_k_m' | 'q3_k_m';
  backend: 'webgpu' | 'wasm-simd' | 'wasm-compat';
  webgpuStatus: 'hardware' | 'software-rejected' | 'unavailable' | 'blacklisted';
  wllamaConfig: {
    n_ctx: number;                 // FULL: 1536-2048 | CONSERVATIVE/SAFE: 768-1024 (floor 768)
    n_batch: number;               // FULL: 256-512   | CONSERVATIVE/SAFE: 128
    n_threads: number;             // 1 if !crossOriginIsolated; 2 iOS/CONSERVATIVE; min(4-6, cores) FULL
    kvCacheType: 'f16' | 'q8_0';   // q8_0 on CONSERVATIVE/SAFE
    disablePromptCache: true;
    enableThinking: false;
  };
  pauseGraphDuringInference: boolean;
}
```

---

## 3. Algorithms, Rules & Thresholds

### 3.1 Capability Detection, Device Tiering & Execution Profiles

| Tier | Typical Hardware / Environment | Default *MEMORY* Behavior | Default *BRAIN* Behavior |
| :--- | :--- | :--- | :--- |
| **`FULL`** | Desktop (`>= 8 GB` RAM, `crossOriginIsolated === true`) | OPFS persistent store (fallback `in-memory` if restricted) | Allows `Q4_K_M` (~533 MB) or optional `Q4_K_S` (~508 MB); hardware WebGPU preferred, automatic `wasm-simd` / `wasm-compat` fallback. |
| **`CONSERVATIVE`** | High-end mobile (`6+ GB` Android) or memory-constrained desktop | OPFS persistent store | Tighter memory/context profile; purges prior GGUF from OPFS before switching models (*Silly Brain* <-> *Smart Brain*). |
| **`SAFE_GUARD`** | Physical iOS Safari (all models by default) & mid/low-range Android (`<= 4 GB` RAM) | Full *MEMORY* + *Guided Terminal* + *Cypher Console* unlocked as primary path | Displays **Mobile Guard** diagnostic panel instead of auto-downloading weights. Optional explicit experimental opt-in loads `Q3_K_M` (~465–476 MB if non-null in manifest) with `kvCacheType: 'q8_0'`, `n_threads: 2`, `n_ctx: 768` (`768–1024`). |

* **`navigator.deviceMemory === undefined | null` Fallback Rule (`tiering.ts`):** Because macOS Safari, iOS Safari, and Firefox omit `navigator.deviceMemory`, never fail closed to `SAFE_GUARD` on Desktop solely due to `deviceMemory == null`:
  * **Desktop OS (`macOS` / `Windows` / `Linux`, `!isIOS`, `!isAndroid`, `!isInAppWebView`):** Resolve to **`FULL`** when `crossOriginIsolated === true` and `hardwareConcurrency >= 4` (otherwise `CONSERVATIVE`).
  * **iOS / iPadOS (`isIOS === true`) or In-App WebView:** Always resolve to **`SAFE_GUARD`** regardless of `deviceMemory`.
  * **Android with `deviceMemory == null` (e.g., Firefox Android):** Resolve conservatively to **`SAFE_GUARD`** (or `CONSERVATIVE` only if explicitly verified).

* **Hardware vs. Software WebGPU Filter:** Automatically reject software/fallback adapters (`isFallbackAdapter === true`, SwiftShader, Microsoft Basic Render Driver) and route to `wasm-simd` (or `wasm-compat`) without failing initialization.
* **WebGPU Stall Watchdog:** If hardware WebGPU stalls or loses device context during init/inference for **12–15 s**, abort the GPU path, persist `localStorage['pokebreeder_gpu_blacklisted'] = '1'`, and recover automatically on CPU WASM.
* **R2 Reachability Preflight:** Execute a **5-second `HEAD` probe** against the R2 Custom Domain before starting downloads. If blocked (corporate `.gguf` proxy filter or offline state), surface a clear warning and guide the user to *MEMORY* / *Guided Terminal*.
* **In-App WebView Guard:** Detect embedded mobile WebViews (Discord, WhatsApp, Slack) and display an *"Open in system browser"* banner while keeping *MEMORY* accessible.

### 3.2 Atomic OPFS Resumable Streaming & Storage Lifecycle

**Scope:** `opfsStreamer.ts` executes explicit `Range: 206` + `If-Range: ETag` `.part -> .ready` streaming (with `sizeBytes` + streaming SHA-256 via `hash-wasm`) for `pokedex-seed-<12-hex>.json.gz`, while `wllama.worker.ts` uses `wllama v4.0`'s native OPFS `CacheManager` (`useCache: true`, `parallelDownloads: 1` on low-RAM) guarded by pre-download quota checks (`(quota - usage) >= missingBytes * 1.3`), stale-hash GC on *Silly Brain* <-> *Smart Brain* switch, GGUF magic/integrity verification, and `clearAllCache()`. The lifecycle below applies to both paths.

**Resumable GGUF Decision Gate (`B07a2`):** before wiring the 533 MB GGUF path, run a 15-minute spike on `wllama v4.0`'s `CacheManager`. If it does not expose `.part` byte offsets or HTTP `If-Range` resume, fall back to streaming GGUFs through `opfsStreamer.ts` (same `Range: 206` + `.part -> .ready` + SHA-256) and pass the verified OPFS `File`/`Blob` to `wllama.loadModel([file])`. Record the chosen mechanism in `B07a2 QG2-B` and align `B09a`/`B09b` / `ui-design-system.md` §3.3 assertions to it.

1. **Pre-Download Quota & Switch GC:** Before streaming any GGUF, check `navigator.storage.estimate()` for sufficient residual quota (switching between *Silly Brain* and *Smart Brain* can otherwise approach ~1.06 GB). On `CONSERVATIVE` / `SAFE_GUARD`—and during model switching—purge stale `.gguf` and `.part` files whose hash does not match the active target before streaming.
2. **Resumable Chunked Fetch (`Range: 206` + `If-Range: ETag`):** Stream downloads directly into an OPFS temporary file (`<filename>.part`). On mid-download network drop, resume from the persisted byte offset sending `Range: bytes=<offset>-` and `If-Range: <ETag>` so ETag changes restart cleanly while valid drops resume without re-fetching from `0 MB`.
3. **Atomic Verification & Promotion (`.part` -> `.ready`):** Before promoting `.part` to `.ready`, verify:
   * Exact byte length matching `manifest.json` (`sizeBytes`).
   * GGUF magic header (`0x47475546`, ASCII `"GGUF"`) for model files (integrity verification delegated to `wllama`'s native OPFS `CacheManager`).
   * Streaming SHA-256 digest (`hash-wasm`) matching `manifest.json` (`sha256`).
   * Incomplete or corrupted `.part` files are never promoted.
4. **RelateDB Seed Cache Invalidation (`seed_hash` Marker) & Reload Reset:**
   * Persist the hydrated seed's `<12-hex>` hash in an OPFS metadata marker (e.g., `pokedex.seed_hash`) inside `relate.worker.ts`. On every *MEMORY* boot, compare `manifest.database.seed` hash against OPFS `seed_hash`: if equal, open the cached OPFS store (`0 MB` fetched); if mismatched, wipe the stale OPFS DB directory and stream/re-hydrate the new seed automatically without requiring manual cache reset.
   * Subsequent reloads (`F5`) hydrate directly from OPFS (`0 MB` fetched from R2). A user-accessible *"Clear local cache / OPFS"* control wipes stored DB + GGUF artifacts cleanly for fresh re-initialization.

### 3.3 Multi-Tab Locking & Crash-Sentinel State Machine

* **Multi-Tab Storage Guard (`navigator.locks` `'pokebreeder-storage'`):**
  * Tab A acquires an exclusive Web Lock named `'pokebreeder-storage'` before opening writable OPFS sync access handles (`@relate/relate-wasm` / downloader).
  * If Tab B fails to acquire `'pokebreeder-storage'`, it never touches OPFS sync handles (preventing `NoModificationAllowedError`); instead it boots *MEMORY* in `in-memory` mode (*EPHEMERAL RAM STORE*) and displays the banner *"TERMINAL ALREADY ACTIVE IN ANOTHER TAB"*.
* **Incognito / Restricted OPFS Fallback:** If OPFS APIs or writable handles are unavailable (e.g., private browsing), *MEMORY* automatically falls back to `in-memory` storage without crashing.
* **Crash-Sentinel (Anti-Jetsam / Anti-LMK Reload Loop):**
  * Before initializing `wllama`, persist `brain_boot_state = 'loading'` in `sessionStorage` (`sessionStorage.setItem('brain_boot_state', 'loading')`), matching §3.1 and `ui-design-system.md` §3.3.
  * On clean worker ready, transition `brain_boot_state = 'ready'`.
  * If iOS Jetsam or Android LMK terminates the tab mid-load, the next boot detects `brain_boot_state === 'loading'`, sets `previousBrainCrash = true`, transitions state to `'crashed'`, and blocks automatic model reload—keeping *MEMORY* fully operational and requiring explicit user confirmation to retry.
* **Runtime UX Surfacing (`domain-ui-design-system` §3.3):** All runtime preflight warnings (`In-App WebView`, `Crash-Sentinel`, `!crossOriginIsolated`, `Multi-Tab OPFS Lock`, `QuotaExceededError`), 533 MB resumable download telemetry (`MB/s`, `ETA`, `Abort`/`Resume`), and typed error/recovery cards (`CONTRACT_VERSION_MISMATCH`, `R2_UNREACHABLE`, `OOM_GUARD`/`WASM_TRAP`) are visually specified in `domain-ui-design-system` §3.3.

### 3.4 Local Test Lab Architecture (`infra/local-test-lab/`, `B06`)

Mirrors production topology locally with zero cloud dependency and zero Python:
* **Services (`docker-compose.test.yml`):**
  * **RustFS:** S3-compatible local object store mimicking Cloudflare R2 (`Range: 206`, `ETag`, CORS, `CORP: cross-origin`), seeded by `scripts/docker-seed-r2.mjs` with dummy (~10 MB) assets for fast CI or real assets for full smoke tests.
  * **Toxiproxy:** Programmable network proxy injecting mid-stream drops, latency, and connection resets between browser and `r2.test` to test `Range: 206` resume and 5 s `HEAD` timeout.
  * **`netlify serve`:** Runs the real `netlify.toml` header and routing configuration locally.
  * **Caddy (`Caddyfile` with `tls internal`):** Terminates HTTPS across three distinct origins:
    * `app.test` -> `netlify serve` (COOP/COEP)
    * `r2.test` -> Toxiproxy -> RustFS (cross-origin R2 simulation with `CORP: cross-origin`)
    * `embedder.test` -> cross-origin host verifying COOP/COEP isolation behavior
  * **Playwright Runner (`run-e2e.sh`):** Executes `tests/e2e/infra-chaos.spec.ts` against `app.test/?diag=1`.
* **Verified Container Ports, Healthchecks & Toxiproxy / Caddy Chaos Matrix (`infra/local-test-lab/docker-compose.test.yml` & `tests/e2e/infra-chaos.spec.ts`):**
  * **Services & Internal Ports (`wasm-lab` bridge network, no host port bindings required):**
    * `rustfs` (`rustfs/rustfs:<pinned-tag>`, exact tag/digest locked at execution time): S3 `:9000`, console `:9001`; `RUSTFS_CORS_ALLOWED_ORIGINS: "https://app.test"`; healthcheck `curl -fsS http://localhost:9000/health || exit 1` (`interval: 3s`, `timeout: 3s`, `retries: 10`).
    * `r2-seed` (`node:22-slim`): one-shot seeder (`depends_on: rustfs [service_healthy]`) running `node scripts/docker-seed-r2.mjs` against `http://rustfs:9000` (`R2_BUCKET: poke-breeder-test`, `R2_PUBLIC_BASE_URL: https://r2.test/poke-breeder-test`).
    * `toxiproxy` (`ghcr.io/shopify/toxiproxy:2.12.0`): TCP proxy `:19000 -> rustfs:9000`, REST API `:8474` (`depends_on: rustfs [service_healthy]`); healthcheck `["CMD", "/toxiproxy-cli", "-h", "http://localhost:8474", "list"]` — the image is scratch-based (no shell, no curl), so the image's own CLI performs the live REST probe (`GET /proxies`; unreachable API -> exit 1) (`interval: 3s`, `timeout: 3s`, `retries: 10`).
    * `netlify-app` (`node:22-slim`): `VITE_R2_PUBLIC_URL=https://r2.test/poke-breeder-test`, `npm run build && npx netlify serve --port 8888 --offline` on `:8888`; healthcheck `node -e "fetch('http://127.0.0.1:8888').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"` (`interval: 3s`, `timeout: 3s`, `retries: 15`).
    * `caddy` (`caddy:2-alpine`): TLS `:443` with `wasm-lab` network aliases `app.test`, `r2.test`, `embedder.test` and shared `caddy-pki:/data/caddy/pki` volume (`depends_on: netlify-app [service_healthy], toxiproxy [service_started]`).
    * `playwright` (thin variant of `mcr.microsoft.com/playwright:v1.52.0-noble` built from `infra/local-test-lab/Dockerfile.playwright`, which installs `libnss3-tools`): `NODE_EXTRA_CA_CERTS=/caddy-pki/authorities/local/root.crt` (Node-side TLS only), `TOXIPROXY_API=http://toxiproxy:8474`, `command: ["sh", "infra/local-test-lab/run-e2e.sh"]` (`depends_on: caddy [service_started], r2-seed [service_healthy]`). Browser TLS trust: `run-e2e.sh` imports the Caddy internal root CA into Chromium's Linux trust store — the NSS DB at `sql:$HOME/.pki/nssdb` — via `certutil -A -t "C,," -n caddy-local` (Chromium honors neither `NODE_EXTRA_CA_CERTS` nor `update-ca-certificates`, and the stock Playwright image ships no `certutil`), aborts the run if `certutil` is missing or the import fails, and hard-gates a real Chromium page load of `https://app.test/` with `ignoreHTTPSErrors=false` before the suite.
  * **Toxiproxy Toxic & Caddy Fault Configs:**
    * Mid-download 30% TCP drop (10 MB dummy): `POST /proxies/r2/toxics` `{ type: "limit_data", attributes: { bytes: 3000000 } }`, then delete toxic -> verifies `Range: 206` resume & integrity.
    * Firewall/VPN blackhole: `type: "timeout", attributes: { timeout: 0 }` (or `enabled: false` on proxy `r2`) -> `preflightBrain()` fails with `R2_UNREACHABLE` within `5s`.
    * Slow 3G/tethering + Abort: `type: "bandwidth", attributes: { rate: 128 }` (KB/s) + `latency: 300` ms -> `< 250ms` progress heartbeat + `STOP / ABORT` leaves zero orphan OPFS files.
    * Rate limit `429`: Caddy route `https://r2.test/rate-limited/*` returns `429` with `Retry-After: 1` for the first 2 requests -> automatic backoff.
  * **Additional Chaos Scenarios in `infra-chaos.spec.ts`:** R2 `HEAD` `200` + `Accept-Ranges: bytes` + `ETag` & `Range: 0-1023` (`206`), `crossOriginIsolated === true` & `SharedArrayBuffer` with zero COEP console errors, `embedder.test` unisolated `<iframe>` (`crossOriginIsolated === false`, `n_threads: 1`, `"OPEN IN FULL TAB"`), multi-tab `navigator.locks` (`'pokebreeder-storage'`) + Incognito OPFS denial (`new RelateDb()` `EPHEMERAL_RAM_STORE`), iOS UA + pre-set `sessionStorage.brain_boot_state = 'loading'` (`SAFE_GUARD` + auto-boot blocked), Discord WebView UA banner, and headless Chromium SwiftShader rejection (`wasm-simd` fallback).
  * **Optional P1 Cross-Engine Smoke Check:** Lightweight WebKit + Firefox Playwright smoke against `app.test/?diag=1` verifying `COOP`/`COEP`, `deviceMemory === undefined` tiering, and *MEMORY* boot, while keeping Chromium as the primary Toxiproxy chaos engine (Linux WebKit does not emulate iOS Jetsam).

---

## 4. Edge Cases, Failure Modes & Guardrails

* **OPFS `NoModificationAllowedError` in Multi-Tab Sessions:** Opening two tabs simultaneously against the same OPFS `FileSystemSyncAccessHandle` throws unhandled DOMExceptions inside the RelateDB WASM worker. Guardrail: acquire `navigator.locks.request('pokebreeder-storage', { ifAvailable: true })` before touching OPFS; degrade losing tabs to `in-memory` with the explicit multi-tab banner.
* **iOS Safari Infinite Reload Loop After Jetsam Kill:** Unprotected auto-resume of a 470–533 MB GGUF after an OS memory kill traps mobile users in a continuous crash loop. Guardrail: default iOS to `SAFE_GUARD` (Mobile Guard) and enforce Crash-Sentinel (`'loading'` -> `'crashed'`) so any tab kill halts auto-retry permanently until user override.
* **Silent Software WebGPU Slowdowns:** Chrome/Edge on headless VMs or outdated GPU drivers expose SwiftShader/Basic Render Driver as WebGPU adapters that crawl slower than WASM SIMD or hang shaders. Guardrail: explicitly reject software adapters during preflight and enforce the 12–15 s WebGPU watchdog with persistent `localStorage['pokebreeder_gpu_blacklisted'] = '1'`.
* **Stale ETag Mid-Resume Corruption:** If an asset is overwritten mid-download without `If-Range`, concatenating bytes from two different object versions corrupts the GGUF. Guardrail: content-addressed immutable filenames (`<name>-<hash>`), `If-Range: <ETag>` on every `Range` request, and mandatory size + `0x47475546` magic + SHA-256 verification before promoting `.part` to `.ready`.
* **Quota Exhaustion During *Silly Brain* <-> *Smart Brain* Toggle:** Keeping both 533 MB checkpoints simultaneously in OPFS can exceed browser quota on mid-tier laptops and mobile devices. Guardrail: `preflightBrain()` checks remaining quota and purges unreferenced `.gguf`/`.part` hashes before streaming the newly selected checkpoint.
* **Corporate Firewall Blocking `.gguf` Downloads:** Proxies that allow `index.html` while dropping `.gguf` requests can leave users staring at an indefinite spinner. Guardrail: 5 s `HEAD` preflight detects unreachable R2 assets immediately and routes the user cleanly to *MEMORY* / *Guided Terminal*.

---

## 5. Consuming Steps (`okf` Cross-Reference)

* **`step-b06-local-test-lab` (B06):** Builds `infra/local-test-lab/` (`docker-compose.test.yml`, `Caddyfile`, `run-e2e.sh`), `scripts/docker-seed-r2.mjs`, and the Playwright chaos harness (`tests/e2e/infra-chaos.spec.ts`).
* **`step-b07a1-infra-eyes` (B07a1):** Implements `netlify.toml`, `apps/web/vite.config.ts`, the MEMORY half of `apps/web/src/infra/*` (`manifest`, preflight stages 1–2, tiering, storage guard, `ProgressBus`, seed streamer, `relate.worker`), and the MEMORY controls of `apps/web/src/diag/DiagHarness.tsx`.
* **`step-b07a2-infra-brain` (B07a2):** Implements `wllama.worker.ts`, Stage-3 `preflightBrain`, GGUF streaming/GC, Crash-Sentinel, WebGPU watchdog, Mobile Guard, and the BRAIN controls of `DiagHarness.tsx`.
* **`step-b07b-r2-publish` (B07b):** Implements `scripts/r2-publish.mjs` and `scripts/verify-deploy-headers.mjs`, and publishes/audits the production R2 `manifest.json`.
* **`step-b08a-ui-eyes-mock` / `step-b08b-ui-eyes-wasm` (B08a / B08b):** Render the OPFS/`in-memory` status indicators and *"Clear local cache / OPFS"* control in the shell, then consume the RelateDB WASM Worker and `ProgressBus` once bound.
* **`step-b09a-ui-brain-local` / `step-b09b-ui-brain-promotion` (B09a / B09b):** Consume the `wllama` Worker, `manifest.ts` model switch (*Silly Brain* <-> *Smart Brain*), Mobile Guard (`SAFE_GUARD`), Crash-Sentinel, and `Abort` controls, first on the pilot substitute and then on the live manifest.
* **`step-b10-voice-tts` (B10):** Consumes `DeviceTier` / `BootCapabilities` outputs from `probeBootCapabilities()` and `preflightBrain()` for tier-aware audio gating.
* **`step-b12-qa-cross-device` (B12):** Validates `?diag=1`, WebGPU/WASM fallback (`QA-02`), Range 206 + OPFS + multi-tab (`QA-03`), physical iPhone `SAFE_GUARD` / `Q3_K_M` / Crash-Sentinel (`QA-05`), macOS Safari (`QA-06`), Android (`QA-07`), and WebViews/Brave (`QA-08`).
* **`step-b13-submission-release` (B13):** Runs final `scripts/verify-deploy-headers.mjs <production-netlify-url>` audit and verifies atomic R2 `manifest.json` integrity during `B13-PRE`.