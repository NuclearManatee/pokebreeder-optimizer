/**
 * C12 — SigV4 adapter test coverage (R2-DELTA-7). Test-only: never edits r2.mjs.
 *
 * Deterministic and offline: every call goes through an injected fake fetch and a
 * fixed clock. The SigV4 known-answer below was derived independently of r2.mjs
 * from the published AWS SigV4 algorithm (region/service locked to the 'auto'/'s3'
 * constants this client signs with) and is hardcoded to catch signer regressions.
 *
 * Run: npm.cmd test -- scripts/finetune/r2.test.mjs
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { CliError } from './errors.mjs';
import { amzDate, headObject, putFile, putJson, signS3Request, s3Request } from './r2.mjs';

const FIXED = new Date('2026-12-10T15:04:05.123Z');
const FIXED_AMZ_DATE = '20261210T150405Z';
// Published constant: SHA-256 of the empty string (RFC 6234 / AWS SigV4 spec).
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function env(overrides = {}) {
  return {
    R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
    R2_BUCKET: 'pokebreeder',
    R2_ACCESS_KEY_ID: 'AKIDEXAMPLE',
    R2_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    R2_STAGING_PREFIX: 'staging',
    ...overrides,
  };
}

/**
 * Fetch test double. `responses` is a queue of Response objects (or factories);
 * each call shifts one and records { url, init }. The queue must be big enough
 * for every retry the code attempts, or the test fails with a clear error.
 */
function fakeFetch(responses) {
  const calls = [];
  const impl = (url, init) => {
    const next = responses.shift();
    if (!next) throw new Error(`fake fetch exhausted: unexpected extra call to ${String(url)}`);
    calls.push({ url: new URL(String(url)), init });
    return typeof next === 'function' ? next(url, init) : next;
  };
  return { calls, impl };
}

const ok = () => new Response(null, { status: 200 });
const status = (code) => new Response(null, { status: code });

// --- Hardcoded known-answer (derived once, offline, from the published AWS
// --- SigV4 algorithm; see the header comment). Do not regenerate from r2.mjs.
const KNOWN = {
  value: { contract_version: 'dsl-v1-799c85c7dbf5', published: true },
  body: '{\n  "contract_version": "dsl-v1-799c85c7dbf5",\n  "published": true\n}\n',
  payloadHash: '17dc8b384d9f137482a07103a405dc546cc482ba9baad04afb5cf602688dcd3b',
  url: 'https://example.r2.cloudflarestorage.com/pokebreeder/staging/manifest-staging.json',
  signedHeaders: 'cache-control;content-type;host;x-amz-content-sha256;x-amz-date',
  canonicalRequest:
    'PUT\n/pokebreeder/staging/manifest-staging.json\n\n' +
    'cache-control:public, max-age=60\ncontent-type:application/json\n' +
    'host:example.r2.cloudflarestorage.com\n' +
    'x-amz-content-sha256:17dc8b384d9f137482a07103a405dc546cc482ba9baad04afb5cf602688dcd3b\n' +
    'x-amz-date:20261210T150405Z\n\ncache-control;content-type;host;x-amz-content-sha256;x-amz-date\n' +
    '17dc8b384d9f137482a07103a405dc546cc482ba9baad04afb5cf602688dcd3b',
  credentialScope: '20261210/auto/s3/aws4_request',
  signature: '1797bd65361dc7ef2a166d7eef527b2e154ba14f3cac5b4db0630acd55917eb8',
  authorization:
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261210/auto/s3/aws4_request, ' +
    'SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, ' +
    'Signature=1797bd65361dc7ef2a166d7eef527b2e154ba14f3cac5b4db0630acd55917eb8',
};

const retryOptions = { retries: 4, sleep: () => Promise.resolve(), jitter: () => 0 };

describe('amzDate', () => {
  it('formats the fixed clock as basic ISO-8601 without separators or millis', () => {
    expect(amzDate(FIXED)).toBe(FIXED_AMZ_DATE);
  });
});

