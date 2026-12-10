/**
 * Minimal SigV4 client for the post-verify staging publish.
 * Live calls go through withRetry. Tests inject fetchImpl and never hit the network.
 */

import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';

import { CliError } from './errors.mjs';
import { withRetry } from './retry.mjs';

function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function amzDate(now = new Date()) {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

export function signS3Request({ method, url, payloadHash, accessKey, secretKey, amzDate: date, extraHeaders = {} }) {
  const region = 'auto';
  const service = 's3';
  const dateStamp = date.slice(0, 8);
  const normalized = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': date,
  };
  for (const [key, value] of Object.entries(extraHeaders)) {
    normalized[key.toLowerCase()] = String(value).trim();
  }
  const signedHeaderNames = Object.keys(normalized).sort();
  const canonicalHeaders = signedHeaderNames.map((key) => `${key}:${normalized[key]}\n`).join('');
  const signedHeaders = signedHeaderNames.join(';');
  const canonicalQuery = url.search.startsWith('?') ? url.search.slice(1) : '';
  const canonicalRequest = [method, url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', date, credentialScope, sha256Hex(Buffer.from(canonicalRequest))].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), service), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { authorization, headers: normalized, signedHeaders };
}

function requireR2(env) {
  const missing = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].filter(
    (key) => !env?.[key] || !String(env[key]).trim(),
  );
  if (missing.length > 0) {
    throw new CliError('ENV', `Missing R2 env: ${missing.join(', ')}. Fill .env.local before publish.`, { step: 'publish' });
  }
}

function objectUrl(env, keyPath) {
  const endpoint = String(env.R2_ENDPOINT).replace(/\/+$/, '');
  const bucket = String(env.R2_BUCKET).trim();
  return new URL(`${endpoint}/${bucket}/${keyPath.replace(/^\/+/, '')}`);
}

async function s3Once(env, method, keyPath, { body = null, payloadHash, contentType, cacheControl, contentLength, meta = null, fetchImpl, now, extraHeaders: callerExtraHeaders = null }) {
  requireR2(env);
  const url = objectUrl(env, keyPath);
  const date = amzDate(now ?? new Date());
  const hash = payloadHash ?? sha256Hex(body ?? Buffer.alloc(0));
  const extraHeaders = { ...(callerExtraHeaders ?? {}) };
  if (contentType) extraHeaders['content-type'] = contentType;
  if (cacheControl) extraHeaders['cache-control'] = cacheControl;
  // R2-DELTA-11: store the SHA-256 as object metadata so a later HEAD can confirm the
  // remote bytes, not just their length.
  if (meta) {
    for (const [key, value] of Object.entries(meta)) {
      if (value != null) extraHeaders[`x-amz-meta-${key}`] = String(value);
    }
  }
  const signed = signS3Request({
    method,
    url,
    payloadHash: hash,
    accessKey: String(env.R2_ACCESS_KEY_ID).trim(),
    secretKey: String(env.R2_SECRET_ACCESS_KEY).trim(),
    amzDate: date,
    extraHeaders,
  });
  const headers = { ...signed.headers, authorization: signed.authorization };
  const length = contentLength ?? (body && typeof body.length === 'number' ? body.length : null);
  if (length != null) headers['content-length'] = String(length);
  const init = { method, headers };
  if (body) {
    init.body = body;
    if (typeof body.pipe === 'function') init.duplex = 'half';
  }
  const res = await (fetchImpl ?? fetch)(url, init);
  if (!res.ok && !(method === 'HEAD' && res.status === 404)) {
    const err = new CliError('EXTERNAL', `R2 ${method} ${keyPath} failed: HTTP ${res.status}`, { step: 'publish' });
    err.status = res.status;
    throw err;
  }
  return res;
}

export function s3Request(env, method, keyPath, options = {}) {
  return withRetry(() => s3Once(env, method, keyPath, options), {
    retries: options.retries ?? 4,
    sleep: options.sleep,
    jitter: options.jitter,
    shouldRetry: options.shouldRetry,
  });
}

export function putFile(env, key, filePath, options = {}) {
  return withRetry(
    () =>
      s3Once(env, 'PUT', key, {
        body: createReadStream(filePath),
        payloadHash: options.sha256,
        contentType: options.contentType ?? 'application/octet-stream',
        cacheControl: options.cacheControl,
        contentLength: options.size,
        meta: options.meta ?? (options.sha256 ? { sha256: options.sha256 } : null),
        fetchImpl: options.fetchImpl,
        now: options.now,
      }),
    { retries: options.retries ?? 4, sleep: options.sleep, jitter: options.jitter },
  );
}

export async function putJson(env, key, value, options = {}) {
  const body = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  return s3Request(env, 'PUT', key, {
    body,
    payloadHash: sha256Hex(body),
    contentType: 'application/json',
    cacheControl: options.cacheControl ?? 'public, max-age=60',
    fetchImpl: options.fetchImpl,
    now: options.now,
  });
}

export async function headObject(env, key, options = {}) {
  const res = await s3Request(env, 'HEAD', key, {
    payloadHash: sha256Hex(Buffer.alloc(0)),
    fetchImpl: options.fetchImpl,
    now: options.now,
  });
  if (res.status === 404) return { ok: false, size: null, sha256: null };
  const len = Number(res.headers.get('content-length'));
  const sha256 = res.headers.get('x-amz-meta-sha256');
  return {
    ok: res.ok,
    size: Number.isFinite(len) ? len : null,
    sha256: sha256 && /^[a-f0-9]{64}$/.test(sha256.trim().toLowerCase()) ? sha256.trim().toLowerCase() : null,
  };
}

export function stagingPrefix(env) {
  return String(env.R2_STAGING_PREFIX || 'staging').replace(/^\/+|\/+$/g, '');
}
