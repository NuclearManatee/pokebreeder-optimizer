---
id: "steps-graph"
title: "Build Graph — 15 Construction Blocks (B00–B13)"
kind: "graph"
viewer_visibility: "primary"
okf:
  version: "1.0"
  related_to:
    - target: "overview"
      relation: "implements"
elevator_pitch: >
  Maps PokéBreeder's deterministic 15-block construction graph (B00–B13, with
  B07 split into B07a browser runtime and B07b R2 promotion) from repository
  compliance and offline RelateDB ETL through solver logic, synthetic APIGen
  data, RunPod QAT fine-tuning, automated evaluation, WASM infrastructure,
  progressive-disclosure UI, and final Devpost release. Designed for parallel
  agent execution, the DAG decouples frontend development via
  MockBreederEngine while core, ML, and Docker chaos-testing lanes progress
  concurrently. Explicit milestones and hackathon cut-lines on optional audio
  modules (B10–B11) and experimental iOS Q3_K_M weights guarantee a verified,
  reproducible offline submission on schedule.
---

# Build Graph — 15 Construction Blocks (B00–B13)

## 1. Dependency DAG (Mermaid)

Every solid arrow below corresponds 1:1 to an `okf.depends_on` edge across `docs/steps/step-b00-*.md`–`step-b13-*.md` (dashed arrows denote optional Phase 3 stretch modules gated by feature flags and cut-lines):

```mermaid
flowchart TD
    B00["B00 · Repo & Compliance"]
    B01["B01 · Offline ETL & RelateDB (.rl)"]
    B02["B02 · Core DSL, Compiler & Solver"]
    B03a["B03a · Synth Pipeline & 5% Pilot"]
    B04a["B04a · ml/ Scripts & Pilot Dry Run"]
    B03b["B03b · Full Dataset (11,200 Rows)"]
    B04b["B04b · Full RunPod QAT & GGUF"]
    B05["B05 · Eval Harness & Headless CLI"]
    B06["B06 · Docker Local Test Lab"]
    B07a["B07a · Browser WASM Infra & ?diag=1"]
    B07b["B07b · Cloudflare R2 Publish & Live Audit"]
    B08["B08 · Web Shell & Eyes UI"]
    B09["B09 · Brain Orchestrator & Chat UI"]
    B10["B10 · Voice TTS (Optional)"]
    B11["B11 · Ears STT (Optional)"]
    B12["B12 · Cross-Device Physical QA"]
    B13["B13 · Freeze, Audit & Submission"]

    B00 --> B01
    B00 --> B02
    B00 --> B06
    B00 --> B08
    B00 --> B07a

    B01 --> B02
    B01 --> B03a
    B01 --> B03b
    B01 --> B05
    B01 --> B08
    B01 --> B13
    B01 --> B07a
    B01 --> B07b
    B02 --> B07b

    B02 --> B03a
    B02 --> B03b
    B02 --> B04a
    B02 --> B04b
    B02 --> B05
    B02 --> B08
    B02 --> B09
    B02 --> B07a

    B03a --> B04a
    B03a --> B03b
    B04a --> B03b
    B04a --> B04b
    B03b --> B04b
    B04b --> B05
    B04b --> B07b
    B04b --> B13

    B05 --> B07b
    B05 --> B12
    B05 --> B13

    B06 --> B07a

    B07a --> B05
    B07a --> B07b
    B07a --> B08
    B07a --> B09

    B07b --> B09
    B07b --> B12
    B07b --> B13

    B08 --> B09
    B08 --> B10
    B08 --> B12

    B09 --> B10
    B09 --> B11
    B09 --> B12

    B10 --> B11
    B10 -.-> B12
    B11 -.-> B12

    B12 --> B13

    classDef foundation fill:#e2e8f0,stroke:#475569,color:#0f172a
    classDef data fill:#fef3c7,stroke:#d97706,color:#451a03
    classDef core fill:#ede9fe,stroke:#7c3aed,color:#2e1065
    classDef ml fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    classDef infra fill:#cffafe,stroke:#0891b2,color:#164e63
    classDef ui fill:#d1fae5,stroke:#059669,color:#064e3b
    classDef audio fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
    classDef release fill:#1e293b,stroke:#0f172a,color:#f8fafc

    class B00 foundation
    class B01 data
    class B02 core
    class B03a,B03b,B04a,B04b,B05 ml
    class B06,B07a,B07b infra
    class B08,B09 ui
    class B10,B11 audio
    class B12,B13 release
```

