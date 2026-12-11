#!/usr/bin/env node
/**
 * B07b D1 — atomic, gated Cloudflare R2 promotion (docs/steps/step-b07b-r2-publish.md).
 *
 * Hard invariants (domain-infra-wasm-r2 §1 inv 3, §2.2):
 *   - Zero unverified promotion: upload immutable content-addressed binaries and
 *     legal notices first; update root manifest.json atomically LAST, only after
 *     schema validation, contract_version / dsl_gbnf_sha256 parity, live legal
 *     URL checks, remote HEAD verification, and a promotable eval report.
 *   - Immutable archive & rollback: before overwriting root manifest.json, the
 *     previous root bytes are archived verbatim at manifests/<old_version>.json;
 *     after the root PUT succeeds, the new version is archived at
 *     manifests/<new_version>.json so every live version has a rollback target.
 *   - --rollback <manifest_version> re-validates the archive (schema + contract
 *     pins + referenced object HEAD verification) and atomically re-copies it to
 *     root manifest.json. Rollback never reads the eval/training reports.
 *
 * Reuses the zero-dependency SigV4 client in scripts/finetune/r2.mjs
 * (injectable fetchImpl for tests). Credentials stay in gitignored .env.local
 * and are never logged. Audio is optional (--with-audio); the audio block is
 * carried forward from the previous manifest unless
 * VITE_ENABLE_WASM_AUDIO=false, which forces audio:null.
 *
 * Exit codes (scripts/finetune/errors.mjs): 0 ok · 1 gate/validation · 2 env ·
 * 3 external/network · 4 internal.
 *
 * Usage:
 *   npm run r2:publish [-- --with-audio] [-- --dry-run]
 *   npm run r2:publish -- --provenance-waiver "<reason>"   (training-report git_sha != HEAD, ancestor only)
 *   npm run r2:publish -- --rollback rel-20261210T180000Z-abc1234 [-- --dry-run]
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { amzDate, headObject, putFile, signS3Request, s3Request } from './finetune/r2.mjs';
import { CliError } from './finetune/errors.mjs';
import { createContractsAjv } from './check-contracts.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const REQUIRED_ENV = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'VITE_R2_PUBLIC_URL'];
const ALLOWED_STATUS = ['GO', 'CONDITIONAL_GO', 'WAIVED_GO', 'HACKATHON_GO'];
const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
const CACHE_MANIFEST = 'public, max-age=60';
const CACHE_LEGAL = 'public, max-age=3600';
const MANIFEST_VERSION_RE = /^rel-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{7}$/;
const SEED_FILE_RE = /^pokedex-seed-([a-f0-9]{12})\.json\.gz$/;
const VARIANT_TIERS = {
  Q4_K_M: { targetTier: 'desktop_default', recommendedMinRamMb: 4096 },
  Q4_K_S: { targetTier: 'desktop_compact', recommendedMinRamMb: 4096 },
  Q3_K_M: { targetTier: 'ios_experimental', recommendedMinRamMb: 2048 },
};
const LEGAL_UPLOADS = [
  { rel: 'legal/LICENSE-APACHE-2.0.txt', key: 'legal/LICENSE-APACHE-2.0.txt', id: 'license' },
  { rel: 'THIRD_PARTY_NOTICES.md', key: 'legal/THIRD_PARTY_NOTICES.md', id: 'notice' },
  { rel: 'legal/MODIFICATIONS.md', key: 'legal/MODIFICATIONS.md', id: 'mods' },
];
const DATA_ATTRIBUTION =
  'Structured Pokémon data compiled from PokeAPI/api-data (BSD-3-Clause); unofficial fan project not affiliated with Nintendo, Creatures Inc., GAME FREAK inc., or The Pokémon Company.';
const EMPTY_SHA = sha256Hex(Buffer.alloc(0));

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Hex(readFileSync(filePath));
}

/** Streamed SHA-256 + stat size: avoids buffering 500 MB+ GGUFs just to hash them. */
function statAndHashFile(filePath) {
  return new Promise((resolve, reject) => {
    const stat = statSync(filePath);
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve({ size: stat.size, sha256: hash.digest('hex') }));
  });
}

function gateError(message) {
  return new CliError('USER', message, { step: 'publish' });
}

function log(message) {
  console.log(`[r2-publish] ${message}`);
}

function objectUrl(env, keyPath) {
  const endpoint = String(env.R2_ENDPOINT).replace(/\/+$/, '');
  const bucket = String(env.R2_BUCKET).trim();
  return new URL(`${endpoint}/${bucket}/${keyPath.replace(/^\/+/, '')}`);
}

function publicBase(env) {
  return String(env.VITE_R2_PUBLIC_URL).replace(/\/+$/, '');
}

function publicUrl(env, keyPath) {
  return `${publicBase(env)}/${keyPath}`;
}

/** Unsigned public GET used for legal URLs (and dry-run verification). */
async function publicGet(url, { fetchImpl } = {}) {
  const res = await (fetchImpl ?? fetch)(url, { method: 'GET' });
  const bytes = res.status === 200 ? Buffer.from(await res.arrayBuffer()) : null;
  return { status: res.status, bytes };
}

/**
 * Immutable archive write (write-once, sha-metadata, 412-tolerant).
 * A conditional PUT that already committed on an earlier retry attempt returns
 * 412 on the retry; in that case HEAD-verify and treat a matching object as
 * success instead of failing a promotion that actually succeeded.
 */
