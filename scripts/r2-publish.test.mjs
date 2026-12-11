/**
 * B07b QG1 — negative promotion, atomicity, rollback and dry-run coverage for
 * scripts/r2-publish.mjs (docs/steps/step-b07b-r2-publish.md §4.1/§4.2 QG1).
 *
 * Deterministic and offline: every network call goes through an ordered fake
 * fetch queue (pattern of scripts/finetune/r2.test.mjs), the clock is fixed and
 * git provenance is injected. Real repo files are only read (contracts/,
 * artifacts/db seed, legal/, data/pokedex.rl); report + GGUF fixtures are
 * synthesized in a temp dir so no real weight binary is ever hashed. Any
 * out-of-order or extra fetch call fails the test.
 *
 * Note on R2P-023 from the coverage matrix: eval-report.schema.json `allOf`
 * already forces `ios_device_qa_verified: true` whenever a Q3_K_M entry is
 * promotable, so "promotable Q3 without iOS proof" is a schema-invalid report
 * and the publisher rejects it (stricter than the matrix row).
 *
 * Run: npx vitest run scripts/r2-publish.test.mjs
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Fixture GGUFs are >= 100 MB (manifest.schema.json size floor) and are hashed
// repeatedly across tests; allow generous per-test time under full-suite load.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { CliError } from './finetune/errors.mjs';
import { runPublish } from './r2-publish.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PIN = {
  contract_version: 'dsl-v1-799c85c7dbf5',
  dsl_gbnf_sha256: '799c85c7dbf5ca92ebb45b90886f9005baaca6d95c7fb34e661de835b64e33d6',
};
const GIT_SHA = 'a'.repeat(40);
const NEW_VERSION = 'rel-20261210T180000Z-aaaaaaa';
const OLD_VERSION = 'rel-20261209T120000Z-bbbbbbb';
const TARGET_VERSION = 'rel-20261210T170000Z-ccccccc';
const PUBLIC_BASE = 'https://assets.example.test';
const RETRY_OFF = { sleep: async () => {}, jitter: () => 0 };

const REAL_SEED_PATH = join(ROOT, 'artifacts', 'db', 'pokedex-seed-934a990f8078.json.gz');
const SEED_NAME = 'pokedex-seed-934a990f8078.json.gz';
const SEED_BYTES = readFileSync(REAL_SEED_PATH);
const SEED_SHA = sha256Hex(SEED_BYTES);
const LEGAL_FILES = {
  license: { key: 'legal/LICENSE-APACHE-2.0.txt', path: join(ROOT, 'legal', 'LICENSE-APACHE-2.0.txt') },
  notice: { key: 'legal/THIRD_PARTY_NOTICES.md', path: join(ROOT, 'THIRD_PARTY_NOTICES.md') },
  mods: { key: 'legal/MODIFICATIONS.md', path: join(ROOT, 'legal', 'MODIFICATIONS.md') },
};
for (const entry of Object.values(LEGAL_FILES)) {
  entry.bytes = readFileSync(entry.path);
  entry.sha256 = sha256Hex(entry.bytes);
  entry.size = entry.bytes.length;
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// ---------------------------------------------------------------------------
// Fake fetch: strict ordered queue. Entries are { name, respond } where respond
// is a Response or (url, init) => Response. Extra/missing calls fail loudly.
// ---------------------------------------------------------------------------
function fakeFetch(plan) {
  const calls = [];
  let callIndex = 0;
  const impl = async (url, init) => {
    const next = plan.shift();
    const target = new URL(String(url));
    const key = keyFromUrl(target);
    if (!next) throw new Error(`fake fetch exhausted: unexpected call ${init?.method} ${key || target.href}`);
    callIndex += 1;
    // Honesty guard: every plan entry declares the exact method and target it
    // expects on the wire; a mismatch fails instead of silently passing.
    if (next.method && init?.method !== next.method) {
      throw new Error(`fake fetch call #${callIndex}: expected ${next.method} ${next.key ?? next.pathSuffix ?? ''}, got ${init.method} ${key || target.href}`);
    }
    if (next.key && key !== next.key) {
      throw new Error(`fake fetch call #${callIndex}: expected ${init.method} ${next.key}, got ${init.method} ${key}`);
    }
    if (next.pathSuffix && !target.pathname.endsWith(next.pathSuffix)) {
      throw new Error(`fake fetch call #${callIndex}: expected path ending ${next.pathSuffix}, got ${target.pathname}`);
    }
    const res = typeof next.respond === 'function' ? await next.respond(url, init) : next.respond;
    calls.push({ name: next.name, url: target, init, res });
    // Drain unconsumed file-stream bodies so no late 'error'/'open' events leak
    // after the fixture dir is removed in cleanup.
    const body = init?.body;
    if (body && typeof body.pipe === 'function') {
      body.on('error', () => {});
      body.resume();
      await new Promise((done) => {
        body.on('end', done);
        body.on('close', done);
      });
    }
    return res;
  };
  return { calls, impl };
}

const R200 = (headers = {}) => new Response(null, { status: 200, headers });
const withStatus = (code) => new Response(null, { status: code });
const withBody = (buf, headers = {}) => new Response(buf, { status: 200, headers });

function keyFromUrl(url) {
  // Signed S3 path = /<bucket>/<key...>; the bucket is the first segment.
  return url.pathname.split('/').slice(2).join('/');
}

const putCalls = (calls) => calls.filter((c) => c.init.method === 'PUT');
const putKeys = (calls) => putCalls(calls).map((c) => keyFromUrl(c.url));
const manifestPutCalls = (calls) =>
  putCalls(calls).filter((c) => keyFromUrl(c.url) === 'manifest.json' || keyFromUrl(c.url).startsWith('manifests/'));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
// Model files must be >= 100 MB so the built manifest satisfies
// manifest.schema.json ModelVariant.sizeBytes >= 100000000.
const VARIANT_SIZE = 100_000_000;

function ggufBytes(size, name) {
  const buf = Buffer.alloc(size);
  buf.write('GGUF', 0, 'ascii');
  for (let i = 0; i < name.length; i += 1) {
    buf[16 + i] = name.charCodeAt(i);
  }
  buf[size - 1] = name.length % 256;
  return buf;
}

const GREEN_METRICS = {
  gbnf_format_pass_rate: 0.999,
  dsl_tokens_mean: 30,
  dsl_tokens_p95: 55,
  dsl_execution_success_rate: 0.99,
  exact_intent_match: 0.97,
  graph_result_equivalence: 0.9,
  delta_vs_silly_brain_pp: 40,
  constraint_negation_slot_f1: 0.95,
  field_spuriousness_rate: 0.01,
  empty_result_honesty_rate: 0.95,
  abstention_precision: 0.97,
  abstention_recall: 0.93,
  prose_entity_hallucination_rate: 0.01,
  prose_semantic_faithfulness: 0.94,
  latency_e2e_p95_sec: 8,
  latency_task_a_p95_sec: 1,
  peak_ram_mb: 900,
  browser_wllama_parity: { executed: true, passed: true, cases_tested: 20, ir_parity_rate: 1, hangs: 0 },
};

const SEVEN_CATEGORIES = [
  'direct',
  'multi_constraint',
  'colloquial_slang',
  'impossible_empty',
  'out_of_scope_abstain',
  'multi_hop_hard',
  'in_domain_utility',
];

function greenGate(overrides = {}) {
  return {
    status: 'GO',
    promotable_to_r2: true,
    human_waiver: false,
    waiver_reason: null,
    ios_device_qa_verified: false,
    failed_thresholds: [],
    notes: '',
    ...overrides,
  };
}

function categoryBreakdown() {
  return SEVEN_CATEGORIES.map((category) => ({
    category,
    case_count: 35,
    graph_result_equivalence: 0.9,
    prose_semantic_faithfulness: category === 'out_of_scope_abstain' ? null : 0.9,
    failed_case_ids: [],
  }));
}

function greenEvalReport(files) {
  const evaluations = [
    {
      model_role: 'silly_brain',
      quant: 'Q4_K_M',
      artifact_filename: 'qwen3.5-0.8b-base.q4_k_m.gguf',
      artifact_sha256: files['qwen3.5-0.8b-base.q4_k_m.gguf'].sha256,
      training_run_id: null,
      metrics: { ...GREEN_METRICS },
      category_breakdown: categoryBreakdown(),
      gate_decision: greenGate({ status: 'BASELINE_ONLY', promotable_to_r2: false }),
      failed_cases_path: 'docs/reports/failures-silly_brain-q4_k_m.jsonl',
    },
    {
      model_role: 'brain_plus',
      quant: 'Q4_K_M',
      artifact_filename: 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf',
      artifact_sha256: files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf'].sha256,
      training_run_id: 'train-20261210T160000Z-fixture',
      metrics: { ...GREEN_METRICS },
      category_breakdown: categoryBreakdown(),
      gate_decision: greenGate(),
      failed_cases_path: 'docs/reports/failures-brain_plus-q4_k_m.jsonl',
    },
  ];
  if (files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_s.gguf']) {
    evaluations.push({
      model_role: 'brain_plus',
      quant: 'Q4_K_S',
      artifact_filename: 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_s.gguf',
      artifact_sha256: files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_s.gguf'].sha256,
      training_run_id: 'train-20261210T160000Z-fixture',
      metrics: { ...GREEN_METRICS },
      category_breakdown: categoryBreakdown(),
      gate_decision: greenGate(),
      failed_cases_path: 'docs/reports/failures-brain_plus-q4_k_s.jsonl',
    });
  }
  if (files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q3_k_m.gguf']) {
    evaluations.push({
      model_role: 'brain_plus',
      quant: 'Q3_K_M',
      artifact_filename: 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q3_k_m.gguf',
      artifact_sha256: files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q3_k_m.gguf'].sha256,
      training_run_id: 'train-20261210T160000Z-fixture',
      metrics: { ...GREEN_METRICS },
      category_breakdown: categoryBreakdown(),
      gate_decision: greenGate({ ios_device_qa_verified: true }),
      failed_cases_path: 'docs/reports/failures-brain_plus-q3_k_m.jsonl',
    });
  }
  return {
    schema_version: '1.0.0',
    eval_id: 'eval-20261210T160000Z-fixture',
    created_at: '2026-12-10T16:00:00Z',
    git_sha: GIT_SHA,
    contract_version: PIN.contract_version,
    dsl_gbnf_sha256: PIN.dsl_gbnf_sha256,
    pokedex_rl_sha256: sha256Hex(readFileSync(join(ROOT, 'data', 'pokedex.rl'))),
    golden_set: {
      path: 'contracts/golden-eval.jsonl',
      sha256: sha256Hex(readFileSync(join(ROOT, 'contracts', 'golden-eval.jsonl'))),
      total_cases: 250,
      judge_model: 'gemma4',
      inference_params: { temperature: 0, cache_prompt: false, enable_thinking: false, kv_cache_type: 'q8_0' },
    },
    evaluations,
    comparison_summary_path: 'docs/reports/comparison-summary.md',
  };
}

function greenTrainingReport(files) {
  const artifacts = [
    {
      quant: 'Q4_K_M',
      filename: 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf',
      size_bytes: files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf'].size,
      sha256: files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf'].sha256,
    },
  ];
  for (const [quant, name] of [
    ['Q4_K_S', 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_s.gguf'],
    ['Q3_K_M', 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q3_k_m.gguf'],
  ]) {
    if (files[name]) {
      artifacts.push({ quant, filename: name, size_bytes: files[name].size, sha256: files[name].sha256 });
    }
  }
  return {
    schema_version: '1.0.0',
    run_id: 'train-20261210T160000Z-fixture',
    created_at: '2026-12-10T16:00:00Z',
    git_sha: GIT_SHA,
    contract_version: PIN.contract_version,
    dsl_gbnf_sha256: PIN.dsl_gbnf_sha256,
    run_mode: 'full',
    base_model: 'Qwen/Qwen3.5-0.8B',
    dataset: {
      train_rows: 10080,
      val_rows: 560,
      imatrix_calib_samples: 250,
      train_sha256: '1'.repeat(64),
      val_sha256: '2'.repeat(64),
      imatrix_calib_sha256: null,
    },
    environment: {
      gpu_name: 'RTX 4090',
      vram_gb: 24,
      peak_vram_gb: 9.1,
      cuda_version: '12.4',
      python_version: '3.11',
      unsloth_version: '2026.1.0',
      torchao_version: '0.10.0',
      llama_cpp_commit: 'de96f03cd',
      wall_time_sec: 2100,
    },
    hyperparameters: {
      common: {
        precision: 'bf16',
        lora_r: 32,
        lora_alpha: 64,
        target_modules: 'all-linear',
        lora_dropout: 0.05,
        weight_decay: 0.01,
        max_grad_norm: 1,
        max_length: 768,
        effective_batch_size: 16,
        assistant_only_loss: true,
        seed: 42,
      },
      stage1_lora_bf16: {
        epochs: 2,
        learning_rate: 0.00018,
        lr_scheduler: 'cosine',
        warmup_ratio: 0.05,
        eval_interval_epochs: 0.25,
      },
      stage2_qat_torchao: {
        enabled: true,
        quant_scheme: 'int4',
        epochs: 0.75,
        learning_rate: 0.00004,
        lr_scheduler: 'cosine',
        warmup_ratio: 0.05,
        eval_interval_epochs: 0.25,
      },
    },
    token_ledger: {
      passed: true,
      max_length: 768,
      truncation_count: 0,
      zero_label_rows: 0,
      eos_in_loss_mask_all: true,
      contract_version_mismatch_count: 0,
      task_a_tokens: {
        row_count: 7200,
        min: 20,
        p50: 34,
        p95: 58,
        max: 96,
        assistant_loss_tokens: 400000,
        assistant_loss_share_pct: 52,
      },
      task_b_tokens: {
        row_count: 2880,
        min: 45,
        p50: 70,
        p95: 90,
        max: 160,
        assistant_loss_tokens: 300000,
        assistant_loss_share_pct: 48,
      },
      loss_split_warning: false,
      chat_template_parity: { passed: true, probes_tested: 3, mismatches: [] },
    },
    val_curves: {
      stage1: [{ step: 100, epoch: 0.25, train_loss: 1.2, val_loss_total: 1.0, val_loss_task_a: 0.8, val_loss_task_b: 1.2 }],
      stage2: [{ step: 200, epoch: 0.25, train_loss: 1.0, val_loss_total: 0.9, val_loss_task_a: 0.7, val_loss_task_b: 1.1 }],
      selected_checkpoint: { stage: 'stage2', step: 200, epoch: 0.25, val_loss_task_a: 0.7, val_loss_task_b: 1.1 },
    },
    merge_and_export: {
      nan_or_inf_tensors: 0,
      tokenizer_restored_from_base: true,
      imatrix_used: true,
      imatrix_sha256: '3'.repeat(64),
    },
    smoke_test: {
      passed: true,
      queries_per_artifact: 10,
      results_by_quant: artifacts.map((a) => ({
        quant: a.quant,
        passed: true,
        total_queries: 10,
        gbnf_rejections: 0,
        hangs_or_loops: 0,
        think_tag_leaks: 0,
        utf8_errors: 0,
      })),
    },
    artifacts,
  };
}

function makeFixtures({ withQ3 = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'b07b-publish-'));
  const modelsDir = join(dir, 'models');
  const audioDir = join(dir, 'audio');
  mkdirSync(modelsDir, { recursive: true });
  mkdirSync(audioDir, { recursive: true });

  const names = [
    'qwen3.5-0.8b-base.q4_k_m.gguf',
    'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf',
    'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_s.gguf',
  ];
  if (withQ3) {
    names.push('pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q3_k_m.gguf');
  }
  const files = {};
  for (const name of names) {
    const buf = ggufBytes(VARIANT_SIZE, name);
    const path = join(modelsDir, name);
    writeFileSync(path, buf);
    files[name] = { path, buf, sha256: sha256Hex(buf), size: buf.length };
  }

  const piper = Buffer.from('piper-onnx-fixture-bytes');
  const moonshine = Buffer.from('moonshine-onnx-fixture-bytes');
  writeFileSync(join(audioDir, 'piper.onnx'), piper);
  writeFileSync(join(audioDir, 'moonshine.onnx'), moonshine);
  const audio = {
    piper: { bytes: piper, sha256: sha256Hex(piper), size: piper.length },
    moonshine: { bytes: moonshine, sha256: sha256Hex(moonshine), size: moonshine.length },
  };

  const evalReport = greenEvalReport(files);
  const trainingReport = greenTrainingReport(files);
  const evalReportPath = join(dir, 'eval-report-final.json');
  const trainingReportPath = join(dir, 'training-report-final.json');
  writeFileSync(evalReportPath, JSON.stringify(evalReport, null, 2));
  writeFileSync(trainingReportPath, JSON.stringify(trainingReport, null, 2));

  return { dir, modelsDir, audioDir, audio, files, evalReport, trainingReport, evalReportPath, trainingReportPath };
}

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2));

function variantSpec(filename, targetTier, recommendedMinRamMb) {
  const f = SHARED_FX.files[filename];
  const quant = filename.includes('q4_k_s') ? 'Q4_K_S' : filename.includes('q3_k_m') ? 'Q3_K_M' : 'Q4_K_M';
  return {
    url: `${PUBLIC_BASE}/models/${filename}`,
    filename,
    quant,
    sizeBytes: f.size,
    sha256: f.sha256,
    recommendedMinRamMb,
    targetTier,
  };
}

function greenAttribution() {
  return {
    upstream_model: 'Qwen/Qwen3.5-0.8B',
    license: 'Apache-2.0',
    license_url: `${PUBLIC_BASE}/legal/LICENSE-APACHE-2.0.txt`,
    notice_url: `${PUBLIC_BASE}/legal/THIRD_PARTY_NOTICES.md`,
    modifications_url: `${PUBLIC_BASE}/legal/MODIFICATIONS.md`,
    data_attribution:
      'Structured Pokémon data compiled from PokeAPI/api-data (BSD-3-Clause); unofficial fan project not affiliated with Nintendo, Creatures Inc., GAME FREAK inc., or The Pokémon Company.',
  };
}

// A schema-valid manifest from an older release (the "live root" fixture).
function priorManifestBytes({ audio = null } = {}) {
  const prior = {
    schema_version: '1.0.0',
    manifest_version: OLD_VERSION,
    published_at: '2026-12-09T12:00:00Z',
    git_sha: 'b'.repeat(40),
    contract_version: PIN.contract_version,
    dsl_gbnf_sha256: PIN.dsl_gbnf_sha256,
    attribution: greenAttribution(),
    database: {
      seed: {
        url: `${PUBLIC_BASE}/db/${SEED_NAME}`,
        filename: SEED_NAME,
        sizeBytes: SEED_BYTES.length,
        sha256: SEED_SHA,
        compression: 'gzip',
        uncompressedSizeBytes: 10240,
        domainPerimeter: 'strict-gen9-scarlet-violet',
      },
    },
    models: {
      silly_brain: {
        display_name: 'Silly Brain (Base)',
        base_model: 'Qwen/Qwen3.5-0.8B',
        variants: {
          q4_k_m: variantSpec('qwen3.5-0.8b-base.q4_k_m.gguf', 'desktop_default', 4096),
        },
      },
      brain_plus: {
        display_name: 'Brain Plus (Fine-Tuned)',
        base_model: 'Qwen/Qwen3.5-0.8B',
        training_run_id: 'train-20261209T120000Z-old',
        eval_id: 'eval-20261209T120000Z-old',
        variants: {
          q4_k_m: variantSpec('pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf', 'desktop_default', 4096),
          q4_k_s: null,
          q3_k_m: null,
        },
      },
    },
    audio,
  };
  return Buffer.from(`${JSON.stringify(prior, null, 2)}\n`, 'utf8');
}

let SHARED_FX;

beforeAll(() => {
  SHARED_FX = makeFixtures();
});

afterAll(() => {
  rmSync(SHARED_FX.dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Queue plan for a full publish (exact call order the implementation must follow)
// ---------------------------------------------------------------------------
function planPublish({
  fx = SHARED_FX,
  rootStatus = 404,
  rootBody = null,
  rootEtag = null,
  promotedVariants = ['q4_k_m', 'q4_k_s'],
  withAudio = false,
  carriedAudio = null,
  legalGets = 'ok',
  oldArchiveHead = 'missing',
  rootPutRespond = null,
} = {}) {
  const put = (name, key) => ({ name, method: 'PUT', key, respond: () => R200({ etag: '"put-etag"' }) });
  const head = (name, key, size, sha) => ({
    name,
    method: 'HEAD',
    key,
    respond: () => R200({ 'content-length': String(size), 'x-amz-meta-sha256': sha }),
  });
  const plan = [];
  plan.push({
    name: 'get-root',
    method: 'GET',
    key: 'manifest.json',
    respond: () => (rootStatus === 200 ? withBody(rootBody, rootEtag ? { etag: rootEtag } : {}) : withStatus(rootStatus)),
  });

  const seedKey = `db/${SEED_NAME}`;
  plan.push(put('put-seed', seedKey));
  const variantKeyOf = (variant) =>
    `models/${
      variant === 'q4_k_m'
        ? 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf'
        : variant === 'q4_k_s'
          ? 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_s.gguf'
          : 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q3_k_m.gguf'
    }`;
  for (const variant of promotedVariants) {
    plan.push(put(`put-${variant}`, variantKeyOf(variant)));
  }
  if (withAudio) {
    plan.push(put('put-audio-piper', 'audio/piper.onnx'));
    plan.push(put('put-audio-moonshine', 'audio/moonshine.onnx'));
  }
  for (const entry of Object.values(LEGAL_FILES)) {
    plan.push(put(`put-legal-${entry.key.split('/')[1].replace(/[_.]/g, '-').toLowerCase()}`, entry.key));
  }
  // Names must be stable for assertions:
  plan[plan.length - 3].name = 'put-legal-license';
  plan[plan.length - 2].name = 'put-legal-notice';
  plan[plan.length - 1].name = 'put-legal-mods';

  plan.push(head('head-seed', seedKey, SEED_BYTES.length, SEED_SHA));
  for (const variant of promotedVariants) {
    const f = fx.files[variantKeyOf(variant).replace('models/', '')];
    plan.push(head(`head-${variant}`, variantKeyOf(variant), f.size, f.sha256));
  }
  if (withAudio) {
    plan.push(head('head-audio-piper', 'audio/piper.onnx', fx.audio.piper.size, fx.audio.piper.sha256));
    plan.push(head('head-audio-moonshine', 'audio/moonshine.onnx', fx.audio.moonshine.size, fx.audio.moonshine.sha256));
  }
  plan.push(head('head-legal-license', LEGAL_FILES.license.key, LEGAL_FILES.license.size, LEGAL_FILES.license.sha256));
  plan.push(head('head-legal-notice', LEGAL_FILES.notice.key, LEGAL_FILES.notice.size, LEGAL_FILES.notice.sha256));
  plan.push(head('head-legal-mods', LEGAL_FILES.mods.key, LEGAL_FILES.mods.size, LEGAL_FILES.mods.sha256));
  if (carriedAudio) {
    plan.push(head('head-carry-piper', 'audio/piper.onnx', carriedAudio.piper.sizeBytes, carriedAudio.piper.sha256));
    if (carriedAudio.moonshine) {
      plan.push(head('head-carry-moonshine', 'audio/moonshine.onnx', carriedAudio.moonshine.sizeBytes, carriedAudio.moonshine.sha256));
    }
  }

  const range206 = (total) =>
    new Response(null, {
      status: 206,
      headers: {
        'accept-ranges': 'bytes',
        etag: '"range-etag"',
        'content-range': `bytes 0-1023/${total}`,
        'cross-origin-resource-policy': 'cross-origin',
        'access-control-allow-origin': '*',
      },
    });
  plan.push({
    name: 'get-legal-license',
    method: 'GET',
    pathSuffix: `/${LEGAL_FILES.license.key}`,
    respond: () => (legalGets === 'ok' ? withBody(LEGAL_FILES.license.bytes) : withStatus(legalGets)),
  });
  plan.push({
    name: 'get-legal-notice',
    method: 'GET',
    pathSuffix: `/${LEGAL_FILES.notice.key}`,
    respond: () => (legalGets === 'ok' ? withBody(LEGAL_FILES.notice.bytes) : withStatus(legalGets)),
  });
  plan.push({
    name: 'get-legal-mods',
    method: 'GET',
    pathSuffix: `/${LEGAL_FILES.mods.key}`,
    respond: () => (legalGets === 'ok' ? withBody(LEGAL_FILES.mods.bytes) : withStatus(legalGets)),
  });
  plan.push({ name: 'get-range-seed', method: 'GET', pathSuffix: `/${seedKey}`, respond: () => range206(SEED_BYTES.length) });
  for (const variant of promotedVariants) {
    const f = fx.files[variantKeyOf(variant).replace('models/', '')];
    plan.push({ name: `get-range-${variant}`, method: 'GET', pathSuffix: `/${variantKeyOf(variant)}`, respond: () => range206(f.size) });
  }

  if (rootStatus === 200) {
    plan.push({
      name: 'head-archive-old',
      method: 'HEAD',
      key: `manifests/${OLD_VERSION}.json`,
      respond: () =>
        oldArchiveHead === 'missing'
          ? withStatus(404)
          : R200(
              oldArchiveHead.meta === false
                ? { 'content-length': String(oldArchiveHead.size) }
                : { 'content-length': String(oldArchiveHead.size), 'x-amz-meta-sha256': oldArchiveHead.sha256 },
            ),
    });
    plan.push({ name: 'put-archive-old', method: 'PUT', key: `manifests/${OLD_VERSION}.json`, respond: () => R200() });
  }
  plan.push({ name: 'put-root', method: 'PUT', key: 'manifest.json', respond: rootPutRespond ?? (() => R200({ etag: '"new-root-etag"' })) });
  plan.push({ name: 'head-archive-new', method: 'HEAD', key: `manifests/${NEW_VERSION}.json`, respond: () => withStatus(404) });
  plan.push({ name: 'put-archive-new', method: 'PUT', key: `manifests/${NEW_VERSION}.json`, respond: () => R200() });
  return plan;
}

function runOptions(fx, { argv = [], env: envOverrides = {}, overrides = {}, rootStatus = 404 } = {}) {
  return {
    repoRoot: ROOT,
    env: {
      R2_ENDPOINT: 'https://s3.example.test',
      R2_BUCKET: 'pokebreeder',
      R2_ACCESS_KEY_ID: 'TESTFAKEACCESSKEY',
      R2_SECRET_ACCESS_KEY: 'TESTFAKESECRETKEY-not-a-real-credential',
      VITE_R2_PUBLIC_URL: PUBLIC_BASE,
      VITE_ENABLE_WASM_AUDIO: 'false',
      ...envOverrides,
    },
    now: NOW,
    argv,
    retry: RETRY_OFF,
    overrides: {
      trainingReportPath: fx?.trainingReportPath,
      evalReportPath: fx?.evalReportPath,
      modelsDir: fx?.modelsDir,
      audioDir: fx?.audioDir,
      seedPath: REAL_SEED_PATH,
      gitSha: GIT_SHA,
      ...overrides,
    },
  };
}

const NOW = new Date('2026-12-10T18:00:00.000Z');

async function publish(options, plan) {
  const { calls, impl } = fakeFetch(plan);
  const result = await runPublish({ ...options, fetchImpl: impl });
  return { result, calls };
}

async function expectPublishRejection(options, plan, { noPuts = true, manifestOnly = false } = {}) {
  const { calls, impl } = fakeFetch(plan);
  let err;
  try {
    await runPublish({ ...options, fetchImpl: impl });
  } catch (caught) {
    err = caught;
  }
  expect(err).toBeInstanceOf(CliError);
  expect(err.exitCode).toBe(1);
  if (manifestOnly) {
    // Preceding immutable uploads are harmless (content-addressed, unreferenced);
    // the invariant is that no manifest-bearing write SUCCEEDED (an attempted
    // but failed root PUT is allowed and recorded).
    expect(manifestPutCalls(calls).filter((c) => c.res.ok)).toHaveLength(0);
  } else if (noPuts) {
    expect(putCalls(calls)).toHaveLength(0);
  }
  return { err, calls };
}

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------
describe('publish — happy path', () => {
  it('H1: first publish (GO) uploads immutables then root manifest then archive, with exact manifest content', async () => {
    const plan = planPublish({ rootStatus: 404 });
    const { result, calls } = await publish(runOptions(SHARED_FX), plan);

    expect(putCalls(calls).map((c) => c.name)).toEqual([
      'put-seed',
      'put-q4_k_m',
      'put-q4_k_s',
      'put-legal-license',
      'put-legal-notice',
      'put-legal-mods',
      'put-root',
      'put-archive-new',
    ]);

    const rootPut = calls.find((c) => c.name === 'put-root');
    expect(keyFromUrl(rootPut.url)).toBe('manifest.json');
    const manifest = JSON.parse(Buffer.from(rootPut.init.body).toString('utf8'));
    expect(result.manifest).toEqual(manifest);
    expect(manifest.manifest_version).toBe(NEW_VERSION);
    expect(manifest.published_at).toBe(NOW.toISOString());
    expect(manifest.git_sha).toBe(GIT_SHA);
    expect(manifest.contract_version).toBe(PIN.contract_version);
    expect(manifest.dsl_gbnf_sha256).toBe(PIN.dsl_gbnf_sha256);
    expect(manifest.attribution).toEqual(greenAttribution());
    expect(manifest.database.seed.filename).toBe(SEED_NAME);
    expect(manifest.database.seed.compression).toBe('gzip');
    expect(manifest.database.seed.domainPerimeter).toBe('strict-gen9-scarlet-violet');
    expect(manifest.database.seed.sha256).toBe(SEED_SHA);
    expect(manifest.database.seed.sizeBytes).toBe(SEED_BYTES.length);
    expect(manifest.database.seed.uncompressedSizeBytes).toBeGreaterThan(SEED_BYTES.length);
    expect(manifest.models.silly_brain.variants.q4_k_m.filename).toBe('qwen3.5-0.8b-base.q4_k_m.gguf');
    expect(manifest.models.brain_plus.training_run_id).toBe('train-20261210T160000Z-fixture');
    expect(manifest.models.brain_plus.eval_id).toBe('eval-20261210T160000Z-fixture');
    expect(manifest.models.brain_plus.variants.q4_k_m.quant).toBe('Q4_K_M');
    expect(manifest.models.brain_plus.variants.q4_k_m.targetTier).toBe('desktop_default');
    expect(manifest.models.brain_plus.variants.q4_k_s).not.toBeNull();
    expect(manifest.models.brain_plus.variants.q3_k_m).toBeNull();
    expect(manifest.audio).toBeNull();

    const newArchive = calls.find((c) => c.name === 'put-archive-new');
    expect(keyFromUrl(newArchive.url)).toBe(`manifests/${NEW_VERSION}.json`);
    expect(Buffer.from(newArchive.init.body).equals(Buffer.from(rootPut.init.body))).toBe(true);
    // No further write to root manifest.json after the root PUT (new-version
    // archive is a distinct immutable object).
    expect(putCalls(calls).filter((c) => keyFromUrl(c.url) === 'manifest.json')).toHaveLength(1);
  });

  it('H2: cache-control and sha metadata: root max-age=60; immutable objects; legal 3600', async () => {
    const plan = planPublish({ rootStatus: 404 });
    const { calls } = await publish(runOptions(SHARED_FX), plan);

    const cc = (name) => calls.find((c) => c.name === name)?.init.headers['cache-control'];
    expect(cc('put-root')).toBe('public, max-age=60');
    expect(cc('put-seed')).toBe('public, max-age=31536000, immutable');
    expect(cc('put-q4_k_m')).toBe('public, max-age=31536000, immutable');
    expect(cc('put-q4_k_s')).toBe('public, max-age=31536000, immutable');
    expect(cc('put-legal-license')).toBe('public, max-age=3600');
    expect(cc('put-legal-notice')).toBe('public, max-age=3600');
    expect(cc('put-legal-mods')).toBe('public, max-age=3600');
    expect(cc('put-archive-new')).toBe('public, max-age=31536000, immutable');

    const q4kmFile = SHARED_FX.files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf'];
    expect(calls.find((c) => c.name === 'put-seed').init.headers['x-amz-meta-sha256']).toBe(SEED_SHA);
    expect(calls.find((c) => c.name === 'put-q4_k_m').init.headers['x-amz-meta-sha256']).toBe(q4kmFile.sha256);
  });

  it('H3: --with-audio uploads both ONNX assets and populates manifest.audio', async () => {
    const plan = planPublish({ rootStatus: 404, withAudio: true });
    const { result, calls } = await publish(
      runOptions(SHARED_FX, { argv: ['--with-audio'], env: { VITE_ENABLE_WASM_AUDIO: 'true' } }),
      plan,
    );
    const names = putCalls(calls).map((c) => c.name);
    expect(names).toContain('put-audio-piper');
    expect(names).toContain('put-audio-moonshine');
    expect(names.indexOf('put-audio-piper')).toBeLessThan(names.indexOf('put-root'));
    expect(result.manifest.audio.piper.license).toBe('MIT');
    expect(result.manifest.audio.moonshine.license).toBe('MIT');
    expect(result.manifest.audio.piper.notice_url).toBe(`${PUBLIC_BASE}/legal/THIRD_PARTY_NOTICES.md`);
    expect(result.manifest.audio.piper.sha256).toBe(SHARED_FX.audio.piper.sha256);
  });

  it('H4: VITE_ENABLE_WASM_AUDIO=false forces audio:null and zero audio calls', async () => {
    const plan = planPublish({ rootStatus: 404 });
    const { result, calls } = await publish(runOptions(SHARED_FX), plan);
    expect(result.manifest.audio).toBeNull();
    expect(putKeys(calls).some((k) => k.startsWith('audio/'))).toBe(false);
  });

  it('H5: promotable Q3_K_M with ios_device_qa_verified=true is promoted and uploaded', async () => {
    const fx = makeFixtures({ withQ3: true });
    try {
      const plan = planPublish({ fx, rootStatus: 404, promotedVariants: ['q4_k_m', 'q4_k_s', 'q3_k_m'] });
      const { result, calls } = await publish(runOptions(fx), plan);
      expect(result.manifest.models.brain_plus.variants.q3_k_m.quant).toBe('Q3_K_M');
      expect(result.manifest.models.brain_plus.variants.q3_k_m.targetTier).toBe('ios_experimental');
      expect(putKeys(calls)).toContain('models/pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q3_k_m.gguf');
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('H6: WAIVED_GO with full waiver proof publishes', async () => {
    const fx = makeFixtures();
    try {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision = greenGate({
        status: 'WAIVED_GO',
        human_waiver: true,
        waiver_reason: 'Two consecutive iterations improved graph equivalence < 1.5pp; hard gates green (human waiver per B5 stop rule).',
      });
      writeJson(fx.evalReportPath, report);
      const plan = planPublish({ fx, rootStatus: 404 });
      const { result } = await publish(runOptions(fx), plan);
      expect(result.manifest.manifest_version).toBe(NEW_VERSION);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('H10: HACKATHON_GO (amended release) with recorded deficits publishes and logs the obligation', async () => {
    const fx = makeFixtures();
    try {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision = greenGate({
        status: 'HACKATHON_GO',
        human_waiver: true,
        waiver_reason: 'Human lead accepts the hackathon release: beats Silly Brain while hard gates fail (amended domain-eval-and-cli §3.3).',
        failed_thresholds: [
          'gbnf_format_pass_rate 0.971 < min 0.99',
          'dsl_execution_success_rate 0.942 < min 0.98',
        ],
        notes: 'Hackathon release with accepted deficits; UI and README disclaimers mandatory per amended domain-eval-and-cli §3.3.',
      });
      writeJson(fx.evalReportPath, report);
      const plan = planPublish({ fx, rootStatus: 404 });
      const { result } = await publish(runOptions(fx), plan);
      expect(result.manifest.manifest_version).toBe(NEW_VERSION);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('H11: HACKATHON_GO may leave gbnf_format_pass_rate unmet (domain-eval-and-cli §3.3) and still publishes', async () => {
    const fx = makeFixtures();
    try {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].metrics.gbnf_format_pass_rate = 0.828;
      report.evaluations[1].gate_decision = greenGate({
        status: 'HACKATHON_GO',
        human_waiver: true,
        waiver_reason: 'Human lead accepts the hackathon release: beats Silly Brain while GBNF format fails (amended domain-eval-and-cli §3.3).',
        failed_thresholds: ['gbnf_format_pass_rate 0.828 < min 0.99'],
        notes: 'Hackathon release with accepted deficits; UI and README disclaimers mandatory per amended domain-eval-and-cli §3.3.',
      });
      writeJson(fx.evalReportPath, report);
      const { result } = await publish(runOptions(fx), planPublish({ fx, rootStatus: 404 }));
      expect(result.manifest.manifest_version).toBe(NEW_VERSION);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('H12: HACKATHON_GO still refuses prose_entity_hallucination_rate above 0.02 (zero PUTs)', async () => {
    const fx = makeFixtures();
    try {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].metrics.prose_entity_hallucination_rate = 0.03;
      report.evaluations[1].gate_decision = greenGate({
        status: 'HACKATHON_GO',
        human_waiver: true,
        waiver_reason: 'Human lead accepts the hackathon release: beats Silly Brain while hard gates fail (amended domain-eval-and-cli §3.3).',
        failed_thresholds: ['prose_entity_hallucination_rate 0.03 > max 0.02'],
        notes: 'Hackathon release with accepted deficits; UI and README disclaimers mandatory per amended domain-eval-and-cli §3.3.',
      });
      writeJson(fx.evalReportPath, report);
      const { err } = await expectPublishRejection(runOptions(fx), planPublish({ fx, rootStatus: 404 }));
      expect(err.message).toContain('prose_entity_hallucination_rate');
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('H7: re-publish archives the OLD root under its own version before overwriting, new archive after root PUT', async () => {
    const oldBytes = priorManifestBytes();
    const plan = planPublish({ rootStatus: 200, rootBody: oldBytes, rootEtag: '"old-etag-1"' });
    const { calls } = await publish(runOptions(SHARED_FX, { rootStatus: 200 }), plan);

    const names = calls.map((c) => c.name);
    const idx = (n) => names.indexOf(n);
    expect(idx('head-archive-old')).toBeGreaterThan(idx('get-legal-mods'));
    expect(idx('put-archive-old')).toBeGreaterThan(idx('head-archive-old'));
    expect(idx('put-root')).toBeGreaterThan(idx('put-archive-old'));
    expect(idx('put-archive-new')).toBeGreaterThan(idx('put-root'));

    const archiveOld = calls.find((c) => c.name === 'put-archive-old');
    expect(keyFromUrl(archiveOld.url)).toBe(`manifests/${OLD_VERSION}.json`);
    expect(Buffer.from(archiveOld.init.body).equals(oldBytes)).toBe(true);
    expect(archiveOld.init.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    const rootPut = calls.find((c) => c.name === 'put-root');
    expect(rootPut.init.headers['if-match']).toBe('"old-etag-1"');
  });

  it('H8: audio carry-forward reuses the prior audio block without re-uploading it', async () => {
    const carried = {
      piper: {
        url: `${PUBLIC_BASE}/audio/piper.onnx`,
        filename: 'piper.onnx',
        sizeBytes: 11,
        sha256: sha256Hex(Buffer.from('piper-onnx')),
        license: 'MIT',
        notice_url: `${PUBLIC_BASE}/legal/THIRD_PARTY_NOTICES.md`,
      },
      moonshine: null,
    };
    const oldBytes = priorManifestBytes({ audio: carried });
    const plan = planPublish({ rootStatus: 200, rootBody: oldBytes, rootEtag: '"e2"', carriedAudio: carried });
    const options = runOptions(SHARED_FX, { rootStatus: 200, env: { VITE_ENABLE_WASM_AUDIO: 'true' } });
    const { result, calls } = await publish(options, plan);
    expect(result.manifest.audio.piper.sha256).toBe(carried.piper.sha256);
    expect(putKeys(calls).some((k) => k.startsWith('audio/'))).toBe(false);
    expect(calls.map((c) => c.name)).toContain('head-carry-piper');
  });
});

// ---------------------------------------------------------------------------
// Provenance gate: report git_sha may be an ancestor of HEAD; training needs a waiver
// ---------------------------------------------------------------------------
describe('publish — provenance gate', () => {
  const OLD_SHA = 'c'.repeat(40);

  function withStaleReport(fx, which) {
    const path = which === 'training' ? fx.trainingReportPath : fx.evalReportPath;
    const doc = readJson(path);
    doc.git_sha = OLD_SHA;
    writeJson(path, doc);
  }

  async function expectStaleRejection(which, options) {
    const fx = makeFixtures();
    try {
      withStaleReport(fx, which);
      return await expectPublishRejection(runOptions(fx, options), planPublish({ fx, rootStatus: 404 }));
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  }

  it('P1: stale training report that is an ancestor of HEAD publishes with --provenance-waiver', async () => {
    const fx = makeFixtures();
    try {
      withStaleReport(fx, 'training');
      const options = runOptions(fx, {
        argv: ['--provenance-waiver', 'ml/ changed after training run'],
        overrides: { isAncestor: (sha) => sha === OLD_SHA },
      });
      const { result } = await publish(options, planPublish({ fx, rootStatus: 404 }));
      expect(result.manifest.git_sha).toBe(GIT_SHA);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('P2: stale training report without --provenance-waiver is refused (zero PUTs)', async () => {
    const { err } = await expectStaleRejection('training', {
      overrides: { isAncestor: () => true },
    });
    expect(err.message).toContain('--provenance-waiver');
  });

  it('P3: stale training report that is NOT an ancestor of HEAD is refused even with a waiver', async () => {
    const { err } = await expectStaleRejection('training', {
      argv: ['--provenance-waiver', 'reason'],
      overrides: { isAncestor: () => false },
    });
    expect(err.message).toContain('not an ancestor of HEAD');
  });

  it('P4: stale eval report that is an ancestor of HEAD publishes without a waiver', async () => {
    const fx = makeFixtures();
    try {
      withStaleReport(fx, 'eval');
      const options = runOptions(fx, { overrides: { isAncestor: () => true } });
      const { result } = await publish(options, planPublish({ fx, rootStatus: 404 }));
      expect(result.manifest.git_sha).toBe(GIT_SHA);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('P5: stale eval report that is NOT an ancestor of HEAD is refused (zero PUTs)', async () => {
    const { err } = await expectStaleRejection('eval', {
      overrides: { isAncestor: () => false },
    });
    expect(err.message).toContain('not an ancestor of HEAD');
  });
});

// ---------------------------------------------------------------------------
// Negative promotion gates (QG1 rejections; zero manifest writes on failure)
// ---------------------------------------------------------------------------
describe('publish — negative gates', () => {
  async function expectGateRejection(mutate) {
    const fx = makeFixtures();
    try {
      mutate(fx);
      const plan = planPublish({ fx, rootStatus: 404 });
      return await expectPublishRejection(runOptions(fx), plan);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  }

  it('N1: refuses promotable_to_r2=false (zero PUTs)', async () => {
    const { err } = await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision.promotable_to_r2 = false;
      writeJson(fx.evalReportPath, report);
    });
    expect(err.message).toContain('promotable_to_r2 is false');
  });

  it('N2: refuses status NO_GO even when promotable_to_r2=true (zero PUTs)', async () => {
    const { err } = await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision.status = 'NO_GO';
      writeJson(fx.evalReportPath, report);
    });
    expect(err.message).toContain('NO_GO');
  });

  it('N3: refuses eval-report contract_version mismatch (zero PUTs)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.contract_version = 'dsl-v1-deadbeefcafe';
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N4: refuses training-report dsl_gbnf_sha256 mismatch (zero PUTs)', async () => {
    await expectGateRejection((fx) => {
      const training = readJson(fx.trainingReportPath);
      training.dsl_gbnf_sha256 = 'f'.repeat(64);
      writeJson(fx.trainingReportPath, training);
    });
  });

  it('N5: refuses when recomputed sha256(dsl.gbnf) differs from the prompts.json pin (zero PUTs)', async () => {
    const fx = makeFixtures();
    try {
      const gbnfCopy = join(fx.dir, 'dsl.gbnf');
      writeFileSync(gbnfCopy, `${readFileSync(join(ROOT, 'contracts', 'dsl.gbnf'), 'utf8')}# tampered\n`);
      const promptsCopy = join(fx.dir, 'prompts.json');
      writeFileSync(promptsCopy, readFileSync(join(ROOT, 'contracts', 'prompts.json'), 'utf8'));
      const plan = planPublish({ fx, rootStatus: 404 });
      await expectPublishRejection(
        runOptions(fx, { overrides: { promptsPath: promptsCopy, gbnfPath: gbnfCopy } }),
        plan,
      );
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('N6: refuses when license_url returns 404 (no manifest writes)', async () => {
    const plan = planPublish({ rootStatus: 404, legalGets: 404 });
    await expectPublishRejection(runOptions(SHARED_FX), plan, { manifestOnly: true });
  });

  it('N7: refuses when notice_url returns 500 (no manifest writes)', async () => {
    const fx = makeFixtures();
    try {
      const plan = planPublish({ fx, rootStatus: 404, legalGets: 500 });
      await expectPublishRejection(runOptions(fx), plan, { manifestOnly: true });
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('N8: WAIVED_GO without human_waiver is rejected (schema allOf)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision.status = 'WAIVED_GO';
      report.evaluations[1].gate_decision.human_waiver = false;
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N9: WAIVED_GO with empty waiver_reason is rejected (schema allOf)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision.status = 'WAIVED_GO';
      report.evaluations[1].gate_decision.human_waiver = true;
      report.evaluations[1].gate_decision.waiver_reason = '';
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N10: WAIVED_GO with gbnf_format_pass_rate 0.98 is rejected (hard safety allOf)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision.status = 'WAIVED_GO';
      report.evaluations[1].gate_decision.human_waiver = true;
      report.evaluations[1].gate_decision.waiver_reason = 'documented human waiver reason';
      report.evaluations[1].metrics.gbnf_format_pass_rate = 0.98;
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N11: WAIVED_GO with prose_entity_hallucination_rate 0.03 is rejected (hard safety allOf)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision.status = 'WAIVED_GO';
      report.evaluations[1].gate_decision.human_waiver = true;
      report.evaluations[1].gate_decision.waiver_reason = 'documented human waiver reason';
      report.evaluations[1].metrics.prose_entity_hallucination_rate = 0.03;
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N12: WAIVED_GO with browser_wllama_parity.hangs=1 is rejected (hard safety allOf)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision.status = 'WAIVED_GO';
      report.evaluations[1].gate_decision.human_waiver = true;
      report.evaluations[1].gate_decision.waiver_reason = 'documented human waiver reason';
      report.evaluations[1].metrics.browser_wllama_parity = {
        ...report.evaluations[1].metrics.browser_wllama_parity,
        hangs: 1,
      };
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N13: publisher re-asserts browser parity executed/passed/hangs=0 for GO too (defense in depth)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].metrics.browser_wllama_parity = {
        ...report.evaluations[1].metrics.browser_wllama_parity,
        executed: false,
      };
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N14: Q3_K_M promotable without ios_device_qa_verified=true is rejected (schema allOf)', async () => {
    const fx = makeFixtures({ withQ3: true });
    try {
      const report = readJson(fx.evalReportPath);
      const q3 = report.evaluations.find((e) => e.quant === 'Q3_K_M');
      q3.gate_decision.ios_device_qa_verified = false;
      writeJson(fx.evalReportPath, report);
      const plan = planPublish({ fx, rootStatus: 404 });
      await expectPublishRejection(runOptions(fx), plan);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('N31: HACKATHON_GO without human_waiver is rejected (schema allOf)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision = greenGate({
        status: 'HACKATHON_GO',
        human_waiver: false,
        waiver_reason: null,
        failed_thresholds: ['gbnf_format_pass_rate 0.97 < min 0.99'],
        notes: 'Hackathon release with accepted deficits; UI and README disclaimers mandatory per amended §3.3.',
      });
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N32: HACKATHON_GO with empty failed_thresholds is rejected (deficits must be recorded)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].gate_decision = greenGate({
        status: 'HACKATHON_GO',
        human_waiver: true,
        waiver_reason: 'Human lead accepts the hackathon release with recorded deficits.',
        failed_thresholds: [],
        notes: 'Hackathon release with accepted deficits; UI and README disclaimers mandatory per amended §3.3.',
      });
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N15: q4_k_s entry not promotable -> variants.q4_k_s null, no Q4_K_S upload, publish still succeeds', async () => {
    const fx = makeFixtures({ withQ3: false });
    // makeFixtures always writes q4_k_s; remove it from files + reports.
    const q4ksName = 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_s.gguf';
    delete fx.files[q4ksName];
    const report = readJson(fx.evalReportPath);
    report.evaluations = report.evaluations.filter((e) => e.quant !== 'Q4_K_S');
    writeJson(fx.evalReportPath, report);
    const training = readJson(fx.trainingReportPath);
    training.artifacts = training.artifacts.filter((a) => a.quant !== 'Q4_K_S');
    writeJson(fx.trainingReportPath, training);
    try {
      const plan = planPublish({ fx, rootStatus: 404, promotedVariants: ['q4_k_m'] });
      const { result, calls } = await publish(runOptions(fx), plan);
      expect(result.manifest.models.brain_plus.variants.q4_k_s).toBeNull();
      expect(putKeys(calls).some((k) => k.endsWith('.q4_k_s.gguf'))).toBe(false);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('N16: refuses local GGUF sha mismatch vs eval-report artifact_sha256 (zero PUTs)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].artifact_sha256 = 'f'.repeat(64);
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N17: refuses local GGUF size mismatch vs training-report size_bytes (zero PUTs)', async () => {
    await expectGateRejection((fx) => {
      const training = readJson(fx.trainingReportPath);
      training.artifacts[0].size_bytes = 100_000_001;
      writeJson(fx.trainingReportPath, training);
    });
  });

  it('N18: refuses eval entry training_run_id != training-report run_id (zero PUTs)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].training_run_id = 'train-20260101T000000Z-other';
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N19: missing eval-report file is rejected naming the report (zero fetches)', async () => {
    const plan = [];
    const { calls } = await expectPublishRejection(
      runOptions(SHARED_FX, {
        overrides: { evalReportPath: join(SHARED_FX.dir, 'missing.json') },
      }),
      plan,
    );
    expect(calls).toHaveLength(0);
  });

  it('N20: refuses golden_set.sha256 mismatch vs contracts/golden-eval.jsonl (zero PUTs)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.golden_set.sha256 = 'e'.repeat(64);
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N21: refuses pokedex_rl_sha256 mismatch vs data/pokedex.rl (zero PUTs)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.pokedex_rl_sha256 = 'd'.repeat(64);
      writeJson(fx.evalReportPath, report);
    });
  });

  it('N22: missing R2 env fails closed with ENV code before any fetch', async () => {
    const plan = [];
    const { calls, impl } = fakeFetch(plan);
    let err;
    try {
      await runPublish({
        ...runOptions(SHARED_FX, { env: { R2_SECRET_ACCESS_KEY: '' } }),
        fetchImpl: impl,
      });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(CliError);
    expect(err.code).toBe('ENV');
    expect(err.exitCode).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it('N23: refuses non-monotonic manifest_version (same as the live root)', async () => {
    const prior = JSON.parse(priorManifestBytes().toString('utf8'));
    prior.manifest_version = NEW_VERSION; // equals the version this run would mint
    const oldBytes = Buffer.from(`${JSON.stringify(prior, null, 2)}\n`, 'utf8');
    const plan = planPublish({ rootStatus: 200, rootBody: oldBytes, rootEtag: '"etag-n23"' });
    const { err } = await expectPublishRejection(runOptions(SHARED_FX, { rootStatus: 200 }), plan);
    expect(err.message).toContain('DIFFERENT bytes');
  });

  it('N24: refuses overwriting an existing archive of the old root with different bytes', async () => {
    const oldBytes = priorManifestBytes();
    const plan = planPublish({
      rootStatus: 200,
      rootBody: oldBytes,
      rootEtag: '"e3"',
      oldArchiveHead: { size: 7, sha256: 'c'.repeat(64) }, // existing archive, different content
    });
    // SHA metadata mismatch -> publisher falls back to a GET byte-comparison.
    const headIdx = plan.findIndex((p) => p.name === 'head-archive-old');
    plan.splice(headIdx + 1, 0, {
      name: 'get-archive-old',
      method: 'GET',
      key: `manifests/${OLD_VERSION}.json`,
      respond: () => withBody(Buffer.from('different-archive-bytes')),
    });
    await expectPublishRejection(runOptions(SHARED_FX, { rootStatus: 200 }), plan, { manifestOnly: true });
  });

  it('O-003: root PUT exhausting its retry budget never emits the new-version archive PUT', async () => {
    const plan = planPublish({ rootStatus: 404, rootPutRespond: () => withStatus(429) });
    // retries: 4 -> 5 attempts total, all served 429.
    const rootIdx = plan.findIndex((p) => p.name === 'put-root');
    const fourRetryEntries = [0, 1, 2, 3].map(() => ({ name: 'put-root', method: 'PUT', key: 'manifest.json', respond: () => withStatus(429) }));
    plan.splice(rootIdx, 0, ...fourRetryEntries);
    const { calls, impl } = fakeFetch(plan);
    let err;
    try {
      await runPublish({ ...runOptions(SHARED_FX), fetchImpl: impl });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeDefined();
    const rootPuts = putCalls(calls).filter((c) => keyFromUrl(c.url) === 'manifest.json');
    expect(rootPuts).toHaveLength(5); // exact retry budget: initial + 4 retries
    expect(calls[calls.length - 1].name).toBe('put-root');
    expect(putCalls(calls).some((c) => keyFromUrl(c.url).startsWith('manifests/'))).toBe(false);
  });

  it('N26: root PUT 412 (concurrent modification) surfaces a typed gate error', async () => {
    const plan = planPublish({ rootStatus: 404, rootPutRespond: () => withStatus(412) });
    await expectPublishRejection(runOptions(SHARED_FX), plan, { manifestOnly: true });
  });

  it('N27: missing seed file is rejected before any fetch (zero PUTs)', async () => {
    const plan = [];
    const { calls } = await expectPublishRejection(
      runOptions(SHARED_FX, { overrides: { seedPath: join(SHARED_FX.dir, 'absent.json.gz') } }),
      plan,
    );
    expect(calls).toHaveLength(0);
  });

  it('N29: live root without an ETag refuses the unconditional overwrite (concurrency guard)', async () => {
    const oldBytes = priorManifestBytes();
    const plan = planPublish({ rootStatus: 200, rootBody: oldBytes, rootEtag: null });
    const { err, calls } = await expectPublishRejection(runOptions(SHARED_FX, { rootStatus: 200 }), plan);
    expect(err.message).toContain('ETag');
    expect(putCalls(calls)).toHaveLength(0);
  });

  it('N30: hard safety gates are re-asserted for GO too (gbnf_format_pass_rate 0.98)', async () => {
    await expectGateRejection((fx) => {
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].metrics.gbnf_format_pass_rate = 0.98;
      writeJson(fx.evalReportPath, report);
    });
  });

  it('H9: an identical metadata-less archive is accepted via GET byte-comparison (legacy archives)', async () => {
    const oldBytes = priorManifestBytes();
    const plan = planPublish({
      rootStatus: 200,
      rootBody: oldBytes,
      rootEtag: '"e4"',
      oldArchiveHead: { size: oldBytes.length, sha256: null, meta: false },
    });
    const headIdx = plan.findIndex((p) => p.name === 'head-archive-old');
    plan.splice(headIdx + 1, 0, {
      name: 'get-archive-old',
      method: 'GET',
      key: `manifests/${OLD_VERSION}.json`,
      respond: () => withBody(oldBytes),
    });
    const { calls } = await publish(runOptions(SHARED_FX, { rootStatus: 200 }), plan);
    expect(putCalls(calls).some((c) => keyFromUrl(c.url) === `manifests/${OLD_VERSION}.json`)).toBe(false);
    expect(putCalls(calls).some((c) => keyFromUrl(c.url) === 'manifest.json')).toBe(true);
  });

  it('N28: built manifest failing manifest.schema.json (variant < 100MB) aborts before the first fetch', async () => {
    const fx = makeFixtures();
    try {
      const small = Buffer.from('GGUF-small-fixture');
      const name = 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf';
      writeFileSync(join(fx.modelsDir, name), small);
      fx.files[name] = { path: join(fx.modelsDir, name), buf: small, sha256: sha256Hex(small), size: small.length };
      const report = readJson(fx.evalReportPath);
      report.evaluations[1].artifact_sha256 = sha256Hex(small);
      writeJson(fx.evalReportPath, report);
      const training = readJson(fx.trainingReportPath);
      training.artifacts[0].size_bytes = small.length;
      training.artifacts[0].sha256 = sha256Hex(small);
      writeJson(fx.trainingReportPath, training);
      const plan = [];
      const { calls } = await expectPublishRejection(runOptions(fx), plan);
      expect(calls).toHaveLength(0);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('DR-001: --dry-run performs the read-only gates with ZERO mutating calls', async () => {
    const plan = [
      { name: 'get-root', method: 'GET', key: 'manifest.json', respond: () => withStatus(404) },
      { name: 'get-legal-license', method: 'GET', pathSuffix: `/${LEGAL_FILES.license.key}`, respond: () => withBody(LEGAL_FILES.license.bytes) },
      { name: 'get-legal-notice', method: 'GET', pathSuffix: `/${LEGAL_FILES.notice.key}`, respond: () => withBody(LEGAL_FILES.notice.bytes) },
      { name: 'get-legal-mods', method: 'GET', pathSuffix: `/${LEGAL_FILES.mods.key}`, respond: () => withBody(LEGAL_FILES.mods.bytes) },
    ];
    const { result, calls } = await publish(runOptions(SHARED_FX, { argv: ['--dry-run'] }), plan);
    expect(result.manifest.manifest_version).toBe(NEW_VERSION);
    expect(putCalls(calls)).toHaveLength(0);
    expect(calls.filter((c) => c.init.method === 'HEAD')).toHaveLength(0);
    expect(calls.filter((c) => c.init.method === 'GET')).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------
// Rollback
// ---------------------------------------------------------------------------
function archiveBytes() {
  const manifest = JSON.parse(priorManifestBytes().toString('utf8'));
  manifest.manifest_version = TARGET_VERSION;
  manifest.git_sha = 'c'.repeat(40);
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function planRollback({ archive = 'ok', currentRoot = 'ok', headSeed = 'ok' } = {}) {
  const plan = [
    {
      name: 'get-archive',
      method: 'GET',
      key: `manifests/${TARGET_VERSION}.json`,
      respond: () => {
        if (archive === 'ok') return withBody(archiveBytes());
        if (archive === '404') return withStatus(404);
        if (archive === 'garbage') return withBody(Buffer.from('not json at all'));
        return withBody(Buffer.from(JSON.stringify(archive, null, 2), 'utf8'));
      },
    },
    {
      name: 'head-seed',
      method: 'HEAD',
      key: `db/${SEED_NAME}`,
      respond: () =>
        headSeed === 'ok' ? R200({ 'content-length': String(SEED_BYTES.length), 'x-amz-meta-sha256': SEED_SHA }) : withStatus(404),
    },
    {
      name: 'head-silly',
      method: 'HEAD',
      key: 'models/qwen3.5-0.8b-base.q4_k_m.gguf',
      respond: () => {
        const f = SHARED_FX.files['qwen3.5-0.8b-base.q4_k_m.gguf'];
        return R200({ 'content-length': String(f.size), 'x-amz-meta-sha256': f.sha256 });
      },
    },
    {
      name: 'head-q4_k_m',
      method: 'HEAD',
      key: 'models/pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf',
      respond: () => {
        const f = SHARED_FX.files['pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf'];
        return R200({ 'content-length': String(f.size), 'x-amz-meta-sha256': f.sha256 });
      },
    },
    // q4_k_s / q3_k_m are null in the archived manifest -> no HEAD for them.
    {
      name: 'get-legal-license',
      method: 'GET',
      pathSuffix: `/${LEGAL_FILES.license.key}`,
      respond: () => withBody(LEGAL_FILES.license.bytes),
    },
    {
      name: 'get-legal-notice',
      method: 'GET',
      pathSuffix: `/${LEGAL_FILES.notice.key}`,
      respond: () => withBody(LEGAL_FILES.notice.bytes),
    },
    {
      name: 'get-legal-mods',
      method: 'GET',
      pathSuffix: `/${LEGAL_FILES.mods.key}`,
      respond: () => withBody(LEGAL_FILES.mods.bytes),
    },
  ];
  if (currentRoot === 'ok') {
    const priorBytes = priorManifestBytes();
    plan.push({ name: 'get-root', method: 'GET', key: 'manifest.json', respond: () => withBody(priorBytes, { etag: '"root-etag"' }) });
    plan.push({ name: 'head-archive-current', method: 'HEAD', key: `manifests/${OLD_VERSION}.json`, respond: () => withStatus(404) });
    plan.push({ name: 'put-archive-current', method: 'PUT', key: `manifests/${OLD_VERSION}.json`, respond: () => R200() });
  } else {
    plan.push({ name: 'get-root', method: 'GET', key: 'manifest.json', respond: () => withStatus(404) });
  }
  plan.push({ name: 'put-root', method: 'PUT', key: 'manifest.json', respond: () => R200({ etag: '"new-etag"' }) });
  return plan;
}

describe('rollback', () => {
  async function rollback(argv, plan, overrides = {}) {
    const { calls, impl } = fakeFetch(plan);
    let err;
    let result;
    try {
      result = await runPublish({ ...runOptions(SHARED_FX), fetchImpl: impl, argv, overrides });
    } catch (caught) {
      err = caught;
    }
    return { err, result, calls };
  }

  it('RB-001: validates the archive, verifies its objects, then atomically restores it to root', async () => {
    const { err, result, calls } = await rollback(['--rollback', TARGET_VERSION], planRollback({}));
    expect(err).toBeUndefined();
    expect(result.manifest.manifest_version).toBe(TARGET_VERSION);
    const rootPut = calls.find((c) => c.name === 'put-root');
    expect(keyFromUrl(rootPut.url)).toBe('manifest.json');
    expect(rootPut.init.headers['cache-control']).toBe('public, max-age=60');
    expect(rootPut.init.headers['if-match']).toBe('"root-etag"');
    expect(Buffer.from(rootPut.init.body).equals(archiveBytes())).toBe(true);
    const names = calls.map((c) => c.name);
    expect(names.indexOf('put-archive-current')).toBeLessThan(names.indexOf('put-root'));
  });

  it('RB-002: rollback never reads the eval/training reports', async () => {
    const { err } = await rollback(['--rollback', TARGET_VERSION], planRollback({}), {
      trainingReportPath: join(SHARED_FX.dir, 'must-not-be-read.json'),
      evalReportPath: join(SHARED_FX.dir, 'must-not-be-read.json'),
    });
    expect(err).toBeUndefined();
  });

  it('RB-003: schema-invalid archive is rejected without touching root', async () => {
    const bad = JSON.parse(archiveBytes().toString('utf8'));
    bad.database.seed.sizeBytes = 42;
    const { err, calls } = await rollback(['--rollback', TARGET_VERSION], planRollback({ archive: bad }));
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(1);
    expect(manifestPutCalls(calls)).toHaveLength(0);
  });

  it('RB-004: archive with mismatched contract pin is rejected without touching root', async () => {
    const bad = JSON.parse(archiveBytes().toString('utf8'));
    bad.contract_version = 'dsl-v1-000000000000';
    const { err, calls } = await rollback(['--rollback', TARGET_VERSION], planRollback({ archive: bad }));
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(1);
    expect(manifestPutCalls(calls)).toHaveLength(0);
  });

  it('RB-005: malformed archive JSON is rejected without touching root', async () => {
    const { err, calls } = await rollback(['--rollback', TARGET_VERSION], planRollback({ archive: 'garbage' }));
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(1);
    expect(manifestPutCalls(calls)).toHaveLength(0);
  });

  it('RB-006: archive GET 404 is rejected without touching root', async () => {
    const { err, calls } = await rollback(['--rollback', TARGET_VERSION], planRollback({ archive: '404' }));
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(1);
    expect(putCalls(calls)).toHaveLength(0);
  });

  it('RB-007: malformed --rollback version argument fails before any fetch', async () => {
    const { err, calls } = await rollback(['--rollback', 'not-a-version'], []);
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it('RB-008: archive referencing a missing object (HEAD 404) is rejected without touching root', async () => {
    const { err, calls } = await rollback(['--rollback', TARGET_VERSION], planRollback({ headSeed: 'missing' }));
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(1);
    expect(manifestPutCalls(calls)).toHaveLength(0);
  });

  it('RB-009: archive whose manifest_version does not match the requested key is rejected', async () => {
    const bad = JSON.parse(archiveBytes().toString('utf8'));
    bad.manifest_version = 'rel-20261210T000000Z-ddddddd'; // != TARGET_VERSION
    const { err, calls } = await rollback(['--rollback', TARGET_VERSION], planRollback({ archive: bad }));
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(1);
    expect(manifestPutCalls(calls)).toHaveLength(0);
  });

  it('DR-002: rollback --dry-run validates and reads only; zero PUTs', async () => {
    const plan = planRollback({}).filter((p) => p.name !== 'put-archive-current' && p.name !== 'put-root');
    const { err, calls } = await rollback(['--rollback', TARGET_VERSION, '--dry-run'], plan);
    expect(err).toBeUndefined();
    expect(putCalls(calls)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Secrets hygiene
// ---------------------------------------------------------------------------
describe('secrets hygiene', () => {
  it('SEC-1: no error message or recorded call ever carries the secret or an Authorization header value', async () => {
    const secret = 'TESTFAKESECRETKEY-not-a-real-credential';
    const plan = planPublish({ rootStatus: 404, rootPutRespond: () => withStatus(403) });
    const { calls, impl } = fakeFetch(plan);
    let err;
    try {
      await runPublish({ ...runOptions(SHARED_FX), fetchImpl: impl });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(CliError);
    // Record FULL header values (including Authorization signatures) so the
    // assertion is meaningful: the secret must appear in none of them.
    const recorded = calls.map((c) => JSON.stringify({ name: c.name, headers: c.init.headers ?? {}, url: c.url.href })).join('\n');
    const logs = [err.message, err.stack ?? '', recorded];
    for (const surface of logs) {
      expect(surface).not.toContain(secret);
    }
    // Sanity: the recording actually captured values (Authorization signatures
    // are safe to carry, the shared secret never is).
    expect(recorded).toContain('AWS4-HMAC-SHA256');
  });
});