---

## 2. Master Block Index & Parallel Tracks

| ID | Block | File | Owner | `depends_on` (`okf`) | `references_domains` (`okf`) | Track / Milestone | Cut-Line |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`B00`** | Repo & Compliance | `docs/steps/step-b00-repo-compliance.md` | Human + Agent | — | `domain-licensing-and-ip` | Track 0 · Foundation | **Mandatory** |
| **`B01`** | Offline ETL & RelateDB | `docs/steps/step-b01-etl-relate.md` | Agent | `step-b00-repo-compliance` | `domain-schema-gen9-relate`, `domain-licensing-and-ip` | Track A · Data & `.rl` Store | **Mandatory** |
| **`B02`** | Core DSL, Compiler & Solver | `docs/steps/step-b02-core-dsl-solver.md` | Agent | `step-b00-repo-compliance`, `step-b01-etl-relate` | `domain-dsl-and-contracts`, `domain-solver-ranking`, `domain-schema-gen9-relate`, `domain-ui-decoupling` | Track B · Isomorphic Core | **Mandatory** |
| **`B03a`** | Synth Pipeline & 5% Pilot | `docs/steps/step-b03a-synth-pilot.md` | Human + Agent | `step-b01-etl-relate`, `step-b02-core-dsl-solver` | `domain-synthetic-apigen`, `domain-dsl-and-contracts`, `domain-solver-ranking`, `domain-licensing-and-ip`, `domain-schema-gen9-relate` | Track C · *Brain Plus* ML | **Mandatory** (`done: true`) |
| **`B04a`** | `ml/` Scripts & Pilot Dry Run | `docs/steps/step-b04a-training-pilot.md` | Human + Agent | `step-b02-core-dsl-solver`, `step-b03a-synth-pilot` | `domain-ml-training-gguf`, `domain-dsl-and-contracts`, `domain-licensing-and-ip`, `domain-synthetic-apigen` | Track C · *Brain Plus* ML | **Mandatory** (Pilot Dry Run) |
| **`B03b`** | Full Synthetic Dataset (11,200) | `docs/steps/step-b03b-synth-full.md` | Human + Agent | `step-b01-etl-relate`, `step-b02-core-dsl-solver`, `step-b03a-synth-pilot`, `step-b04a-training-pilot` | `domain-synthetic-apigen`, `domain-dsl-and-contracts`, `domain-solver-ranking`, `domain-licensing-and-ip`, `domain-schema-gen9-relate` | Track C · *Brain Plus* ML | **Mandatory** (Volume Cut-Line) |
| **`B04b`** | Full RunPod Training & GGUF | `docs/steps/step-b04b-training-full.md` | Human + Agent | `step-b02-core-dsl-solver`, `step-b03b-synth-full`, `step-b04a-training-pilot` | `domain-ml-training-gguf`, `domain-dsl-and-contracts`, `domain-licensing-and-ip`, `domain-synthetic-apigen` | Track C · *Brain Plus* ML | **Mandatory** (`Q4_K_M`); Conditional (`Q3_K_M`) |
| **`B05`** | Eval Harness & CLI | `docs/steps/step-b05-eval-cli.md` | Human + Agent | `step-b01-etl-relate`, `step-b02-core-dsl-solver`, `step-b04b-training-full`, `step-b07a-infra-wasm` | `domain-eval-and-cli`, `domain-dsl-and-contracts`, `domain-solver-ranking`, `domain-ml-training-gguf`, `domain-schema-gen9-relate` | Track C · Eval & CLI | **Mandatory** (Go/No-Go + Stop Rule) |
| **`B06`** | Docker Local Test Lab | `docs/steps/step-b06-local-test-lab.md` | Agent | `step-b00-repo-compliance` | `domain-infra-wasm-r2` | Track D · WASM & R2 Infra | **Mandatory** |
| **`B07a`** | Browser WASM Infra & `?diag=1` | `docs/steps/step-b07a-infra-wasm.md` | Agent | `step-b00-repo-compliance`, `step-b01-etl-relate`, `step-b02-core-dsl-solver`, `step-b06-local-test-lab` | `domain-infra-wasm-r2`, `domain-dsl-and-contracts`, `domain-schema-gen9-relate` | Track D · WASM & R2 Infra | **Mandatory** |
| **`B07b`** | Cloudflare R2 Publish & Live Audit | `docs/steps/step-b07b-r2-publish.md` | Human + Agent | `step-b01-etl-relate`, `step-b02-core-dsl-solver`, `step-b04b-training-full`, `step-b05-eval-cli`, `step-b07a-infra-wasm` | `domain-infra-wasm-r2`, `domain-dsl-and-contracts`, `domain-licensing-and-ip`, `domain-eval-and-cli`, `domain-ml-training-gguf` | Track D · WASM & R2 Infra | **Mandatory** |
| **`B08`** | Web Shell & *Eyes* UI | `docs/steps/step-b08-ui-eyes.md` | Agent | `step-b00-repo-compliance`, `step-b01-etl-relate`, `step-b02-core-dsl-solver`, `step-b07a-infra-wasm` | `domain-ui-decoupling`, `domain-ui-design-system`, `domain-solver-ranking`, `domain-infra-wasm-r2`, `domain-licensing-and-ip`, `domain-dsl-and-contracts`, `domain-schema-gen9-relate` | Track E · **Milestone 1** | **Mandatory** (Playable Zero-LLM) |
| **`B09`** | *Brain* Orchestrator & UI | `docs/steps/step-b09-ui-brain.md` | Agent | `step-b02-core-dsl-solver`, `step-b07a-infra-wasm`, `step-b07b-r2-publish`, `step-b08-ui-eyes` | `domain-ui-decoupling`, `domain-ui-design-system`, `domain-dsl-and-contracts`, `domain-solver-ranking`, `domain-infra-wasm-r2` | Track E · **Milestone 2** | **Mandatory** (*Silly* <-> *Plus*) |
| **`B10`** | *Voice* TTS & Earcons | `docs/steps/step-b10-voice-tts.md` | Agent | `step-b08-ui-eyes`, `step-b09-ui-brain` | `domain-audio-voice-ears`, `domain-ui-design-system`, `domain-infra-wasm-r2`, `domain-licensing-and-ip` | Track F · Optional Audio | **Stretch L1** (Cutoff Dec 10, 14:00 CET) |
| **`B11`** | *Ears* STT (Push-to-Talk) | `docs/steps/step-b11-ears-stt.md` | Agent | `step-b09-ui-brain`, `step-b10-voice-tts` | `domain-audio-voice-ears`, `domain-ui-decoupling`, `domain-ui-design-system` | Track F · Optional Audio | **Stretch L2/3** (Cutoff Dec 10, 18:00 CET) |
| **`B12`** | Cross-Device Physical QA | `docs/steps/step-b12-qa-cross-device.md` | Human-Operated (Agent-assisted audit) | `step-b05-eval-cli`, `step-b07b-r2-publish`, `step-b08-ui-eyes`, `step-b09-ui-brain` | `domain-infra-wasm-r2`, `domain-eval-and-cli`, `domain-ui-decoupling`, `domain-ui-design-system`, `domain-audio-voice-ears` | Track G · Release Gate | **Mandatory** (All P0 `QA-01`..`QA-05`) |
| **`B13`** | Freeze, Audit & Submission | `docs/steps/step-b13-submission-release.md` | Human-Operated (Agent-assisted audit) | `step-b01-etl-relate`, `step-b04b-training-full`, `step-b05-eval-cli`, `step-b07b-r2-publish`, `step-b12-qa-cross-device` | `domain-licensing-and-ip`, `domain-schema-gen9-relate`, `domain-dsl-and-contracts`, `domain-eval-and-cli`, `domain-infra-wasm-r2`, `domain-ml-training-gguf`, `domain-audio-voice-ears` | Track G · **Final Release** | **Mandatory** (Target Dec 11, 22:00 CET) |