async function putArchive(env, key, bytes, ctx) {
  const sha = sha256Hex(bytes);
  try {
    await s3Request(env, 'PUT', key, {
      body: bytes,
      payloadHash: sha,
      contentType: 'application/json',
      cacheControl: CACHE_IMMUTABLE,
      meta: { sha256: sha },
      extraHeaders: { 'if-none-match': '*' },
      ...s3Opts(ctx),
    });
    return 'created';
  } catch (err) {
    if (err?.status !== 412) throw err;
    const head = await headObject(env, key, { fetchImpl: ctx.fetchImpl, now: ctx.now });
    if (head.ok && head.sha256 === sha) return 'exists';
    throw err;
  }
}

/**
 * Ensure manifests/<version>.json holds exactly `bytes`. Existence is verified
 * by sha metadata when present, otherwise by a full GET byte-compare (archives
 * written before the metadata convention must not trip a false collision).
 */
async function ensureArchive(env, key, bytes, ctx) {
  const sha = sha256Hex(bytes);
  const head = await headObject(env, key, { fetchImpl: ctx.fetchImpl, now: ctx.now });
  if (head.ok) {
    if (head.sha256 === sha) {
      log(`archive ${key} already up to date`);
      return 'exists';
    }
    const obj = await getObject(env, key, { fetchImpl: ctx.fetchImpl, now: ctx.now });
    if (obj.status === 200 && obj.bytes.equals(bytes)) {
      log(`archive ${key} already up to date (verified by byte comparison)`);
      return 'exists';
    }
    throw gateError(`Archive collision: ${key} already exists with different content`);
  }
  const outcome = await putArchive(env, key, bytes, ctx);
  return outcome;
}

/** Signed, 404-tolerant GET used for root manifest.json and archived manifests. */
async function getObject(env, key, { fetchImpl, now } = {}) {
  const url = objectUrl(env, key);
  const date = amzDate(now ?? new Date());
  const signed = signS3Request({
    method: 'GET',
    url,
    payloadHash: EMPTY_SHA,
    accessKey: String(env.R2_ACCESS_KEY_ID).trim(),
    secretKey: String(env.R2_SECRET_ACCESS_KEY).trim(),
    amzDate: date,
  });
  const res = await (fetchImpl ?? fetch)(url, {
    method: 'GET',
    headers: { ...signed.headers, authorization: signed.authorization },
  });
  const bytes = res.status === 200 ? Buffer.from(await res.arrayBuffer()) : null;
  return { status: res.status, etag: res.headers.get('etag'), bytes };
}

function s3Opts(options) {
  return {
    fetchImpl: options.fetchImpl,
    now: options.now,
    retries: options.retry?.retries ?? 4,
    sleep: options.retry?.sleep,
    jitter: options.retry?.jitter,
  };
}

function requireEnv(env) {
  const missing = REQUIRED_ENV.filter((key) => !env?.[key] || !String(env[key]).trim());
  if (missing.length > 0) {
    throw new CliError('ENV', `Missing R2 env: ${missing.join(', ')}. Fill .env.local before publish.`, { step: 'publish' });
  }
}

function parsePublishArgv(argv) {
  const parsed = { mode: 'publish', withAudio: false, dryRun: false, rollbackVersion: null, provenanceWaiver: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--with-audio') parsed.withAudio = true;
    else if (arg === '--provenance-waiver') {
      i += 1;
      parsed.provenanceWaiver = argv[i]?.trim() || null;
    }
    else if (arg === '--rollback') {
      parsed.mode = 'rollback';
      i += 1;
      parsed.rollbackVersion = argv[i] ?? null;
    } else {
      throw gateError(`Unknown argument: ${arg}`);
    }
  }
  if (parsed.mode === 'rollback') {
    if (!parsed.rollbackVersion || !MANIFEST_VERSION_RE.test(parsed.rollbackVersion)) {
      throw gateError(
        `--rollback requires a manifest_version matching ${MANIFEST_VERSION_RE.source} (got ${parsed.rollbackVersion ?? '<missing>'})`,
      );
    }
  }
  return parsed;
}

function loadJsonFile(filePath, label) {
  if (!existsSync(filePath)) {
    throw gateError(`Missing ${label} at ${filePath}`);
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw gateError(`${label} is not valid JSON: ${filePath}`);
  }
}

const ajv = createContractsAjv();
const schemaCache = new Map();

function validateAgainstSchema(schemaPath, data, label) {
  let validate = schemaCache.get(schemaPath);
  if (!validate) {
    validate = ajv.compile(JSON.parse(readFileSync(schemaPath, 'utf8')));
    schemaCache.set(schemaPath, validate);
  }
  if (!validate(data)) {
    const first = validate.errors.slice(0, 3).map((e) => `${e.instancePath} ${e.message}`).join('; ');
    throw gateError(`${label} failed schema validation (${schemaPath.split('/').pop()}): ${first}`);
  }
}

function manifestVersionStamp(manifestVersion) {
  return manifestVersion.slice(4, 20); // 'YYYYMMDDTHHMMSSZ' within rel-<stamp>-<sha7>
}

function readPins(repoRoot, overrides) {
  const promptsPath = overrides.promptsPath ?? join(repoRoot, 'contracts', 'prompts.json');
  const gbnfPath = overrides.gbnfPath ?? join(repoRoot, 'contracts', 'dsl.gbnf');
  const gbnfSha = sha256Hex(readFileSync(gbnfPath));
  const prompts = loadJsonFile(promptsPath, 'contracts/prompts.json');
  if (prompts.contract_version !== `dsl-v1-${gbnfSha.slice(0, 12)}` || prompts.dsl_gbnf_sha256 !== gbnfSha) {
    throw gateError(
      'Contract pin mismatch: contracts/prompts.json does not match recomputed sha256(contracts/dsl.gbnf). Run npm run contracts:check.',
    );
  }
  return { contractVersion: prompts.contract_version, gbnfSha };
}

