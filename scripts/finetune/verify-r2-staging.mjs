#!/usr/bin/env node
/**
 * PokéBreeder B04a / B04b · Local Report, Schema, R2 Staging & Qualitative Verifier
 * Usage:
 *   node scripts/finetune/verify-r2-staging.mjs
 *   node scripts/finetune/verify-r2-staging.mjs --dataset pilot
 */

import { createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContractsAjv } from '../check-contracts.mjs';
import { loadEnvLocal } from './runpod-train.mjs';

function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function s3Request(env, method, keyPath) {
  const endpoint = (env.R2_ENDPOINT ?? '').replace(/\/+$/, '');
  const bucket = env.R2_BUCKET ?? '';
  const accessKey = env.R2_ACCESS_KEY_ID ?? '';
  const secretKey = env.R2_SECRET_ACCESS_KEY ?? '';
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error('Missing R2 credentials (R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY) in .env.local');
  }

  const region = 'auto';
  const service = 's3';
  const url = new URL(`${endpoint}/${bucket}/${keyPath.replace(/^\/+/, '')}`);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(Buffer.alloc(0));

  const headers = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const canonicalRequest = [method, url.pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(Buffer.from(canonicalRequest)),
  ].join('\n');

  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const signingKey = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const authHeader = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return fetch(url.toString(), {
    method,
    headers: {
      ...headers,
      authorization: authHeader,
    },
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

export async function verifyR2Staging(options = {}) {
  const rootDir = options.rootDir ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const expectedDataset = options.dataset ?? null;

  const modelsDir = join(rootDir, 'artifacts', 'models');
  const reportPath = join(modelsDir, 'training-report.json');
  const schemaPath = join(rootDir, 'contracts', 'schemas', 'training-report.schema.json');
  const promptsPath = join(rootDir, 'contracts', 'prompts.json');

  assert(existsSync(reportPath), `Missing training report: ${reportPath}`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const prompts = JSON.parse(readFileSync(promptsPath, 'utf8'));

  const ajv = createContractsAjv();
  const validate = ajv.compile(schema);
  if (!validate(report)) {
    throw new Error(`training-report.json schema errors: ${JSON.stringify(validate.errors)}`);
  }
  console.log(`[verify] Schema OK: run_id=${report.run_id} mode=${report.run_mode}`);

  if (expectedDataset) {
    assert(report.run_mode === expectedDataset, `Expected run_mode="${expectedDataset}", got "${report.run_mode}"`);
  }
  assert(report.git_sha !== '0'.repeat(40), 'git_sha fell back to all-zeros');
  assert(report.contract_version === prompts.contract_version, 'contract_version mismatch vs contracts/prompts.json');
  assert(report.token_ledger?.passed === true, 'Token ledger failed');
  assert(report.token_ledger?.chat_template_parity?.passed === true, 'Chat template parity failed');
  assert(report.merge_and_export?.nan_or_inf_tensors === 0, 'Non-finite weights detected');
  assert(report.merge_and_export?.tokenizer_restored_from_base === true, 'Base tokenizer not restored');
  assert(report.merge_and_export?.imatrix_used === true, 'imatrix was not used');
  assert(report.smoke_test?.passed === true, 'Gate 3 smoke test failed');
  for (const qres of report.smoke_test.results_by_quant ?? []) {
    assert(qres.passed && qres.total_queries >= 10, `Quant smoke failed: ${JSON.stringify(qres)}`);
  }

  console.log('[verify] Training curves:', {
    selected_checkpoint: report.val_curves?.selected_checkpoint,
    stage2_qat_enabled: report.hyperparameters?.stage2_qat_torchao?.enabled,
  });

  const env = loadEnvLocal(rootDir);
  const prefix = (env.R2_STAGING_PREFIX || 'staging').replace(/^\/+|\/+$/g, '');
  const manifestKey = `${prefix}/manifest-staging.json`;
  const manifestRes = await s3Request(env, 'GET', manifestKey);
  assert(manifestRes.ok, `Failed fetching ${manifestKey}: HTTP ${manifestRes.status}`);
  const stagingManifest = await manifestRes.json();
  assert(
    stagingManifest.run_id === report.run_id,
    `R2 staging manifest run_id mismatch: ${stagingManifest.run_id} !== ${report.run_id}`,
  );

  for (const art of report.artifacts ?? []) {
    const key = `${prefix}/${report.run_id}/${art.filename}`;
    const headRes = await s3Request(env, 'HEAD', key);
    assert(headRes.ok, `Missing R2 artifact ${key}: HTTP ${headRes.status}`);
    const len = Number(headRes.headers.get('content-length'));
    assert(len === art.size_bytes, `Size mismatch for ${key}: R2=${len} vs report=${art.size_bytes}`);
    // R2-DELTA-11: when the object carries x-amz-meta-sha256 (written by cli.mjs
    // publish), verify it against the report. Objects staged by older tooling may
    // lack the metadata; that is reported but not fatal here.
    const remoteSha = (headRes.headers.get('x-amz-meta-sha256') ?? '').trim().toLowerCase();
    if (remoteSha) {
      assert(
        remoteSha === art.sha256,
        `SHA-256 metadata mismatch for ${key}: R2=${remoteSha} vs report=${art.sha256}`,
      );
      console.log(`[verify] R2 OK: ${key} (${len.toLocaleString('en-US')} bytes, sha256 metadata verified)`);
    } else {
      console.log(`[verify] R2 OK: ${key} (${len.toLocaleString('en-US')} bytes; no x-amz-meta-sha256 metadata)`);
    }
  }

  const sillyKey = `${prefix}/${report.run_id}/${stagingManifest.silly_brain}`;
  const sillyHead = await s3Request(env, 'HEAD', sillyKey);
  assert(sillyHead.ok, `Missing R2 silly_brain object ${sillyKey}: HTTP ${sillyHead.status}`);
  const sillyLen = sillyHead.headers.get('content-length');
  assert(sillyLen !== null && Number(sillyLen) > 0, `Unexpected Content-Length for ${sillyKey}: ${sillyLen}`);
  console.log(`[verify] R2 OK: ${sillyKey} (${Number(sillyLen).toLocaleString('en-US')} bytes)`);
  if (stagingManifest.silly_brain_sha256) {
    const sillyRemoteSha = (sillyHead.headers.get('x-amz-meta-sha256') ?? '').trim().toLowerCase();
    if (sillyRemoteSha) {
      assert(
        sillyRemoteSha === stagingManifest.silly_brain_sha256,
        `SHA-256 metadata mismatch for ${sillyKey}: R2=${sillyRemoteSha} vs manifest=${stagingManifest.silly_brain_sha256}`,
      );
      console.log(`[verify] silly_brain sha256 (metadata verified): ${sillyRemoteSha}`);
    } else {
      console.log(`[verify] silly_brain sha256 (recorded): ${stagingManifest.silly_brain_sha256}`);
    }
  } else {
    console.warn('[verify] WARN: staging manifest has no silly_brain_sha256; provenance lives in legal/MODIFICATIONS.md only.');
  }

  const repKey = `${prefix}/${report.run_id}/training-report.json`;
  const repRes = await s3Request(env, 'GET', repKey);
  assert(repRes.ok, `Missing R2 training report ${repKey}: HTTP ${repRes.status}`);
  const repBuf = Buffer.from(await repRes.arrayBuffer());
  const repRemote = JSON.parse(repBuf.toString('utf8'));
  assert(repRemote.run_id === report.run_id, `Remote training report run_id mismatch: ${repRemote.run_id}`);
  console.log(`[verify] R2 OK: ${repKey} (${repBuf.length.toLocaleString('en-US')} bytes)`);

  const qualPath = join(modelsDir, 'qualitative-compare.json');
  if (existsSync(qualPath)) {
    const qual = JSON.parse(readFileSync(qualPath, 'utf8'));
    const tunedKey = qual.brain_plus_q4_k_m ? 'brain_plus_q4_k_m' : 'pilot_q4_k_m';
    if (qual[tunedKey] && qual.silly_brain_base) {
      console.log('\n[verify] Qualitative Comparison (Fine-Tuned Q4_K_M vs Base):');
      for (const pid of Object.keys(qual[tunedKey])) {
        console.log(`  === ${pid} ===`);
        console.log(`  [TUNED]: ${String(qual[tunedKey][pid]?.stdout ?? '').replace(/\r?\n/g, ' | ')}`);
        console.log(`  [BASE ]: ${String(qual.silly_brain_base[pid]?.stdout ?? '').replace(/\r?\n/g, ' | ')}`);
      }
    }
  }

  console.log('\n[verify] ALL REPORT & R2 STAGING CHECKS PASSED!');
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  let dataset = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dataset' && args[i + 1]) dataset = args[++i];
    else if (args[i].startsWith('--dataset=')) dataset = args[i].slice('--dataset='.length);
  }
  verifyR2Staging({ dataset })
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('[verify] FAILED:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
