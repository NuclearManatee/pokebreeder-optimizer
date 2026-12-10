import { createHash, createHmac } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const R2_ENDPOINT = (process.env.R2_ENDPOINT || 'http://rustfs:9000').replace(/\/+$/, '');
const R2_BUCKET = process.env.R2_BUCKET || 'poke-breeder-test';
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || 'rustfsadmin';
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || 'rustfsadmin';
const R2_PUBLIC_BASE_URL = (process.env.R2_PUBLIC_BASE_URL || `https://r2.test/${R2_BUCKET}`).replace(/\/+$/, '');
const REGION = 'us-east-1';
const SERVICE = 's3';

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

function getSigningKey(secretKey, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

async function s3Request(method, path, body = Buffer.alloc(0), extraHeaders = {}) {
  const url = new URL(`${R2_ENDPOINT}${path}`);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const headers = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extraHeaders,
  };

  const sortedKeys = Object.keys(headers).map((k) => k.toLowerCase()).sort();
  const lowerHeaders = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${lowerHeaders[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalQuery = Array.from(url.searchParams.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [
    method,
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(Buffer.from(canonicalRequest)),
  ].join('\n');

  const signingKey = getSigningKey(R2_SECRET_ACCESS_KEY, dateStamp, REGION, SERVICE);
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const authHeader = `AWS4-HMAC-SHA256 Credential=${R2_ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(url.toString(), {
    method,
    headers: {
      ...headers,
      authorization: authHeader,
    },
    body: method === 'GET' || method === 'HEAD' ? undefined : body,
  });

  return res;
}

function makeDummyGguf(sizeBytes = 100 * 1024 * 1024, seedByte = 0x5a) {
  const buf = Buffer.alloc(sizeBytes);
  // GGUF magic header: 0x47 0x47 0x55 0x46 ("GGUF")
  buf[0] = 0x47;
  buf[1] = 0x47;
  buf[2] = 0x55;
  buf[3] = 0x46;
  // GGUF v3 little-endian header
  buf.writeUInt32LE(3, 4);
  for (let i = 8; i < sizeBytes; i += 4096) {
    buf[i] = (seedByte + (i >> 12)) & 0xff;
  }
  return buf;
}

function makeDummySeedPayload() {
  // Must satisfy PokedexSeedPayload / assertSeedPayload (schema-gen9-relate §2.6):
  // schemaVersion seed-v1, all 5 node labels and all 4 edge arrays.
  const pokemon = [];
  for (let i = 1; i <= 1200; i += 1) {
    const slug = `test-mon-${String(i).padStart(4, '0')}`;
    pokemon.push({
      slug,
      speciesId: i,
      speciesSlug: slug,
      name: `Test Mon ${i}`,
      introducedInGen: 9,
      isDefault: true,
      isRegional: false,
      region: null,
      requiresEverstoneForForm: false,
      genderRate: 4,
      canBeMale: true,
      canBeFemale: true,
      isGenderless: false,
      isDitto: false,
      isBaby: false,
      isLegendary: false,
      isMythical: false,
      canBreed: true,
      hatchCycles: 20,
      baseStageSlug: slug,
      firstBreedableStageSlug: slug,
      aliases: [],
    });
  }
  const payload = {
    schemaVersion: 'seed-v1',
    domainPerimeter: 'strict-gen9-scarlet-violet',
    generatedFromCommit: '0'.repeat(40),
    nodes: {
      pokemon,
      eggGroups: [{ slug: 'field', name: 'Field' }],
      moves: [{ slug: 'tackle', name: 'Tackle', type: 'normal', category: 'physical', power: 40 }],
      abilities: [{ slug: 'run-away', name: 'Run Away', isHatchBooster: false }],
      natures: [{ slug: 'hardy', name: 'Hardy', increasedStat: null, decreasedStat: null, isNeutral: true }],
    },
    edges: {
      inEggGroup: pokemon.map((p) => ({ from: p.slug, to: 'field' })),
      learnsMove: pokemon.map((p) => ({
        from: p.slug,
        to: 'tackle',
        props: {
          methods: ['level-up'],
          isEggMove: false,
          canBeDirectDonor: true,
          bestDirectMethod: 'level-up',
          learnLevel: 1,
          mirrorHerbTransferable: false,
          specialItem: null,
        },
      })),
      hasAbility: pokemon.map((p) => ({ from: p.slug, to: 'run-away', props: { slot: 1, isHidden: false } })),
      evolvesTo: [],
    },
  };
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  return { raw, gz: gzipSync(raw, { level: 1 }) };
}

async function ensureBucket() {
  const createRes = await s3Request('PUT', `/${R2_BUCKET}`);
  if (![200, 204, 409].includes(createRes.status)) {
    const text = await createRes.text();
    throw new Error(`Failed creating bucket ${R2_BUCKET}: ${createRes.status} ${text}`);
  }

  const policy = JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'PublicReadGetObject',
        Effect: 'Allow',
        Principal: '*',
        Action: ['s3:GetObject'],
        Resource: [`arn:aws:s3:::${R2_BUCKET}/*`],
      },
    ],
  });
  const policyRes = await s3Request('PUT', `/${R2_BUCKET}?policy`, Buffer.from(policy, 'utf8'), {
    'content-type': 'application/json',
  });
  if (![200, 204].includes(policyRes.status)) {
    const text = await policyRes.text();
    throw new Error(`Failed setting public-read policy on ${R2_BUCKET}: ${policyRes.status} ${text}`);
  }
}

async function putObject(key, buf, contentType, cacheControl) {
  const res = await s3Request('PUT', `/${R2_BUCKET}/${key}`, buf, {
    'content-type': contentType,
    'cache-control': cacheControl,
    'content-length': String(buf.length),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed uploading ${key}: ${res.status} ${text}`);
  }
  return res.headers.get('etag');
}

function loadSeedAsset(rootDir) {
  const dbDir = join(rootDir, 'artifacts', 'db');
  if (process.env.SEED_MODE !== 'dummy' && existsSync(dbDir)) {
    const match = readdirSync(dbDir).find((f) => /^pokedex-seed-[a-f0-9]{12}\.json\.gz$/.test(f));
    if (match) {
      const gz = readFileSync(join(dbDir, match));
      const raw = gunzipSync(gz);
      return { filename: match, gz, raw, sha256: sha256Hex(gz), source: 'real' };
    }
  }
  const seed = makeDummySeedPayload();
  const sha = sha256Hex(seed.gz);
  return { filename: `pokedex-seed-${sha.slice(0, 12)}.json.gz`, gz: seed.gz, raw: seed.raw, sha256: sha, source: 'dummy' };
}

function loadModelAsset(rootDir, pattern, fallbackSeedByte, fallbackPrefix) {
  const modelsDir = join(rootDir, 'artifacts', 'models');
  if (process.env.SEED_MODE !== 'dummy' && existsSync(modelsDir)) {
    const match = readdirSync(modelsDir).find((f) => pattern.test(f));
    if (match) {
      const buf = readFileSync(join(modelsDir, match));
      return { filename: match, buf, sha256: sha256Hex(buf), source: 'real' };
    }
  }
  const buf = makeDummyGguf(100 * 1024 * 1024, fallbackSeedByte);
  const sha = sha256Hex(buf);
  return { filename: `${fallbackPrefix}-${sha.slice(0, 12)}.gguf`, buf, sha256: sha, source: 'dummy' };
}

function startRateLimitServer(port = 9090) {
  // Chaos counter contract (bounded + per-burst):
  // - Each path tracks { count, lastHitAt }. A burst restarts when the path has
  //   been idle for RATE_LIMIT_BURST_IDLE_MS (1.5x the advertised Retry-After),
  //   so every Playwright test (and every shell probe) observes a fresh
  //   429/429/200 cycle without an explicit /rate-limited/reset.
  // - The map is bounded: once RATE_LIMIT_MAX_TRACKED_PATHS entries exist, the
  //   oldest (insertion order) is evicted, so the counter never grows unbounded
  //   across an arbitrarily long suite.
  // - /rate-limited/reset clears all bursts immediately for deterministic
  //   tests that need an exact window.
  const RATE_LIMIT_MAX_429 = 2;
  const RATE_LIMIT_BURST_IDLE_MS = 1500;
  const RATE_LIMIT_MAX_TRACKED_PATHS = 64;
  const bursts = new Map();
  const server = createServer((req, res) => {
    const path = (req.url || '/').split('?')[0];
    if (path === '/rate-limited/reset') {
      bursts.clear();
      res.writeHead(204).end();
      return;
    }
    const now = Date.now();
    const prev = bursts.get(path);
    const count = prev && now - prev.lastHitAt <= RATE_LIMIT_BURST_IDLE_MS ? prev.count + 1 : 1;
    bursts.set(path, { count, lastHitAt: now });
    if (bursts.size > RATE_LIMIT_MAX_TRACKED_PATHS) {
      bursts.delete(bursts.keys().next().value);
    }
    if (count <= RATE_LIMIT_MAX_429) {
      res.writeHead(429, { 'Retry-After': '1', 'Content-Type': 'text/plain' }).end('Too Many Requests');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(Buffer.from('GGUF_OK'));
  });
  return new Promise((resolve) => {
    server.listen(port, '0.0.0.0', () => {
      console.log(`[docker-seed-r2] Rate-limit chaos server listening on :${port}`);
      resolve(server);
    });
  });
}

async function main() {
  // The compose healthcheck gates on /tmp/seeded; a restarted container keeps
  // its /tmp, so clear the stale marker before doing any work.
  rmSync('/tmp/seeded', { force: true });
  await ensureBucket();

  const rootDir = process.cwd();
  const gbnfPath = join(rootDir, 'contracts', 'dsl.gbnf');
  const promptsPath = join(rootDir, 'contracts', 'prompts.json');
  const dslSha = existsSync(gbnfPath)
    ? sha256Hex(readFileSync(gbnfPath))
    : '0'.repeat(64);
  const contractVersion = existsSync(promptsPath)
    ? JSON.parse(readFileSync(promptsPath, 'utf8')).contract_version || `dsl-v1-${dslSha.slice(0, 12)}`
    : `dsl-v1-${dslSha.slice(0, 12)}`;

  const seed = loadSeedAsset(rootDir);
  const silly = loadModelAsset(rootDir, /silly|base.*q4_k_m.*\.gguf$/i, 0x31, 'qwen3.5-0.8b-base');
  const plus = loadModelAsset(rootDir, /pokebreeder.*q4_k_m.*\.gguf$/i, 0x72, 'pokebreeder-qwen3.5-0.8b');

  await putObject(`db/${seed.filename}`, seed.gz, 'application/gzip', 'public, max-age=31536000, immutable');
  await putObject(`models/${silly.filename}`, silly.buf, 'application/octet-stream', 'public, max-age=31536000, immutable');
  await putObject(`models/${plus.filename}`, plus.buf, 'application/octet-stream', 'public, max-age=31536000, immutable');

  for (const [key, relPath] of [
    ['legal/LICENSE-APACHE-2.0.txt', 'legal/LICENSE-APACHE-2.0.txt'],
    ['legal/MODIFICATIONS.md', 'legal/MODIFICATIONS.md'],
    ['legal/THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
  ]) {
    const abs = join(rootDir, relPath);
    if (existsSync(abs)) {
      await putObject(key, readFileSync(abs), 'text/plain; charset=utf-8', 'public, max-age=3600');
    }
  }

  const manifest = {
    schema_version: '1.0.0',
    manifest_version: 'rel-20261208T100000Z-76ffbc1',
    published_at: new Date().toISOString(),
    git_sha: '76ffbc1'.padEnd(40, '0'),
    contract_version: contractVersion,
    dsl_gbnf_sha256: dslSha,
    attribution: {
      upstream_model: 'Qwen/Qwen3.5-0.8B',
      license: 'Apache-2.0',
      license_url: `${R2_PUBLIC_BASE_URL}/legal/LICENSE-APACHE-2.0.txt`,
      notice_url: `${R2_PUBLIC_BASE_URL}/legal/THIRD_PARTY_NOTICES.md`,
      modifications_url: `${R2_PUBLIC_BASE_URL}/legal/MODIFICATIONS.md`,
      data_attribution: 'PokeAPI/api-data (BSD-3-Clause)',
    },
    database: {
      seed: {
        url: `${R2_PUBLIC_BASE_URL}/db/${seed.filename}`,
        filename: seed.filename,
        sizeBytes: seed.gz.length,
        sha256: seed.sha256,
        compression: 'gzip',
        uncompressedSizeBytes: seed.raw.length,
        domainPerimeter: 'strict-gen9-scarlet-violet',
      },
    },
    models: {
      silly_brain: {
        display_name: 'Silly Brain (Base)',
        base_model: 'Qwen/Qwen3.5-0.8B',
        variants: {
          q4_k_m: {
            url: `${R2_PUBLIC_BASE_URL}/models/${silly.filename}`,
            filename: silly.filename,
            quant: 'Q4_K_M',
            sizeBytes: silly.buf.length,
            sha256: silly.sha256,
            recommendedMinRamMb: 4096,
            targetTier: 'desktop_default',
          },
        },
      },
      brain_plus: {
        display_name: 'Brain Plus (Fine-Tuned)',
        base_model: 'Qwen/Qwen3.5-0.8B',
        training_run_id: 'train-20261208T100000Z-local-lab',
        eval_id: 'eval-20261208T100000Z-local-lab',
        variants: {
          q4_k_m: {
            url: `${R2_PUBLIC_BASE_URL}/models/${plus.filename}`,
            filename: plus.filename,
            quant: 'Q4_K_M',
            sizeBytes: plus.buf.length,
            sha256: plus.sha256,
            recommendedMinRamMb: 4096,
            targetTier: 'desktop_default',
          },
          q4_k_s: null,
          q3_k_m: null,
        },
      },
    },
  };

  await putObject(
    'manifest.json',
    Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
    'application/json',
    'public, max-age=60',
  );

  console.log(
    `[docker-seed-r2] Seeded bucket "${R2_BUCKET}" (seed=${seed.source}, models=${plus.source}) at ${R2_ENDPOINT}`,
  );

  if (process.argv.includes('--serve-ratelimit')) {
    // Signal readiness only after the chaos server is actually listening: the
    // compose healthcheck gates the Playwright probe on /tmp/seeded.
    await startRateLimitServer(9090);
    writeFileSync('/tmp/seeded', 'ok\n');
  }
}

main().catch((err) => {
  console.error('[docker-seed-r2] FAILED:', err);
  process.exit(1);
});