function assertCrossPins(report, label, pins) {
  if (report.contract_version !== pins.contractVersion) {
    throw gateError(`${label} contract_version ${report.contract_version} != pinned ${pins.contractVersion}`);
  }
  if (report.dsl_gbnf_sha256 !== pins.gbnfSha) {
    throw gateError(`${label} dsl_gbnf_sha256 != recomputed sha256(contracts/dsl.gbnf)`);
  }
}

function assertParityAndWaiver(entry, label) {
  const parity = entry.metrics.browser_wllama_parity;
  if (parity.executed !== true || parity.passed !== true || parity.hangs !== 0) {
    throw gateError(`${label}: browser_wllama_parity must be executed=true, passed=true, hangs=0`);
  }
  // Hard safety gates are non-waivable for every promotable status except
  // HACKATHON_GO (eval-and-cli §3.3: CONDITIONAL_GO must pass every hard safety/runtime gate).
  const hackathonRelease = entry.gate_decision.status === 'HACKATHON_GO';
  if (!hackathonRelease && entry.metrics.gbnf_format_pass_rate < 0.99) {
    throw gateError(`${label}: hard safety gate gbnf_format_pass_rate >= 0.99 failed`);
  }
  if (entry.metrics.prose_entity_hallucination_rate > 0.02) {
    throw gateError(`${label}: hard safety gate prose_entity_hallucination_rate <= 0.02 failed`);
  }
  if (entry.gate_decision.status === 'WAIVED_GO') {
    if (entry.gate_decision.human_waiver !== true) {
      throw gateError(`${label}: WAIVED_GO requires human_waiver=true`);
    }
    if (!entry.gate_decision.waiver_reason || entry.gate_decision.waiver_reason.trim().length < 5) {
      throw gateError(`${label}: WAIVED_GO requires a non-empty waiver_reason`);
    }
  }
  // Amended hackathon release (domain-eval-and-cli §3.3 HACKATHON_GO, added
  // 2026-12-10): the only promotable status that may leave the GBNF format gate
  // unmet. Hallucination and parity stay hard. The publisher does not weaken the
  // thresholds — it just verifies the undercompliance is explicitly recorded.
  if (hackathonRelease) {
    if (entry.gate_decision.human_waiver !== true) {
      throw gateError(`${label}: HACKATHON_GO requires human_waiver=true`);
    }
    if (!entry.gate_decision.waiver_reason || entry.gate_decision.waiver_reason.trim().length < 5) {
      throw gateError(`${label}: HACKATHON_GO requires a non-empty waiver_reason`);
    }
    if (!Array.isArray(entry.gate_decision.failed_thresholds) || entry.gate_decision.failed_thresholds.length === 0) {
      throw gateError(`${label}: HACKATHON_GO requires non-empty failed_thresholds[] (deficits must be recorded, never hidden)`);
    }
    log(`HACKATHON_GO release: ${entry.gate_decision.failed_thresholds.length} recorded threshold deficit(s); UI/README disclaimers mandatory`);
  }
}

/** Gate one eval entry; returns the entry when promotable, null when absent/not promotable. */
function gateVariant(evalReport, quant, pins, { requireIos = false, required = false } = {}) {
  const entry = evalReport.evaluations.find((e) => e.model_role === 'brain_plus' && e.quant === quant);
  if (!entry) {
    if (required) {
      throw gateError(`eval-report-final.json has no brain_plus/${quant} evaluation (mandatory Go/No-Go gate)`);
    }
    return null;
  }
  const decision = entry.gate_decision;
  if (!decision.promotable_to_r2) {
    if (required) {
      throw gateError(`brain_plus/${quant}: gate_decision.promotable_to_r2 is false; R2 promotion is blocked`);
    }
    return null;
  }
  if (!ALLOWED_STATUS.includes(decision.status)) {
    throw gateError(`brain_plus/${quant}: status ${decision.status} is not promotable (allowed: ${ALLOWED_STATUS.join(', ')})`);
  }
  if (requireIos && decision.ios_device_qa_verified !== true) {
    throw gateError(`brain_plus/${quant}: promotable_to_r2 requires ios_device_qa_verified=true`);
  }
  assertParityAndWaiver(entry, `brain_plus/${quant}`);
  if (entry.training_run_id !== undefined && entry.training_run_id !== null) {
    // Checked later against the training report; recorded here for provenance.
  }
  return entry;
}

function findArtifactIntegrity(entry, trainingReport, files, quant, label, { requireTrainingArtifact = true } = {}) {
  const filename = entry.artifact_filename;
  const file = files[filename];
  if (!file) {
    throw gateError(`${label}: artifact file ${filename} not found in local models directory`);
  }
  if (file.sha256 !== entry.artifact_sha256) {
    throw gateError(`${label}: local sha256 of ${filename} != eval-report artifact_sha256`);
  }
  if (!requireTrainingArtifact) {
    // silly_brain baseline GGUF: proven via eval-report only (BASELINE_ONLY, no
    // training artifacts[] entry — that list covers fine-tuned quants).
    return file;
  }
  const trainingArtifact = trainingReport.artifacts.find((a) => a.quant === quant);
  if (!trainingArtifact) {
    throw gateError(`${label}: training-report has no artifacts[] entry for ${quant}`);
  }
  if (trainingArtifact.sha256 !== file.sha256) {
    throw gateError(`${label}: local sha256 of ${filename} != training-report artifacts[].sha256`);
  }
  if (trainingArtifact.size_bytes !== file.size) {
    throw gateError(`${label}: local byte size of ${filename} (${file.size}) != training-report size_bytes (${trainingArtifact.size_bytes})`);
  }
  return file;
}