---

## 3. Critical Path, Parallelism & Hackathon Cut-Line

### 3.1 Critical Path & Parallel Execution Lanes
* **Critical Path (`B00 -> B01 -> B02 -> B03a -> B04a -> B03b -> B04b -> B05 -> B07b -> B09 -> B12 -> B13`):** Governed by 5% pilot verification (`B03a`) and RunPod pilot dry-run (`B04a`), full synthetic dataset generation (`B03b`, respecting the `Mon–Fri 11:50–18:05 UTC` DeepSeek off-peak guard), full RunPod training/quantization (`B04b`), and the 13-metric Golden Eval + `wllama` parity gate (`B05`).
* **Parallel Lane 1 — Infrastructure (`B06 -> B07a`):** Immediately after `B00`+`B02`+`B06`, an agent builds `infra/local-test-lab` (`B06`) and the browser WASM runtime (`apps/web/src/infra/*` + `?diag=1` in `B07a`) concurrently with `B03a`–`B04b`, unblocking `B05 QG3` (wllama parity), `B08` and both `B07b` and the UI blocks with zero DAG cycle. `B07b` (production R2 promotion) runs strictly after `B05` promotes `eval-report-final.json`.
* **Parallel Lane 2 — Frontend UI (`B08` Early Unlock via `MockBreederEngine`):** As soon as `B02` freezes `packages/core/src/contracts/` and `MockBreederEngine`, frontend agents build and E2E-test `B08 D1–D6` + `QG1–QG2` concurrently with `B03a`–`B06`, swapping `MockBreederEngine` for `WorkerBreederEngine` (`D7`) once `B01` + `B07a` land.
* **Parallel Lane 3 — Headless CLI (`B05`):** `apps/cli` requires only `B01` (`data/pokedex.rl`) + `B02` (`packages/core`) to validate direct RelateDB queries, adding `llama-server` end-to-end checks once `B04b` emits the final GGUFs.
* **Parallel Lane 4 — Golden Eval Pre-Authoring (`B05 Phase A`):** `contracts/golden-eval.jsonl` (250 human-authored cases validated via `packages/core` on `data/pokedex.rl`) is authored immediately after `B01 + B02` (no dependency on `B04b`), unblocking hard disjointness enforcement in `B03b` (`synth:full` / `QG3`) before RunPod full GPU training begins; `B05 Phase B` (model eval runner & Go/No-Go report) runs after `B04b`.
* **Two-Stage Pilot Sequence (`B03a -> B04a -> B03b -> B04b`):** Replaces any bidirectional pilot loop with explicit acyclic blocks: `(1)` `B03a` builds `tools/synth` + 5% pilot (`QG1 + QG2`, done) → `(2)` `B04a` validates `ml/` + RunPod pilot dry-run (`01_token_ledger.py` -> `02_train_lora_qat.py --mode pilot` -> `03_export_gguf.sh`) → `(3)` `B03b` runs `synth:full` (`QG3`, requiring `B04a` + `B05 Phase A`) → `(4)` `B04b` runs full RunPod training, final GGUF export, and `docs/reports/training-report-final.json`.