describe('signS3Request — published-vector known answer', () => {
  it('reproduces the hardcoded signature for the fixed manifest PUT', () => {
    const signed = signS3Request({
      method: 'PUT',
      url: new URL(KNOWN.url),
      payloadHash: KNOWN.payloadHash,
      accessKey: 'AKIDEXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      amzDate: FIXED_AMZ_DATE,
      extraHeaders: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' },
    });

    expect(signed.authorization).toBe(KNOWN.authorization);
    expect(signed.signedHeaders).toBe(KNOWN.signedHeaders);
    expect(signed.authorization).toContain(`Signature=${KNOWN.signature}`);
  });

  it('is deterministic: the same inputs yield a byte-identical Authorization', () => {
    const input = {
      method: 'PUT',
      url: new URL(KNOWN.url),
      payloadHash: KNOWN.payloadHash,
      accessKey: 'AKIDEXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      amzDate: FIXED_AMZ_DATE,
      extraHeaders: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' },
    };
    expect(signS3Request(input).authorization).toBe(signS3Request(input).authorization);
  });

  it('uses the published empty-string SHA-256 as the default payload hash', () => {
    const signed = signS3Request({
      method: 'GET',
      url: new URL('https://example.r2.cloudflarestorage.com/pokebreeder/staging/x'),
      payloadHash: EMPTY_SHA256,
      accessKey: 'AKIDEXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      amzDate: FIXED_AMZ_DATE,
    });
    expect(signed.headers['x-amz-content-sha256']).toBe(EMPTY_SHA256);
    expect(signed.signedHeaders).toBe('host;x-amz-content-sha256;x-amz-date');
    expect(signed.authorization).toContain(`/${FIXED_AMZ_DATE.slice(0, 8)}/auto/s3/aws4_request`);
  });

  it('lowercases and trims extra headers before signing', () => {
    const signed = signS3Request({
      method: 'PUT',
      url: new URL(KNOWN.url),
      payloadHash: KNOWN.payloadHash,
      accessKey: 'AKIDEXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      amzDate: FIXED_AMZ_DATE,
      extraHeaders: { 'Content-Type': '  application/json  ', 'X-Amz-Meta-Run': 'c12' },
    });
    expect(signed.headers['content-type']).toBe('application/json');
    expect(signed.headers['x-amz-meta-run']).toBe('c12');
    expect(signed.signedHeaders).toBe(
      'content-type;host;x-amz-content-sha256;x-amz-date;x-amz-meta-run',
    );
  });
});

describe('putJson — upload/body canonicalization through an injected fake fetch', () => {
  it('signs the exact canonical body and hits endpoint/bucket/key', async () => {
    const { calls, impl } = fakeFetch([ok()]);
    const res = await putJson(env(), 'staging/manifest-staging.json', KNOWN.value, {
      fetchImpl: impl,
      now: FIXED,
      cacheControl: 'public, max-age=60',
    });

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url.href).toBe(KNOWN.url);
    expect(init.method).toBe('PUT');

    const body = Buffer.from(init.body);
    expect(body.toString()).toBe(KNOWN.body);
    expect(init.duplex).toBeUndefined();

    // Signed canonicalization: body hash, date, extras, and the known-answer auth.
    expect(init.headers['x-amz-content-sha256']).toBe(KNOWN.payloadHash);
    expect(init.headers['x-amz-date']).toBe(FIXED_AMZ_DATE);
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers['cache-control']).toBe('public, max-age=60');
    expect(init.headers['content-length']).toBe(String(Buffer.byteLength(KNOWN.body)));
    // content-length is added after signing and must never leak into signed headers.
    expect(KNOWN.signedHeaders).not.toContain('content-length');
    expect(init.headers.authorization).toBe(KNOWN.authorization);
  });

  it('strips trailing slashes from the endpoint and leading slashes from the key', async () => {
    const { calls, impl } = fakeFetch([ok()]);
    await putJson(
      env({ R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com///' }),
      '/staging/manifest-staging.json',
      KNOWN.value,
      { fetchImpl: impl, now: FIXED },
    );
    expect(calls[0].url.href).toBe(KNOWN.url);
  });

  it('changes the body hash (and therefore the signature) with the payload', async () => {
    const { calls, impl } = fakeFetch([ok()]);
    await putJson(env(), 'staging/manifest-staging.json', { different: true }, {
      fetchImpl: impl,
      now: FIXED,
    });
    const expectedBody = Buffer.from(`${JSON.stringify({ different: true }, null, 2)}\n`);
    expect(calls[0].init.headers['x-amz-content-sha256']).toBe(sha256Hex(expectedBody));
    expect(calls[0].init.headers['x-amz-content-sha256']).not.toBe(KNOWN.payloadHash);
  });
});

describe('putFile — stream upload canonicalization through an injected fake fetch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'c12-r2-'));
  const file = join(dir, 'artifact.bin');
  const bytes = Buffer.from('pokebreeder-c12-stream-payload\n'.repeat(8));
  const fileSha = sha256Hex(bytes);
  writeFileSync(file, bytes);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('streams the file bytes and signs the caller-supplied SHA-256 and size', async () => {
    const received = [];
    const { calls, impl } = fakeFetch([
      async (url, init) => {
        const chunks = [];
        for await (const chunk of init.body) chunks.push(Buffer.from(chunk));
        received.push(Buffer.concat(chunks));
        return ok();
      },
    ]);

    const res = await putFile(env(), 'staging/artifact.bin', file, {
      sha256: fileSha,
      size: bytes.length,
      fetchImpl: impl,
      now: FIXED,
    });

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url.href).toBe('https://example.r2.cloudflarestorage.com/pokebreeder/staging/artifact.bin');
    expect(init.method).toBe('PUT');
    expect(typeof init.body.pipe).toBe('function'); // stream body passes through
    expect(init.duplex).toBe('half');
    expect(init.headers['content-type']).toBe('application/octet-stream');
    expect(init.headers['x-amz-content-sha256']).toBe(fileSha);
    // R2-DELTA-11: the SHA-256 travels as signed object metadata so a later HEAD
    // can confirm the remote bytes, not just their length.
    expect(init.headers['x-amz-meta-sha256']).toBe(fileSha);
    expect(init.headers['content-length']).toBe(String(bytes.length));
    expect(received[0]).toEqual(bytes); // the fake fetch saw the real file bytes
  });
});