async function scanModelsDir(modelsDir) {
  const files = {};
  for (const name of readdirSync(modelsDir)) {
    if (name.endsWith('.gguf')) {
      const path = join(modelsDir, name);
      files[name] = { path, ...(await statAndHashFile(path)) };
    }
  }
  return files;
}

function resolveSeed(overrides, repoRoot) {
  const seedPath = overrides.seedPath ?? join(repoRoot, 'artifacts', 'db');
  const finalPath = overrides.seedPath ?? null;
  let path = finalPath;
  if (!path) {
    const matches = readdirSync(seedPath).filter((f) => SEED_FILE_RE.test(f));
    if (matches.length === 0) {
      throw gateError(`No pokedex-seed-<12hex>.json.gz found in ${seedPath}. Run npm run etl:build.`);
    }
    if (matches.length > 1) {
      throw gateError(`Multiple seed candidates in ${seedPath}: ${matches.join(', ')}; exactly one is required`);
    }
    path = join(seedPath, matches[0]);
  }
  if (!existsSync(path)) {
    throw gateError(`Compressed RelateDB seed not found at ${path} (I4). Run npm run etl:build.`);
  }
  const bytes = readFileSync(path);
  const sha256 = sha256Hex(bytes);
  const filename = basename(path);
  const match = SEED_FILE_RE.exec(filename);
  if (!match) {
    throw gateError(`Seed filename ${filename} does not match pokedex-seed-<12hex>.json.gz`);
  }
  if (match[1] !== sha256.slice(0, 12)) {
    throw gateError(`Seed filename hash ${match[1]} != first 12 hex of sha256 ${sha256.slice(0, 12)}`);
  }
  if (!(bytes[0] === 0x1f && bytes[1] === 0x8b)) {
    throw gateError(`Seed ${filename} is not gzip (bad magic header)`);
  }
  if (bytes.length < 10240) {
    throw gateError(`Seed ${filename} is ${bytes.length} bytes; manifest.schema.json requires >= 10240`);
  }
  const uncompressedSizeBytes = gunzipSync(bytes).length;
  return { path, filename, bytes, sha256, size: bytes.length, uncompressedSizeBytes };
}

function resolveGitSha(repoRoot, overrides) {
  const sha = overrides.gitSha ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim();
  if (!/^[a-f0-9]{40}$/.test(sha)) {
    throw gateError(`git_sha ${sha} is not a 40-hex commit SHA`);
  }
  return sha;
}

