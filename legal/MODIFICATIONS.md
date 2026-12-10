# Model Modifications Notice (Apache-2.0 §4)

- **Upstream Model:** `Qwen/Qwen3.5-0.8B` (Apache-2.0)
- **Derivative Artifacts:** PokéBreeder *Silly Brain* (base quantized GGUF) and *Brain Plus* (fine-tuned quantized GGUF)
- **License:** Apache-2.0 (see `LICENSE-APACHE-2.0.txt`)

## Summary of Modifications
The distributed *Brain Plus* weights are fine-tuned and quantized derivatives of `Qwen/Qwen3.5-0.8B`:
1. **Fine-Tuning:** LoRA BF16 supervised fine-tuning on synthetic PokéBreeder Task A (DSL extraction) and Task B (Top-1 action explanation) traces.
2. **Quantization-Aware Training:** Late-stage TorchAO QAT.
3. **GGUF Export & Quantization:** `llama.cpp` conversion and `llama-imatrix` K-quantization (`Q4_K_M`, optional `Q4_K_S` / `Q3_K_M`).

> *Note: Upstream `Qwen/Qwen3.5-0.8B` repository verified (`LICENSE` Apache-2.0 present; no separate upstream `NOTICE` file). Final training run and GGUF hashes are populated after `B04b` RunPod execution.*

## B04b Provenance Record

The *Silly Brain* base artifact is `qwen3.5-0.8b-base.q4_k_m.gguf`, exported with the same pinned `llama.cpp` commit as *Brain Plus*. Its SHA-256 is recorded here because `contracts/schemas/training-report.schema.json` (`artifacts[]`, `maxItems: 3`) covers only the fine-tuned *Brain Plus* GGUFs; the staging manifest also carries `silly_brain_sha256` for machine reads.

| Artifact | Quant | SHA-256 | Bytes |
| :--- | :--- | :--- | :--- |
| `qwen3.5-0.8b-base.q4_k_m.gguf` | `Q4_K_M` | `e23f65fc343fc44cb6c00083102ca2688e754f3fb0fce739094962decfd04e27` | `547308640` |

- Full `run_id`: `train-20261210T144619Z-full`
- `llama.cpp` commit: `0a59041a37667478c8dd35f5b37ed264455372ef`
- *Brain Plus* digests: `docs/reports/training-report-final.json`