### 3.2 Mandatory Milestones & Hackathon Cut-Lines
1. **Milestone 1 (`B08` — *Give me eyes*):** Complete, playable offline RelateDB Graph Viewer, Guided Terminal, and Cypher Console with zero LLM dependency.
2. **Milestone 2 (`B09` — *Give me brain*):** Live in-browser `Qwen3.5-0.8B` (`wllama v4.0` + `dsl.gbnf`) with *Silly Brain* <-> *Brain Plus* toggle, `K = 1` Top-1 prose, and Mobile Guard (`SAFE_GUARD`) fallback on iOS.
3. **ML Tuning Stop Rule (`B05`):** If two consecutive fine-tuning iterations improve *Graph Result Equivalence* by `< 1.5` percentage points, freeze model weights and promote the best validated checkpoint. If that checkpoint is still below the `GO`/`CONDITIONAL_GO` target but passes every hard safety/runtime gate, the human lead may authorize `WAIVED_GO` (`human_waiver: true`, `promotable_to_r2: true`, reason logged); otherwise promotion stays blocked.
4. **Experimental iOS `Q3_K_M` Cut-Line (`B05` / `B12`):** Published to R2 **only** if it passes B5 `Q3_K_M` thresholds **and** physical iPhone `QA-05` stability (`0` Jetsam kills); otherwise omitted (`null` in `manifest.json`) while iOS remains on *Mobile Guard* + *Eyes*.
5. **Dataset Volume Cut-Line (`B03b`):** If `synth:full` throughput stalls under the `Mon–Fri 11:50–18:05 UTC` off-peak guard, freeze at `4,000–5,000` Task A + `1,600–2,000` Task B APIGen-verified rows (documented in `synth-summary.json`) rather than slipping `B04b`/`B12`. Schedule generation overnight CET with the off-peak guard enabled.
6. **Optional Audio Cut-Line (`B10` / `B11`):** Never started before Milestone 1, promoted *Brain Plus*, and Chrome Desktop budget checks pass; cut immediately via `VITE_ENABLE_PHASE3_*=false` at **Dec 10, 14:00 CET** (Level 1) or **Dec 10, 18:00 CET** (Level 2/3) to preserve the final 18–24 hours for `B12` QA and `B13` Devpost submission (**Dec 11, 2026, internal target 22:00 CET**).
