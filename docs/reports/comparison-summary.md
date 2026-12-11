# Silly Brain vs Smart Brain — 13-metric Go/No-Go comparison

Gate decisions: **silly_brain (Q4_K_M)**: BASELINE_ONLY (promotable_to_r2=false) · **brain_plus (Q4_K_M)**: HACKATHON_GO (promotable_to_r2=true)

| Metric silly_brain (Q4_K_M) | brain_plus (Q4_K_M) |
| :--- | :--- | :--- |
| gbnf_format_pass_rate | 0.276 | 0.828 |
| dsl_tokens_mean | 22.748 | 18.424 |
| dsl_tokens_p95 | 30 | 31 |
| dsl_execution_success_rate | 0.276 | 0.764 |
| exact_intent_match | 0.244 | 0.756 |
| graph_result_equivalence | 0.152 | 0.704 |
| delta_vs_silly_brain_pp | 0 | 55.2 |
| constraint_negation_slot_f1 | 0.196 | 0.7727 |
| field_spuriousness_rate | 0.029 | 0.0193 |
| empty_result_honesty_rate | 0.1053 | 0.7193 |
| abstention_precision | 0 | 0.6863 |
| abstention_recall | 0 | 1 |
| prose_entity_hallucination_rate | 0.058 | 0 |
| prose_semantic_faithfulness | 0.087 | 0.9423 |
| latency_e2e_p95_sec | 1.787 | 2.32 |
| latency_task_a_p95_sec | 0.42 | 0.262 |
| peak_ram_mb | 408 | 902 |
| browser_wllama_parity | blocked parity=0 hangs=0 | executed parity=1 hangs=0 |
