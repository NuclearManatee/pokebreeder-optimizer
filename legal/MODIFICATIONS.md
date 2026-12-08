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