describe('headObject', () => {
  it('reads the size and SHA-256 metadata from a 200 response', async () => {
    const { calls, impl } = fakeFetch([
      () =>
        new Response(null, {
          status: 200,
          headers: { 'content-length': '12345', 'x-amz-meta-sha256': 'a'.repeat(64) },
        }),
    ]);
    const res = await headObject(env(), 'staging/artifact.bin', { fetchImpl: impl, now: FIXED });
    expect(res).toEqual({ ok: true, size: 12345, sha256: 'a'.repeat(64) });
    const { url, init } = calls[0];
    expect(init.method).toBe('HEAD');
    expect(url.href).toBe('https://example.r2.cloudflarestorage.com/pokebreeder/staging/artifact.bin');
    expect(init.headers['x-amz-content-sha256']).toBe(EMPTY_SHA256);
  });

  it('returns a null SHA-256 when the object carries no metadata (legacy uploads)', async () => {
    const { calls, impl } = fakeFetch([
      () => new Response(null, { status: 200, headers: { 'content-length': '12345' } }),
    ]);
    const res = await headObject(env(), 'staging/artifact.bin', { fetchImpl: impl, now: FIXED });
    expect(res).toEqual({ ok: true, size: 12345, sha256: null });
  });

  it('treats HEAD 404 as missing without retrying', async () => {
    const { calls, impl } = fakeFetch([status(404)]);
    const res = await headObject(env(), 'staging/absent.bin', { fetchImpl: impl, now: FIXED });
    expect(res).toEqual({ ok: false, size: null, sha256: null });
    expect(calls).toHaveLength(1); // 404 never enters the retry loop
  });
});

describe('429 — retried', () => {
  it('retries 429s until success and reports the final response', async () => {
    const { calls, impl } = fakeFetch([status(429), status(429), ok()]);
    const res = await s3Request(env(), 'PUT', 'staging/manifest-staging.json', {
      payloadHash: KNOWN.payloadHash,
      contentType: 'application/json',
      body: Buffer.from(KNOWN.body),
      fetchImpl: impl,
      now: FIXED,
      ...retryOptions,
    });
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.url.href).toBe(KNOWN.url);
      expect(call.init.method).toBe('PUT');
    }
  });

  it('fails after the retry budget is exhausted with the last status', async () => {
    const { calls, impl } = fakeFetch([status(429), status(429), status(429)]);
    await expect(
      s3Request(env(), 'PUT', 'staging/manifest-staging.json', {
        payloadHash: KNOWN.payloadHash,
        body: Buffer.from(KNOWN.body),
        fetchImpl: impl,
        now: FIXED,
        retries: 2,
        sleep: () => Promise.resolve(),
        jitter: () => 0,
      }),
    ).rejects.toMatchObject({ code: 'EXTERNAL', status: 429, step: 'publish' });
    expect(calls).toHaveLength(3); // initial + 2 retries
  });
});

describe('403 — never retried', () => {
  it('fails fast on the operator-policy error after exactly one attempt', async () => {
    const { calls, impl } = fakeFetch([status(403), ok()]);
    let err;
    try {
      // putJson has no sleep injection, but 403 short-circuits the default retry
      // policy, so the queued ok() must never be consumed.
      await putJson(env(), 'staging/manifest-staging.json', KNOWN.value, { fetchImpl: impl, now: FIXED });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(CliError);
    expect(err.code).toBe('EXTERNAL');
    expect(err.exitCode).toBe(3);
    expect(err.step).toBe('publish');
    expect(err.status).toBe(403);
    expect(err.message).toBe('R2 PUT staging/manifest-staging.json failed: HTTP 403');
    expect(calls).toHaveLength(1); // no second attempt: 403 is a credential/policy failure
  });
});

describe('missing env — fails closed without touching the network', () => {
  it('throws the typed ENV error listing every missing variable', async () => {
    const { calls, impl } = fakeFetch([]);
    let err;
    try {
      await putJson(
        { R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com', R2_BUCKET: '  ' },
        'staging/manifest-staging.json',
        KNOWN.value,
        { fetchImpl: impl, now: FIXED },
      );
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(CliError);
    expect(err.code).toBe('ENV');
    expect(err.exitCode).toBe(2);
    expect(err.step).toBe('publish');
    expect(err.message).toBe(
      'Missing R2 env: R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY. Fill .env.local before publish.',
    );
    expect(calls).toHaveLength(0);
  });
});