function isAncestorOfHead(repoRoot, sha, overrides) {
  if (overrides.isAncestor) return overrides.isAncestor(sha);
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: repoRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function buildVariant(entry, file, quant, env) {
  const { targetTier, recommendedMinRamMb } = VARIANT_TIERS[quant];
  return {
    url: publicUrl(env, `models/${entry.artifact_filename}`),
    filename: entry.artifact_filename,
    quant,
    sizeBytes: file.size,
    sha256: file.sha256,
    recommendedMinRamMb,
    targetTier,
  };
}

function audioSpec(env, key, info) {
  return {
    url: publicUrl(env, key),
    filename: basename(key),
    sizeBytes: info.size,
    sha256: info.sha256,
    license: 'MIT',
    notice_url: publicUrl(env, 'legal/THIRD_PARTY_NOTICES.md'),
  };
}

// ---------------------------------------------------------------------------
// Publish mode
// ---------------------------------------------------------------------------
async function publishMode(ctx) {
  const { repoRoot, env, fetchImpl, now, args, retry, overrides } = ctx;

  const pins = readPins(repoRoot, overrides);
  log(`contract pin verified: ${pins.contractVersion}`);

  const gitSha = resolveGitSha(repoRoot, overrides);
  const statusOutput = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
  if (statusOutput.trim().length > 0) {
    console.warn('[r2-publish] warning: the git working tree is dirty; manifest git_sha stamps HEAD only');
  }

  const trainingReportPath = overrides.trainingReportPath ?? join(repoRoot, 'docs', 'reports', 'training-report-final.json');
  const evalReportPath = overrides.evalReportPath ?? join(repoRoot, 'docs', 'reports', 'eval-report-final.json');
  const trainingReport = loadJsonFile(trainingReportPath, 'training-report-final.json');
  validateAgainstSchema(join(repoRoot, 'contracts', 'schemas', 'training-report.schema.json'), trainingReport, 'training-report-final.json');
  const evalReport = loadJsonFile(evalReportPath, 'eval-report-final.json');
  validateAgainstSchema(join(repoRoot, 'contracts', 'schemas', 'eval-report.schema.json'), evalReport, 'eval-report-final.json');

  assertCrossPins(trainingReport, 'training-report-final.json', pins);
  assertCrossPins(evalReport, 'eval-report-final.json', pins);
  if (trainingReport.git_sha !== gitSha) {
    if (!isAncestorOfHead(repoRoot, trainingReport.git_sha, overrides)) {
      throw gateError(`training-report git_sha ${trainingReport.git_sha} is not an ancestor of HEAD ${gitSha} (unrelated provenance)`);
    }
    if (!args.provenanceWaiver) {
      throw gateError(
        `training-report git_sha ${trainingReport.git_sha} != HEAD ${gitSha} (stale provenance): re-run with --provenance-waiver "<reason>" to accept it`,
      );
    }
    log(`provenance waiver for training-report ${trainingReport.git_sha}: ${args.provenanceWaiver}`);
  }
  if (evalReport.git_sha !== gitSha && !isAncestorOfHead(repoRoot, evalReport.git_sha, overrides)) {
    throw gateError(`eval-report git_sha ${evalReport.git_sha} is not an ancestor of HEAD ${gitSha} (unrelated provenance)`);
  }

  const goldenPath = join(repoRoot, 'contracts', 'golden-eval.jsonl');
  if (evalReport.golden_set.sha256 !== sha256File(goldenPath)) {
    throw gateError('eval-report golden_set.sha256 != sha256(contracts/golden-eval.jsonl) (stale eval report)');
  }
  const rlPath = join(repoRoot, 'data', 'pokedex.rl');
  if (evalReport.pokedex_rl_sha256 !== sha256File(rlPath)) {
    throw gateError('eval-report pokedex_rl_sha256 != sha256(data/pokedex.rl) (stale eval report)');
  }

  // --- Go/No-Go gates (eval-and-cli §1 inv 4-5, §3.3) ---
  const sillyEntry = evalReport.evaluations.find((e) => e.model_role === 'silly_brain' && e.quant === 'Q4_K_M');
  if (!sillyEntry) {
    throw gateError('eval-report-final.json has no silly_brain/Q4_K_M (BASELINE_ONLY) evaluation');
  }
  const q4kmEntry = gateVariant(evalReport, 'Q4_K_M', pins, { required: true });
  const q4ksEntry = gateVariant(evalReport, 'Q4_K_S', pins);
  const q3kmEntry = gateVariant(evalReport, 'Q3_K_M', pins, { requireIos: true });

  const modelsDir = overrides.modelsDir ?? join(repoRoot, 'artifacts', 'models');
  const files = await scanModelsDir(modelsDir);

  const sillyFile = findArtifactIntegrity(sillyEntry, trainingReport, files, 'Q4_K_M', 'silly_brain/Q4_K_M', { requireTrainingArtifact: false });
  if (q4kmEntry.training_run_id !== trainingReport.run_id) {
    throw gateError(`brain_plus/Q4_K_M training_run_id ${q4kmEntry.training_run_id} != training-report run_id ${trainingReport.run_id}`);
  }
  const q4kmFile = findArtifactIntegrity(q4kmEntry, trainingReport, files, 'Q4_K_M', 'brain_plus/Q4_K_M');
  const promoted = [
    { quant: 'Q4_K_M', entry: q4kmEntry, file: q4kmFile },
  ];
  if (q4ksEntry) {
    if (q4ksEntry.training_run_id !== trainingReport.run_id) {
      throw gateError(`brain_plus/Q4_K_S training_run_id != training-report run_id`);
    }
    promoted.push({ quant: 'Q4_K_S', entry: q4ksEntry, file: findArtifactIntegrity(q4ksEntry, trainingReport, files, 'Q4_K_S', 'brain_plus/Q4_K_S') });
  }
  if (q3kmEntry) {
    if (q3kmEntry.training_run_id !== trainingReport.run_id) {
      throw gateError('brain_plus/Q3_K_M training_run_id != training-report run_id');
    }
    promoted.push({ quant: 'Q3_K_M', entry: q3kmEntry, file: findArtifactIntegrity(q3kmEntry, trainingReport, files, 'Q3_K_M', 'brain_plus/Q3_K_M') });
  }

  const seed = resolveSeed(overrides, repoRoot);
  const manifestVersion = `rel-${amzDate(now)}-${gitSha.slice(0, 7)}`;

  // --- Build the manifest (manifest.schema.json) ---
  const manifest = {
    schema_version: '1.0.0',
    manifest_version: manifestVersion,
    published_at: now.toISOString(),
    git_sha: gitSha,
    contract_version: pins.contractVersion,
    dsl_gbnf_sha256: pins.gbnfSha,
    attribution: {
      upstream_model: 'Qwen/Qwen3.5-0.8B',
      license: 'Apache-2.0',
      license_url: publicUrl(env, 'legal/LICENSE-APACHE-2.0.txt'),
      notice_url: publicUrl(env, 'legal/THIRD_PARTY_NOTICES.md'),
      modifications_url: publicUrl(env, 'legal/MODIFICATIONS.md'),
      data_attribution: DATA_ATTRIBUTION,
    },
    database: {
      seed: {
        url: publicUrl(env, `db/${seed.filename}`),
        filename: seed.filename,
        sizeBytes: seed.size,
        sha256: seed.sha256,
        compression: 'gzip',
        uncompressedSizeBytes: seed.uncompressedSizeBytes,
        domainPerimeter: 'strict-gen9-scarlet-violet',
      },
    },
    models: {
      silly_brain: {
        display_name: 'Silly Brain (Base)',
        base_model: 'Qwen/Qwen3.5-0.8B',
        variants: {
          q4_k_m: buildVariant(sillyEntry, sillyFile, 'Q4_K_M', env),
        },
      },
      brain_plus: {
        display_name: 'Brain Plus (Fine-Tuned)',
        base_model: 'Qwen/Qwen3.5-0.8B',
        training_run_id: trainingReport.run_id,
        eval_id: evalReport.eval_id,
        variants: {
          q4_k_m: buildVariant(q4kmEntry, q4kmFile, 'Q4_K_M', env),
          q4_k_s: null,
          q3_k_m: null,
        },
      },
    },
    audio: null,
  };
  for (const item of promoted.filter((p) => p.quant !== 'Q4_K_M')) {
    manifest.models.brain_plus.variants[item.quant === 'Q4_K_S' ? 'q4_k_s' : 'q3_k_m'] = buildVariant(item.entry, item.file, item.quant, env);
  }

  validateAgainstSchema(join(repoRoot, 'contracts', 'schemas', 'manifest.schema.json'), manifest, 'built manifest.json');

  // --- Read the live root BEFORE any write (archive-before-overwrite) ---
  const root = await getObject(env, 'manifest.json', { fetchImpl, now });
  let oldManifest = null;
  if (root.status === 200) {
    if (!root.etag) {
      throw gateError('Live root manifest.json returned no ETag; refusing an unconditional overwrite (concurrency guard)');
    }
    try {
      oldManifest = JSON.parse(root.bytes.toString('utf8'));
    } catch {
      throw gateError('Live root manifest.json is not valid JSON; refusing to overwrite an unparsable production manifest');
    }
    try {
      validateAgainstSchema(join(repoRoot, 'contracts', 'schemas', 'manifest.schema.json'), oldManifest, 'live root manifest.json');
    } catch (err) {
      console.warn(`[r2-publish] warning: live root manifest.json is schema-invalid (${err.message}); it will be archived verbatim`);
    }
    if (typeof oldManifest.manifest_version !== 'string' || !MANIFEST_VERSION_RE.test(oldManifest.manifest_version)) {
      throw gateError(`Live root manifest_version ${JSON.stringify(oldManifest.manifest_version)} is malformed; refusing to overwrite`);
    }
    if (oldManifest.manifest_version === manifestVersion) {
      // Idempotent resume: a previous run may have died between the root PUT and
      // the new-version archive. If the live bytes are identical, finish the
      // archive and exit successfully instead of deadlocking on monotonicity.
      const body = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      if (root.bytes.equals(body)) {
        log(`root manifest.json already ${manifestVersion} with identical bytes; resuming archive step`);
        await ensureArchive(env, `manifests/${manifestVersion}.json`, body, ctx);
        return { manifest, manifestVersion, resumed: true };
      }
      throw gateError(`manifest_version ${manifestVersion} equals the live root version with DIFFERENT bytes; refusing`);
    }
    if (manifestVersionStamp(manifestVersion) < manifestVersionStamp(oldManifest.manifest_version)) {
      throw gateError(`manifest_version ${manifestVersion} is older than the live root ${oldManifest.manifest_version}`);
    }
  }

  // --- Audio policy (domain-audio-voice-ears §3; carry-forward decision) ---
  const audioFlag = String(env.VITE_ENABLE_WASM_AUDIO ?? '').trim().toLowerCase();
  const audioDir = overrides.audioDir ?? join(repoRoot, 'artifacts', 'audio');
  let audioUploads = [];
  let carriedAudio = null;
  if (audioFlag === 'false') {
    manifest.audio = null;
    log('audio: null (VITE_ENABLE_WASM_AUDIO=false)');
    if (args.withAudio) {
      console.warn('[r2-publish] warning: --with-audio ignored because VITE_ENABLE_WASM_AUDIO=false');
    }
  } else if (args.withAudio) {
    for (const [variant, filename] of [['piper', 'piper.onnx'], ['moonshine', 'moonshine.onnx']]) {
      const path = join(audioDir, filename);
      if (!existsSync(path)) {
        throw gateError(`--with-audio requires ${path}`);
      }
      const bytes = readFileSync(path);
      const info = { size: bytes.length, sha256: sha256Hex(bytes) };
      audioUploads.push({ key: `audio/${filename}`, path, size: info.size, sha256: info.sha256 });
      manifest.audio = manifest.audio ?? { piper: null, moonshine: null };
      manifest.audio[variant] = audioSpec(env, `audio/${filename}`, info);
    }
  } else if (oldManifest?.audio) {
    carriedAudio = oldManifest.audio;
    manifest.audio = carriedAudio;
    log('audio: carrying forward the audio block from the previous manifest');
  }

  // The audio policy mutated the manifest after the first validation; the final
  // bytes written to root must be schema-valid as built (step-b07b §4.2 QG2).
  validateAgainstSchema(join(repoRoot, 'contracts', 'schemas', 'manifest.schema.json'), manifest, 'built manifest.json');

  if (args.dryRun) {
    for (const legal of LEGAL_UPLOADS) {
      const res = await publicGet(publicUrl(env, legal.key), { fetchImpl });
      if (res.status !== 200) {
        throw gateError(`Legal URL ${publicUrl(env, legal.key)} returned HTTP ${res.status} (dry-run)`);
      }
    }
    log(`dry-run OK: ${manifestVersion} validated; planned uploads: db/${seed.filename}, ${promoted.map((p) => `models/${p.entry.artifact_filename}`).join(', ')}, legal/*`);
    return { manifest, manifestVersion, dryRun: true };
  }

  // --- Upload immutable objects first (domain-infra-wasm-r2 §2.2) ---
  const uploads = [
    { key: `db/${seed.filename}`, path: seed.path, size: seed.size, sha256: seed.sha256, cacheControl: CACHE_IMMUTABLE },
    ...promoted.map((p) => ({
      key: `models/${p.entry.artifact_filename}`,
      path: p.file.path,
      size: p.file.size,
      sha256: p.file.sha256,
      cacheControl: CACHE_IMMUTABLE,
    })),
    ...audioUploads.map((u) => ({ ...u, cacheControl: CACHE_IMMUTABLE })),
    ...LEGAL_UPLOADS.map((legal) => ({
      key: legal.key,
      path: join(repoRoot, legal.rel),
      size: readFileSync(join(repoRoot, legal.rel)).length,
      sha256: sha256File(join(repoRoot, legal.rel)),
      cacheControl: CACHE_LEGAL,
    })),
  ];
  for (const upload of uploads) {
    await putFile(env, upload.key, upload.path, {
      sha256: upload.sha256,
      size: upload.size,
      cacheControl: upload.cacheControl,
      ...s3Opts(ctx),
    });
    log(`uploaded ${upload.key} (${upload.size} bytes)`);
  }

  // --- Remote verification before the manifest write (stale-object guard) ---
  for (const upload of uploads) {
    const head = await headObject(env, upload.key, { fetchImpl, now });
    if (!head.ok || head.size !== upload.size || head.sha256 !== upload.sha256) {
      throw gateError(`R2 HEAD verification failed for ${upload.key} (size/sha256 mismatch or missing object)`);
    }
  }
  if (carriedAudio) {
    for (const variant of ['piper', 'moonshine']) {
      const asset = carriedAudio[variant];
      if (!asset) continue;
      const key = asset.url.startsWith(publicBase(env)) ? asset.url.slice(publicBase(env).length + 1) : null;
      if (!key) {
        throw gateError(`Carried audio URL ${asset.url} is outside the R2 public base; refusing`);
      }
      const head = await headObject(env, key, { fetchImpl, now });
      if (!head.ok || head.size !== asset.sizeBytes || head.sha256 !== asset.sha256) {
        throw gateError(`Carried audio asset verification failed for ${key}`);
      }
    }
  }

  // --- Live legal URL gate (licensing-and-ip §4); cache-busted to avoid a
  // --- CDN serving stale bytes right after upload (max-age=3600).
  const cacheBuster = amzDate(now);
  for (const legal of LEGAL_UPLOADS) {
    const res = await publicGet(`${publicUrl(env, legal.key)}?cb=${cacheBuster}`, { fetchImpl });
    if (res.status !== 200) {
      throw gateError(`Legal URL ${publicUrl(env, legal.key)} returned HTTP ${res.status}`);
    }
    if (sha256Hex(res.bytes) !== sha256File(join(repoRoot, legal.rel))) {
      throw gateError(`Legal URL ${publicUrl(env, legal.key)} bytes differ from local ${legal.rel}`);
    }
  }

  // --- Public-domain binary gate (dsl-and-contracts §3.1 r2-publish row):
  // --- the R2 Custom Domain must already serve 206 + Accept-Ranges + ETag +
  // --- Content-Range + CORP: cross-origin for the seed and every promoted
  // --- variant BEFORE the root manifest goes live.
  for (const upload of uploads.filter((u) => u.key.startsWith('db/') || u.key.startsWith('models/'))) {
    const res = await (fetchImpl ?? fetch)(`${publicUrl(env, upload.key)}?cb=${cacheBuster}`, {
      method: 'GET',
      headers: { range: 'bytes=0-1023' },
    });
    await res.arrayBuffer();
    if (res.status !== 206) {
      throw gateError(`Public range gate failed for ${upload.key}: HTTP ${res.status} (expected 206)`);
    }
    const total = Number(String(res.headers.get('content-range') ?? '').split('/')[1]);
    if (res.headers.get('accept-ranges') !== 'bytes') {
      throw gateError(`Public range gate failed for ${upload.key}: Accept-Ranges missing`);
    }
    if (!res.headers.get('etag')) {
      throw gateError(`Public range gate failed for ${upload.key}: ETag missing`);
    }
    if (!Number.isFinite(total) || total !== upload.size) {
      throw gateError(`Public range gate failed for ${upload.key}: Content-Range total ${res.headers.get('content-range')} != ${upload.size}`);
    }
    if (res.headers.get('cross-origin-resource-policy') !== 'cross-origin') {
      throw gateError(`Public range gate failed for ${upload.key}: CORP: cross-origin missing (Cloudflare Response Header Transform Rule)`);
    }
  }

  // --- Archive the previous root verbatim (immutable, write-once) ---
  if (oldManifest) {
    await ensureArchive(env, `manifests/${oldManifest.manifest_version}.json`, root.bytes, ctx, { sourceBytes: root.bytes });
    log(`archived previous root at manifests/${oldManifest.manifest_version}.json`);
  }

  // --- Atomic root manifest.json update (LAST write) ---
  const manifestBody = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  try {
    await s3Request(env, 'PUT', 'manifest.json', {
      body: manifestBody,
      payloadHash: sha256Hex(manifestBody),
      contentType: 'application/json',
      cacheControl: CACHE_MANIFEST,
      extraHeaders: root.status === 200 ? { 'if-match': root.etag } : { 'if-none-match': '*' },
      ...s3Opts(ctx),
    });
  } catch (err) {
    if (err?.status === 412) {
      throw gateError('Concurrent modification: root manifest.json changed during publish (If-Match failed). Re-run the publish.');
    }
    throw err;
  }
  log(`root manifest.json updated -> ${manifestVersion}`);

  // --- Archive the now-live version (only after the root PUT succeeded) ---
  await ensureArchive(env, `manifests/${manifestVersion}.json`, manifestBody, ctx);
  log(`archived new version at manifests/${manifestVersion}.json`);

  return {
    manifest,
    manifestVersion,
    uploadedKeys: uploads.map((u) => u.key),
    archivedOldVersion: oldManifest?.manifest_version ?? null,
  };
}

// ---------------------------------------------------------------------------
// Rollback mode
// ---------------------------------------------------------------------------
async function rollbackMode(ctx) {
  const { repoRoot, env, fetchImpl, now, args, retry, overrides } = ctx;
  const version = args.rollbackVersion;

  const pins = readPins(repoRoot, overrides);
  const archiveKey = `manifests/${version}.json`;
  const archive = await getObject(env, archiveKey, { fetchImpl, now });
  if (archive.status !== 200) {
    throw gateError(`No archived manifest at ${archiveKey} (HTTP ${archive.status})`);
  }
  let manifest;
  try {
    manifest = JSON.parse(archive.bytes.toString('utf8'));
  } catch {
    throw gateError(`${archiveKey} is not valid JSON`);
  }
  validateAgainstSchema(join(repoRoot, 'contracts', 'schemas', 'manifest.schema.json'), manifest, `archived manifest ${archiveKey}`);
  assertCrossPins(manifest, `archived manifest ${archiveKey}`, pins);
  if (manifest.manifest_version !== version) {
    throw gateError(`${archiveKey} declares manifest_version ${manifest.manifest_version}, not ${version}; refusing mis-keyed archive`);
  }

  // --- Verify every referenced object still exists with matching bytes ---
  const refs = [];
  const seedUrl = manifest.database.seed.url;
  refs.push({
    key: publicRefKey(seedUrl, env),
    size: manifest.database.seed.sizeBytes,
    sha256: manifest.database.seed.sha256,
    label: 'database.seed',
  });
  for (const [role, model] of Object.entries(manifest.models)) {
    for (const [variantKey, variant] of Object.entries(model.variants)) {
      if (!variant) continue;
      refs.push({
        key: publicRefKey(variant.url, env),
        size: variant.sizeBytes,
        sha256: variant.sha256,
        label: `${role}.${variantKey}`,
      });
    }
  }
  for (const variant of ['piper', 'moonshine']) {
    const asset = manifest.audio?.[variant];
    if (!asset) continue;
    refs.push({
      key: publicRefKey(asset.url, env),
      size: asset.sizeBytes,
      sha256: asset.sha256,
      label: `audio.${variant}`,
    });
  }
  for (const ref of refs) {
    if (!ref.key) {
      throw gateError(`${ref.label} URL is outside the R2 public base; refusing rollback`);
    }
    const head = await headObject(env, ref.key, { fetchImpl, now });
    if (!head.ok || head.size !== ref.size || head.sha256 !== ref.sha256) {
      throw gateError(`Rollback target ${ref.label} object ${ref.key} is missing or changed; refusing`);
    }
  }
  for (const legal of LEGAL_UPLOADS) {
    const res = await publicGet(`${publicUrl(env, legal.key)}?cb=${amzDate(now)}`, { fetchImpl });
    if (res.status !== 200) {
      throw gateError(`Legal URL ${publicUrl(env, legal.key)} returned HTTP ${res.status} during rollback`);
    }
  }

  if (args.dryRun) {
    log(`dry-run OK: rollback target ${version} validates; root manifest.json was not modified`);
    return { manifest, manifestVersion: version, dryRun: true };
  }

  // --- Archive the current root before overwriting it ---
  const root = await getObject(env, 'manifest.json', { fetchImpl, now });
  let rootEtag = null;
  if (root.status === 200) {
    if (!root.etag) {
      throw gateError('Live root manifest.json returned no ETag; refusing an unconditional rollback (concurrency guard)');
    }
    rootEtag = root.etag;
    let currentManifest = null;
    try {
      currentManifest = JSON.parse(root.bytes.toString('utf8'));
    } catch {
      throw gateError('Live root manifest.json is not valid JSON; refusing rollback onto an unparsable production manifest');
    }
    if (currentManifest.manifest_version === version) {
      log(`root manifest.json is already ${version}; nothing to do`);
      return { manifest, manifestVersion: version, alreadyLive: true };
    }
    if (typeof currentManifest.manifest_version !== 'string' || !MANIFEST_VERSION_RE.test(currentManifest.manifest_version)) {
      throw gateError(`Live root manifest_version ${JSON.stringify(currentManifest.manifest_version)} is malformed; refusing rollback`);
    }
    await ensureArchive(env, `manifests/${currentManifest.manifest_version}.json`, root.bytes, ctx);
    log(`archived current root at manifests/${currentManifest.manifest_version}.json`);
  }

  // --- Atomically restore the archive bytes verbatim ---
  try {
    await s3Request(env, 'PUT', 'manifest.json', {
      body: archive.bytes,
      payloadHash: sha256Hex(archive.bytes),
      contentType: 'application/json',
      cacheControl: CACHE_MANIFEST,
      extraHeaders: root.status === 200 ? { 'if-match': rootEtag } : { 'if-none-match': '*' },
      ...s3Opts(ctx),
    });
  } catch (err) {
    if (err?.status === 412) {
      throw gateError('Concurrent modification: root manifest.json changed during rollback (If-Match failed). Re-run.');
    }
    throw err;
  }
  log(`root manifest.json restored -> ${version}`);
  return { manifest, manifestVersion: version };
}

function publicRefKey(url, env) {
  const text = String(url);
  const base = publicBase(env);
  return text.startsWith(`${base}/`) ? text.slice(base.length + 1) : null;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export async function runPublish(options) {
  const {
    repoRoot = ROOT,
    env,
    fetchImpl,
    now = new Date(),
    argv = [],
    retry = {},
    overrides = {},
  } = options;
  const args = parsePublishArgv(argv);
  requireEnv(env);
  const ctx = { repoRoot, env, fetchImpl, now, args, retry, overrides };
  return args.mode === 'rollback' ? rollbackMode(ctx) : publishMode(ctx);
}

function loadEnvLocal(rootDir) {
  const envPath = join(rootDir, '.env.local');
  if (!existsSync(envPath)) return {};
  const env = {};
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const eq = line.indexOf('=');
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value && !value.startsWith('"') && !value.startsWith("'") && value.includes(' #')) {
      value = value.split(' #', 1)[0].trim();
    }
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) env[key] = value;
  }
  return env;
}

async function main(argv) {
  const fileEnv = loadEnvLocal(ROOT);
  const env = { ...fileEnv };
  for (const key of REQUIRED_ENV) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const result = await runPublish({ repoRoot: ROOT, env, argv, now: new Date() });
  if (result.dryRun) {
    log(`dry-run complete for ${result.manifestVersion}; no objects were written`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((err) => {
    if (err instanceof CliError) {
      console.error(`[r2-publish] FAILED (${err.code}): ${err.message}`);
      process.exit(err.exitCode);
    }
    console.error(`[r2-publish] UNEXPECTED: ${err?.stack ?? err}`);
    process.exit(4);
  });
}
