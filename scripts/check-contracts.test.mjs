import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createContractsAjv, runContractsCheck, validateGbnfSyntax } from './check-contracts.mjs';

function listTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) {
      out.push(...listTsFiles(abs));
    } else if (entry.endsWith('.ts')) {
      out.push(abs);
    }
  }
  return out;
}

const tempDirs = [];

function makeTempContractsRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'pokebreeder-contracts-'));
  tempDirs.push(dir);
  cpSync(join(process.cwd(), 'contracts'), join(dir, 'contracts'), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/check-contracts.mjs', () => {
  it('passes on the frozen repository contracts/', () => {
    const res = runContractsCheck(process.cwd());
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.checkedSchemas).toBe(6);
  });

  it('rejects GBNF syntax with undefined non-terminals or {m,n} quantifiers', () => {
    const badUndefined = validateGbnfSyntax('root ::= missing-rule\n');
    expect(badUndefined.ok).toBe(false);
    expect(badUndefined.errors.some((e) => e.includes('missing-rule'))).toBe(true);

    const badQuantifier = validateGbnfSyntax('root ::= [a-z]{1,4}\n');
    expect(badQuantifier.ok).toBe(false);
    expect(badQuantifier.errors.some((e) => e.includes('{m,n}'))).toBe(true);

    const badMultiline = validateGbnfSyntax('root ::=\n  "a" | "b"\n');
    expect(badMultiline.ok).toBe(false);
    expect(badMultiline.errors.some((e) => e.includes('llama.cpp'))).toBe(true);
  });

  it('rejects contracts/prompts.json when dsl.gbnf SHA-256 drifts', () => {
    const root = makeTempContractsRoot();
    const promptsPath = join(root, 'contracts', 'prompts.json');
    const prompts = JSON.parse(readFileSync(promptsPath, 'utf8'));
    prompts.dsl_gbnf_sha256 = '0'.repeat(64);
    writeFileSync(promptsPath, JSON.stringify(prompts, null, 2), 'utf8');

    const res = runContractsCheck(root);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('dsl_gbnf_sha256 mismatch'))).toBe(true);
  });

  it('validates prompts.json even when dsl.gbnf is absent (B02-M03)', () => {
    const root = makeTempContractsRoot();
    rmSync(join(root, 'contracts', 'dsl.gbnf'));

    // With the grammar gone, prompts.json must still be schema-validated:
    // a corrupted prompts file fails the check instead of silently passing.
    const promptsPath = join(root, 'contracts', 'prompts.json');
    const prompts = JSON.parse(readFileSync(promptsPath, 'utf8'));
    delete prompts.abstain_pool;
    writeFileSync(promptsPath, JSON.stringify(prompts, null, 2), 'utf8');

    const res = runContractsCheck(root);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.startsWith('contracts/prompts.json schema error'))).toBe(true);

    // Restoring a valid prompts.json passes without dsl.gbnf present.
    const validPrompts = JSON.parse(readFileSync(join(process.cwd(), 'contracts', 'prompts.json'), 'utf8'));
    writeFileSync(promptsPath, JSON.stringify(validPrompts, null, 2), 'utf8');
    const okRes = runContractsCheck(root);
    expect(okRes.ok).toBe(true);
    expect(okRes.errors).toEqual([]);
  });

  it('enforces eval-report.schema.json allOf invariants (Q3_K_M iOS QA & WAIVED_GO)', () => {
    const ajv = createContractsAjv();
    const evalSchema = JSON.parse(
      readFileSync(join(process.cwd(), 'contracts', 'schemas', 'eval-report.schema.json'), 'utf8')
    );
    const validate = ajv.compile(evalSchema);

    const baseMetrics = {
      gbnf_format_pass_rate: 0.995,
      dsl_tokens_mean: 24,
      dsl_tokens_p95: 42,
      dsl_execution_success_rate: 0.99,
      exact_intent_match: 0.97,
      graph_result_equivalence: 0.9,
      delta_vs_silly_brain_pp: 30,
      constraint_negation_slot_f1: 0.94,
      field_spuriousness_rate: 0.01,
      empty_result_honesty_rate: 0.95,
      abstention_precision: 0.96,
      abstention_recall: 0.92,
      prose_entity_hallucination_rate: 0.01,
      prose_semantic_faithfulness: 0.93,
      latency_e2e_p95_sec: 8.5,
      latency_task_a_p95_sec: 1.1,
      peak_ram_mb: 900,
      browser_wllama_parity: {
        executed: true,
        passed: true,
        cases_tested: 20,
        ir_parity_rate: 1.0,
        hangs: 0,
      },
    };

    const categories = [
      'direct',
      'multi_constraint',
      'colloquial_slang',
      'impossible_empty',
      'out_of_scope_abstain',
      'multi_hop_hard',
      'in_domain_utility',
    ].map((category) => ({
      category,
      case_count: 35,
      graph_result_equivalence: 0.9,
      prose_semantic_faithfulness: category === 'out_of_scope_abstain' ? null : 0.93,
      failed_case_ids: [],
    }));

    const unverifiedQ3 = {
      schema_version: '1.0.0',
      eval_id: 'eval-20261208T100000Z-test',
      created_at: '2026-12-08T10:00:00Z',
      git_sha: 'a'.repeat(40),
      contract_version: 'dsl-v1-04b31074083f',
      dsl_gbnf_sha256: 'b'.repeat(64),
      pokedex_rl_sha256: 'c'.repeat(64),
      golden_set: {
        path: 'contracts/golden-eval.jsonl',
        sha256: 'd'.repeat(64),
        total_cases: 250,
        judge_model: 'gemma4',
        inference_params: {
          temperature: 0,
          cache_prompt: false,
          enable_thinking: false,
          kv_cache_type: 'q8_0',
        },
      },
      evaluations: [
        {
          model_role: 'brain_plus',
          quant: 'Q3_K_M',
          artifact_filename: 'pokebreeder.q3_k_m.gguf',
          artifact_sha256: 'e'.repeat(64),
          training_run_id: 'train-20261208T090000Z-run1',
          metrics: baseMetrics,
          category_breakdown: categories,
          gate_decision: {
            status: 'GO',
            promotable_to_r2: true,
            human_waiver: false,
            waiver_reason: null,
            ios_device_qa_verified: false,
            failed_thresholds: [],
            notes: 'Missing physical iPhone QA',
          },
          failed_cases_path: 'docs/reports/failures-brain-plus-q3.jsonl',
        },
      ],
      comparison_summary_path: 'docs/reports/comparison-summary.md',
    };

    expect(validate(unverifiedQ3)).toBe(false);
    unverifiedQ3.evaluations[0].gate_decision.ios_device_qa_verified = true;
    expect(validate(unverifiedQ3)).toBe(true);
  });

  it('enforces QG1 isomorphic boundary on packages/core/src (zero Node/DOM/WASM/Relate imports)', () => {
    const coreSrcDir = join(process.cwd(), 'packages', 'core', 'src');
    const tsFiles = listTsFiles(coreSrcDir);
    expect(tsFiles.length).toBeGreaterThan(10);

    const bannedImportRe =
      /(?:from\s+['"](?:node:|fs|path|crypto|child_process|os|url|@relate\/|@pokebreeder\/relate-node|wllama|react|react-dom)|import\s*\(\s*['"](?:node:|fs|path|crypto|@relate\/|wllama)|\bwindow\.|\bdocument\.)/;

    for (const file of tsFiles) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Banned non-isomorphic reference in ${file}`).not.toMatch(bannedImportRe);
    }
  });
});
