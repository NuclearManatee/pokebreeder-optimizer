#!/usr/bin/env node
/**
 * B09a D7 · Dev-only pilot origin for manual Brain testing.
 *
 * Serves the LOCAL-TEST-LAB pilot manifest (both tiers -> the gitignored pilot
 * GGUF), the GGUF itself and the real RelateDB seed over loopback with Range,
 * CORS and CORP headers. The web app is pointed at it with `?r2=<origin>`;
 * production never references this origin and the weights are never uploaded.
 *
 * Usage: node infra/local-test-lab/pilot-dev-origin.mjs [--port 4174]
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FIXTURE = join(ROOT, 'infra', 'local-test-lab', 'fixtures', 'manifest.pilot.json');

const args = process.argv.slice(2);
const portFlag = args.indexOf('--port');
const PORT = Number(portFlag >= 0 ? args[portFlag + 1] : process.env.PORT ?? 4174);
if (!Number.isInteger(PORT) || PORT <= 0 || PORT >= 65536) {
  console.error('[pilot-dev-origin] Invalid port. Usage: node infra/local-test-lab/pilot-dev-origin.mjs --port 4174');
  process.exit(1);
}

function readPilotManifest() {
  return JSON.parse(readFileSync(FIXTURE, 'utf8'));
}

function pilotAssets(manifest) {
  const modelFilename = manifest.models.brain_plus.variants.q4_k_m.filename;
  const seedFilename = manifest.database.seed.filename;
  return {
    modelFilename,
    seedFilename,
    modelPath: join(ROOT, 'artifacts', 'models', modelFilename),
    seedPath: join(ROOT, 'artifacts', 'db', seedFilename),
  };
}

// The fixture is re-read on every request, so refreshing a hash after a new
// fine-tune never requires restarting this origin.
const initialManifest = readPilotManifest();
const initialAssets = pilotAssets(initialManifest);
if (!existsSync(initialAssets.modelPath) || !existsSync(initialAssets.seedPath)) {
  console.error('[pilot-dev-origin] Missing local artifacts (gitignored, never committed):');
  if (!existsSync(initialAssets.modelPath)) console.error(`  - ${initialAssets.modelPath}`);
  if (!existsSync(initialAssets.seedPath)) console.error(`  - ${initialAssets.seedPath}`);
  process.exit(1);
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Range, If-Range, If-None-Match, Cache-Control',
  'access-control-expose-headers': 'Content-Length, Content-Range, ETag, Accept-Ranges, Content-Type',
  'access-control-max-age': '600',
  'cross-origin-resource-policy': 'cross-origin',
};

function serveFile(req, res, filePath, contentType, etag) {
  const size = statSync(filePath).size;
  const headers = {
    ...CORS,
    'accept-ranges': 'bytes',
    etag,
    'content-type': contentType,
    'cache-control': 'public, max-age=60',
  };

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ...CORS, etag }).end();
    return;
  }

  if (req.method === 'HEAD') {
    res.writeHead(200, { ...headers, 'content-length': String(size) }).end();
    return;
  }

  const pipe = (stream, status, extra) => {
    stream.on('error', () => res.destroy());
    res.on('close', () => {
      if (!res.writableEnded) stream.destroy();
    });
    res.writeHead(status, { ...headers, ...extra });
    stream.pipe(res);
  };

  const range = req.headers.range;
  const match = range ? /bytes=(\d+)-(\d*)/.exec(range) : null;
  const ifRange = req.headers['if-range'];
  // Conditional ranges are advisory here: a changed validator falls back to a
  // full 200, which the client already treats as "restart from offset 0".
  if (match && (!ifRange || ifRange === etag)) {
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start >= size || end < start) {
      res.writeHead(416, { ...CORS, 'content-range': `bytes */${size}` }).end();
      return;
    }
    pipe(createReadStream(filePath, { start, end }), 206, {
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-length': String(end - start + 1),
    });
    return;
  }

  pipe(createReadStream(filePath), 200, { 'content-length': String(size) });
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS).end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, CORS).end();
    return;
  }

  // Re-read per request: a refreshed hash after a new fine-tune is picked up live.
  let manifest;
  try {
    manifest = readPilotManifest();
  } catch (err) {
    res.writeHead(500, CORS).end(`pilot manifest unreadable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const { modelFilename, seedFilename, modelPath, seedPath } = pilotAssets(manifest);

  if (url.pathname === '/manifest.json') {
    // Derive the origin from the request so `localhost` and `127.0.0.1` both
    // satisfy loadManifest's seed-origin pin.
    const origin = `http://${req.headers.host ?? `127.0.0.1:${PORT}`}`;
    const served = structuredClone(manifest);
    served.database.seed.url = `${origin}/db/${seedFilename}`;
    served.models.silly_brain.variants.q4_k_m.url = `${origin}/models/${modelFilename}`;
    served.models.brain_plus.variants.q4_k_m.url = `${origin}/models/${modelFilename}`;
    const body = Buffer.from(JSON.stringify(served, null, 2), 'utf8');
    res.writeHead(200, {
      ...CORS,
      'content-type': 'application/json',
      'content-length': String(body.length),
      'cache-control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (url.pathname === `/models/${modelFilename}`) {
    if (!existsSync(modelPath)) {
      res.writeHead(404, CORS).end();
      return;
    }
    serveFile(req, res, modelPath, 'application/octet-stream', '"pilot-gguf"');
    return;
  }

  if (url.pathname === `/db/${seedFilename}`) {
    if (!existsSync(seedPath)) {
      res.writeHead(404, CORS).end();
      return;
    }
    serveFile(req, res, seedPath, 'application/gzip', `"seed-${manifest.database.seed.sha256.slice(0, 12)}"`);
    return;
  }

  res.writeHead(404, CORS).end();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[pilot-dev-origin] Port ${PORT} is already in use. Stop the other process or pass --port <n>.`);
  } else {
    console.error('[pilot-dev-origin] Server error:', err);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : PORT;
  const modelMb = (statSync(initialAssets.modelPath).size / 1e6).toFixed(0);
  console.log(`[pilot-dev-origin] Pilot GGUF ready (${modelMb} MB, hash ${initialManifest.models.brain_plus.variants.q4_k_m.sha256.slice(0, 12)})`);
  console.log('[pilot-dev-origin] Re-reads the manifest fixture on every request.');
  console.log(`[pilot-dev-origin] Serving http://127.0.0.1:${boundPort}`);
  console.log('');
  console.log('  In another terminal:  npm run dev');
  console.log(`  Then open:            http://localhost:5173/?r2=http://127.0.0.1:${boundPort}`);
  console.log('  (add &safeguard=1 to exercise the Mobile Guard path)');
});
