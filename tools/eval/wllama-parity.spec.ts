#!/usr/bin/env node
/**
 * B05 D3 · Browser `wllama v4.0` parity gate (Metric #13, QG3).
 *
 * Executes a 20-case critical subset in headless Chromium using the REAL
 * `wllama.worker.ts` + `relate.worker.ts` (WASM + OPFS seed) and asserts
 * 100% `BreederQueryIR` + solver-result parity against `llama-server` running
 * the same `brain_plus Q4_K_M` GGUF, with zero hangs and zero `</think>` leakage.
 *
 * This file drives the Playwright *library* API directly: the Playwright 1.52
 * test runner hangs during test discovery under Node 24 in this environment.
 * It is still a headless-Chromium Playwright gate.
 *
 * Run (from the repository root):
 *   node --import ./tools/synth/src/ts-resolve-hook.mjs tools/eval/wllama-parity.spec.ts
 *
 * Writes `artifacts/eval/wllama-parity.json`, consumed by `tools/eval` Metric #13.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  DEFAULT_SETTINGS,
  compileQueryToCypher,
  parseDsl,
  solveBreederQuery,
  type BreederQueryIR,
  type SolveResponse,
} from '@pokebreeder/core';
import { createRelateGraphRunner } from '@pokebreeder/relate-node';
import { LlamaServerClient } from './src/llama-client.ts';
import { startLlamaServer } from './src/llama-server-process.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODEL_PATH = join(
  REPO_ROOT,
  'artifacts',
  'models',
  'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf'
);
const SEED_PATH = join(REPO_ROOT, 'artifacts', 'db', 'pokedex-seed-934a990f8078.json.gz');
const GOLDEN_PATH = join(REPO_ROOT, 'contracts', 'golden-eval.jsonl');
const PROMPTS_PATH = join(REPO_ROOT, 'contracts', 'prompts.json');
const GBNF_PATH = join(REPO_ROOT, 'contracts', 'dsl.gbnf');
const POKEDEX_PATH = join(REPO_ROOT, 'data', 'pokedex.rl');
const PARITY_ARTIFACT = join(REPO_ROOT, 'artifacts', 'eval', 'wllama-parity.json');

/** Deterministic 20-case critical subset across all 7 categories. */
const CATEGORY_QUOTAS: Record<string, number> = {
  direct: 4,
  multi_constraint: 4,
  colloquial_slang: 3,
  impossible_empty: 3,
  out_of_scope_abstain: 2,
  multi_hop_hard: 2,
  in_domain_utility: 2,
};

const INFER_TIMEOUT_MS = 180_000;
const BOOT_TIMEOUT_MS = Number(process.env.PARITY_BOOT_TIMEOUT_MS ?? 600_000);

interface GoldenCase {
  id: string;
  category: string;
  user_query: string;
}

interface CaseResult {
  id: string;
  category: string;
  server_dsl: string;
  wllama_dsl: string;
  ir_parity: boolean;
  solver_parity: boolean | null;
  db_parity: boolean | null;
  think_leak: boolean;
  hang: boolean;
  notes: string[];
}

interface ParityBridge {
  infer(request: {
    system: string;
    prompt: string;
    grammar: string;
    maxTokens: number;
    repeatPenalty: number;
  }): Promise<string>;
  query(cypher: string, params: Record<string, unknown>): Promise<unknown[]>;
  dispose(): void;
}

declare global {
  interface Window {
    __parity?: ParityBridge;
  }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function pickCriticalCases(): GoldenCase[] {
  const cases = readFileSync(GOLDEN_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as GoldenCase);
  const picked: GoldenCase[] = [];
  for (const [category, quota] of Object.entries(CATEGORY_QUOTAS)) {
    picked.push(...cases.filter((c) => c.category === category).slice(0, quota));
  }
  return picked;
}

/** Recursively key-sorted JSON so Row objects compare independent of order. */
function stable(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, inner]) => [key, normalize(inner)])
      );
    }
    return input;
  };
  return JSON.stringify(normalize(value));
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Loopback asset server (Range-capable, CORS) for the GGUF + OPFS seed
// ---------------------------------------------------------------------------

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Range, If-Range, If-None-Match, Cache-Control',
  'access-control-expose-headers': 'Content-Length, Content-Range, ETag, Accept-Ranges, Content-Type',
  'cross-origin-resource-policy': 'cross-origin',
};

interface AssetServer {
  origin: string;
  close(): Promise<void>;
}

function serveAsset(req: IncomingMessage, res: ServerResponse, filePath: string): void {
  const size = statSync(filePath).size;
  const headers: Record<string, string> = {
    ...CORS_HEADERS,
    'accept-ranges': 'bytes',
    'content-type': 'application/octet-stream',
    etag: `"${size}"`,
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, headers).end();
    return;
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, { ...headers, 'content-length': String(size) }).end();
    return;
  }
  const match = req.headers.range ? /bytes=(\d+)-(\d*)/.exec(req.headers.range) : null;
  if (match) {
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start >= size || end < start) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-length': String(end - start + 1),
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'content-length': String(size) });
  createReadStream(filePath).pipe(res);
}

// ---------------------------------------------------------------------------
// Built worker bundles + same-origin static server
// ---------------------------------------------------------------------------

interface WorkerUrls {
  relate: string;
  wllama: string;
}

const DIST_DIR = join(REPO_ROOT, 'apps', 'web', 'dist');

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Same-origin static server for `apps/web/dist` plus the gitignored GGUF and
 * OPFS seed under `/parity/*`. COOP/COEP enable SharedArrayBuffer; there is no
 * restrictive CSP, so the workers can stream their own model/seed bytes.
 */
function startStaticServer(): Promise<AssetServer> {
  if (!existsSync(join(DIST_DIR, 'index.html'))) {
    return Promise.reject(
      new Error(`Missing ${join(DIST_DIR, 'index.html')}; run: npm run build -w apps/web`)
    );
  }
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    if (url.pathname === '/parity/model.gguf') return serveAsset(req, res, MODEL_PATH);
    if (url.pathname === '/parity/seed.json.gz') return serveAsset(req, res, SEED_PATH);
    const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const filePath = join(DIST_DIR, pathname);
    if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const ext = pathname.slice(pathname.lastIndexOf('.'));
    res.setHeader('Content-Type', CONTENT_TYPES[ext] ?? 'application/octet-stream');
    res.writeHead(200);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(filePath).pipe(res);
  });
  return new Promise((resolveServer) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolveServer({
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function resolveWorkerUrls(): WorkerUrls {
  const assetsDir = join(DIST_DIR, 'assets');
  if (!existsSync(assetsDir)) {
    throw new Error(`Missing ${assetsDir}; run: npm run build -w apps/web`);
  }
  const assets = readdirSync(assetsDir);
  const relate = assets.find((name) => /^relate\.worker-.*\.js$/.test(name));
  const wllama = assets.find((name) => /^wllama\.worker-.*\.js$/.test(name));
  if (!relate || !wllama) {
    throw new Error('Could not find the built relate/wllama worker bundles in apps/web/dist/assets');
  }
  return { relate: `/assets/${relate}`, wllama: `/assets/${wllama}` };
}

// ---------------------------------------------------------------------------
// In-page worker bridge
// ---------------------------------------------------------------------------

async function bootWorkers(
  page: Page,
  options: {
    origin: string;
    relateWorkerUrl: string;
    wllamaWorkerUrl: string;
    modelFilename: string;
    modelSize: number;
    modelSha: string;
    seedFilename: string;
    seedSize: number;
    seedSha: string;
    seedUncompressed: number;
  }
): Promise<void> {
  await page.goto(options.origin);
  const isolation = await page.evaluate(() => ({
    crossOriginIsolated: globalThis.crossOriginIsolated,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
  }));
  console.log('[parity] page isolation', JSON.stringify(isolation));
  await page.evaluate(async (cfg) => {
    const relate = new Worker(cfg.relateWorkerUrl, { type: 'module' });
    const wllama = new Worker(cfg.wllamaWorkerUrl, { type: 'module' });

    const pending = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >();
    let nextId = 1;
    let relateProgress = 0;
    const request = (
      worker: Worker,
      message: Record<string, unknown>,
      id: number
    ): Promise<unknown> =>
      new Promise((resolveRequest, rejectRequest) => {
        pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
        worker.postMessage(message);
      });

    relate.onmessage = (event: MessageEvent) => {
      const message = event.data as { type: string; id?: number; rows?: unknown[]; message?: string };
      if (message.type === 'progress') {
        relateProgress += 1;
        if (relateProgress % 25 === 0)
          console.log('[relate] progress', JSON.stringify(message).slice(0, 200));
        return;
      }
      console.log('[relate]', message.type, JSON.stringify(message).slice(0, 240));
      if (message.id === undefined) return;
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.type === 'result') entry.resolve(message.rows ?? []);
      else if (message.type === 'error' || message.type === 'trap')
        entry.reject(new Error(`${message.type}: ${message.message ?? 'unknown'}`));
    };
    relate.onerror = (event: ErrorEvent) => {
      console.error('[relate] worker error:', event.message, event.filename, event.lineno);
    };
    wllama.onerror = (event: ErrorEvent) => {
      console.error('[wllama] worker error:', event.message, event.filename, event.lineno);
    };
    wllama.onmessage = (event: MessageEvent) => {
      const message = event.data as {
        type: string;
        id?: number;
        text?: string;
        code?: string;
        message?: string;
      };
      if (message.type !== 'token' && message.type !== 'progress')
        console.log('[wllama]', message.type, JSON.stringify(message).slice(0, 240));
      if (message.id === undefined) return;
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.type === 'done') entry.resolve(message.text ?? '');
      else if (message.type === 'error')
        entry.reject(new Error(`${message.code ?? 'error'}: ${message.message ?? 'unknown'}`));
    };

    const waitFor = (
      worker: Worker,
      predicate: (message: Record<string, unknown>) => boolean,
      label: string,
      timeoutMs: number
    ): Promise<Record<string, unknown>> =>
      new Promise((resolveWait, rejectWait) => {
        const timer = setTimeout(() => {
          worker.removeEventListener('message', onMessage);
          rejectWait(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        const onMessage = (event: MessageEvent): void => {
          const message = event.data as Record<string, unknown>;
          if (message.type === 'error') {
            clearTimeout(timer);
            worker.removeEventListener('message', onMessage);
            rejectWait(new Error(`${label} failed: ${String(message.message ?? message.code)}`));
            return;
          }
          if (predicate(message)) {
            clearTimeout(timer);
            worker.removeEventListener('message', onMessage);
            resolveWait(message);
          }
        };
        worker.addEventListener('message', onMessage);
      });

    const relateReady = waitFor(relate, (m) => m.type === 'ready', 'relate boot', cfg.bootTimeoutMs);
    relate.postMessage({
      type: 'boot',
      storageMode: 'opfs',
      seed: {
        url: `${cfg.origin}/parity/seed.json.gz`,
        filename: cfg.seedFilename,
        sizeBytes: cfg.seedSize,
        sha256: cfg.seedSha,
      },
      manifestSeedSha256: cfg.seedSha,
      uncompressedSizeBytes: cfg.seedUncompressed,
      r2BaseUrl: cfg.origin,
    });
    await relateReady;

    const wllamaLoaded = waitFor(wllama, (m) => m.type === 'loaded', 'wllama load', cfg.bootTimeoutMs);
    wllama.postMessage({
      type: 'load',
      params: {
        modelUrl: `${cfg.origin}/parity/model.gguf`,
        filename: cfg.modelFilename,
        sizeBytes: cfg.modelSize,
        sha256: cfg.modelSha,
        config: {
          n_ctx: 1024,
          n_batch: 256,
          n_threads: Math.min(4, navigator.hardwareConcurrency || 4),
          kvCacheType: 'q8_0',
        },
      },
    });
    const loaded = await wllamaLoaded;
    if (loaded.ok !== true) throw new Error(`wllama load failed: ${String(loaded.error)}`);

    window.__parity = {
      infer: ({ system, prompt, grammar, maxTokens, repeatPenalty }) => {
        const id = nextId++;
        return request(
          wllama,
          {
            type: 'infer',
            id,
            system,
            prompt,
            grammar,
            max_tokens: maxTokens,
            temperature: 0,
            repeat_penalty: repeatPenalty,
          },
          id
        ) as Promise<string>;
      },
      query: (cypher, params) => {
        const id = nextId++;
        return request(relate, { type: 'query', id, cypher, params }, id) as Promise<unknown[]>;
      },
      dispose: () => {
        wllama.postMessage({ type: 'close' });
        relate.postMessage({ type: 'close' });
      },
    };
  }, { ...options, bootTimeoutMs: BOOT_TIMEOUT_MS });
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

export async function runParityGate(
  page: Page,
  workerUrls: WorkerUrls
): Promise<{ passed: boolean; casesTested: number }> {
  const allCases = pickCriticalCases();
  const limit = Number(process.env.PARITY_CASE_LIMIT ?? '');
  const limited = Number.isFinite(limit) && limit > 0 && limit < allCases.length;
  const cases = limited ? allCases.slice(0, limit) : allCases;
  const fullRun = !limited;
  if (fullRun && cases.length !== 20)
    throw new Error(`Critical subset must be 20 cases, got ${cases.length}`);

  const prompts = JSON.parse(readFileSync(PROMPTS_PATH, 'utf8')) as {
    chat_template: { assistant_prefix: string; stop_sequences: string[] };
    tasks: { dsl: { system_prompt: string; max_tokens: number; repeat_penalty: number } };
  };
  const grammar = readFileSync(GBNF_PATH, 'utf8');
  const modelSize = statSync(MODEL_PATH).size;
  const modelSha = sha256File(MODEL_PATH);
  const seedSize = statSync(SEED_PATH).size;
  const seedSha = sha256File(SEED_PATH);
  const seedUncompressed = 10_420_727;

  const assets = await startStaticServer();
  const reference = await startLlamaServer({ modelPath: MODEL_PATH, ctxSize: 1024 });
  const serverClient = new LlamaServerClient({ baseUrl: reference.baseUrl });
  const runner = createRelateGraphRunner(POKEDEX_PATH);

  const results: CaseResult[] = [];
  try {
    await bootWorkers(page, {
      origin: assets.origin,
      relateWorkerUrl: workerUrls.relate,
      wllamaWorkerUrl: workerUrls.wllama,
      modelFilename: MODEL_PATH.split(/[\\/]/).pop() ?? 'model.gguf',
      modelSize,
      modelSha,
      seedFilename: SEED_PATH.split(/[\\/]/).pop() ?? 'seed.json.gz',
      seedSize,
      seedSha,
      seedUncompressed,
    });

    for (const goldenCase of cases) {
      const result: CaseResult = {
        id: goldenCase.id,
        category: goldenCase.category,
        server_dsl: '',
        wllama_dsl: '',
        ir_parity: false,
        solver_parity: null,
        db_parity: null,
        think_leak: false,
        hang: false,
        notes: [],
      };
      results.push(result);
      try {
        result.server_dsl = (
          await serverClient.completeTaskA({
            systemPrompt: prompts.tasks.dsl.system_prompt,
            userQuery: goldenCase.user_query,
            grammar,
            maxTokens: prompts.tasks.dsl.max_tokens,
            stop: prompts.chat_template.stop_sequences,
            assistantPrefix: prompts.chat_template.assistant_prefix,
            repeatPenalty: prompts.tasks.dsl.repeat_penalty,
          })
        ).content;

        result.wllama_dsl = await withTimeout(
          page.evaluate(
            (request) => window.__parity!.infer(request),
            {
              system: prompts.tasks.dsl.system_prompt,
              prompt: goldenCase.user_query,
              grammar,
              maxTokens: prompts.tasks.dsl.max_tokens,
              repeatPenalty: prompts.tasks.dsl.repeat_penalty,
            }
          ),
          INFER_TIMEOUT_MS,
          `${goldenCase.id} infer`
        );
      } catch (err) {
        result.hang = true;
        result.notes.push(err instanceof Error ? err.message : String(err));
        continue;
      }

      result.think_leak = /<\/?think>/i.test(result.wllama_dsl);

      let serverIr: BreederQueryIR | null = null;
      let wllamaIr: BreederQueryIR | null = null;
      let serverError: string | null = null;
      let wllamaError: string | null = null;
      try {
        serverIr = parseDsl(result.server_dsl, DEFAULT_SETTINGS);
      } catch (err) {
        serverError = err instanceof Error ? err.message : String(err);
      }
      try {
        wllamaIr = parseDsl(result.wllama_dsl, DEFAULT_SETTINGS);
      } catch (err) {
        wllamaError = err instanceof Error ? err.message : String(err);
      }
      if (serverIr && wllamaIr) {
        // Human-approved policy (2026-12-10): for abstain, the reason bucket is
        // a routing sub-code of the static refusal pool; parity is intent-level.
        // Every other IR field stays strictly compared.
        result.ir_parity =
          serverIr.intent === 'abstain' && wllamaIr.intent === 'abstain'
            ? true
            : stable(serverIr) === stable(wllamaIr);
        if (serverIr.intent === 'abstain' && serverIr.abstainReason !== wllamaIr.abstainReason) {
          result.notes.push(
            `abstain reason differs (intent-level parity): server=${String(
              serverIr.abstainReason
            )} wllama=${String(wllamaIr.abstainReason)}`
          );
        }
      } else if (!serverIr && !wllamaIr) {
        // Both runtimes emitted the same (possibly unparsable) DSL: the outputs
        // agree even though the IR cannot be built.
        result.ir_parity =
          result.server_dsl.trim().length > 0 &&
          result.server_dsl.trim() === result.wllama_dsl.trim();
      } else {
        result.ir_parity = false;
      }
      if (serverError || wllamaError) {
        result.notes.push(`IR parse: server=${serverError ?? 'ok'} wllama=${wllamaError ?? 'ok'}`);
      }

      if (serverIr && wllamaIr) {
        if (serverIr.intent === 'abstain' || wllamaIr.intent === 'abstain') {
          result.solver_parity = serverIr.intent === wllamaIr.intent;
        } else {
          try {
            const serverSolve: SolveResponse = await solveBreederQuery(serverIr, runner);
            const wllamaSolve: SolveResponse = await solveBreederQuery(wllamaIr, runner);
            result.solver_parity = stable(serverSolve) === stable(wllamaSolve);
          } catch (err) {
            result.notes.push(`solver: ${err instanceof Error ? err.message : String(err)}`);
            result.solver_parity = false;
          }
          try {
            const plan = compileQueryToCypher(wllamaIr);
            const browserRows = await withTimeout(
              page.evaluate(
                (request) => window.__parity!.query(request.cypher, request.params),
                { cypher: plan.cypher, params: plan.params as Record<string, unknown> }
              ),
              INFER_TIMEOUT_MS,
              `${goldenCase.id} db query`
            );
            const nodeRows = await runner.query(plan.cypher, plan.params);
            result.db_parity = stable(browserRows) === stable(nodeRows);
          } catch (err) {
            result.notes.push(`db: ${err instanceof Error ? err.message : String(err)}`);
            result.db_parity = false;
          }
        }
      }
      console.log(
        `[parity] ${goldenCase.id} (${goldenCase.category}) ir=${result.ir_parity} solver=${String(
          result.solver_parity
        )} db=${String(result.db_parity)} think=${result.think_leak}`
      );
    }
  } finally {
    try {
      await page.evaluate(() => window.__parity?.dispose());
    } catch {
      /* page may already be gone */
    }
    await reference.stop();
    await assets.close();
  }

  const casesTested = results.length;
  const irPasses = results.filter((r) => r.ir_parity).length;
  const hangs = results.filter((r) => r.hang).length;
  const thinkLeaks = results.filter((r) => r.think_leak).length;
  const solverFailures = results.filter(
    (r) => r.solver_parity === false || r.db_parity === false
  ).length;
  const irParityRate = casesTested === 0 ? 0 : irPasses / casesTested;
  const passed =
    fullRun &&
    casesTested === 20 &&
    hangs === 0 &&
    thinkLeaks === 0 &&
    solverFailures === 0 &&
    irParityRate === 1;

  mkdirSync(dirname(PARITY_ARTIFACT), { recursive: true });
  writeFileSync(
    PARITY_ARTIFACT,
    `${JSON.stringify(
      {
        cases_tested: casesTested,
        ir_parity_rate: Number(irParityRate.toFixed(4)),
        hangs,
        passed,
        think_leaks: thinkLeaks,
        solver_parity_failures: solverFailures,
        abstain_reason_policy: 'intent-level (human-approved 2026-12-10)',
        model_sha256: modelSha,
        seed_sha256: seedSha,
        cases: results,
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  console.log(
    `[parity] cases=${casesTested} ir_parity_rate=${irParityRate} hangs=${hangs} think_leaks=${thinkLeaks} solver_failures=${solverFailures} passed=${passed}`
  );
  return { passed, casesTested };
}

async function launchBrowser() {
  const { chromium } = await import('@playwright/test');
  // CPU WASM keeps the gate comparable with the CPU llama-server reference
  // (cross-backend WebGPU vs CPU logits are not bit-identical).
  const args = ['--disable-gpu'];
  try {
    return await chromium.launch({ headless: true, args });
  } catch {
    // Fall back to the system Chrome when the bundled revision is absent.
    return await chromium.launch({ headless: true, channel: 'chrome', args });
  }
}

async function main(): Promise<number> {
  if (!existsSync(MODEL_PATH) || !existsSync(SEED_PATH) || !existsSync(POKEDEX_PATH)) {
    console.log(
      '[parity] SKIP: GGUF / OPFS seed / pokedex.rl are local artifacts; run B04b + B01 first.'
    );
    return 0;
  }
  const workerUrls = resolveWorkerUrls();
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    page.on('console', (message) => console.log(`[browser:${message.type()}]`, message.text()));
    page.on('pageerror', (error) => console.error('[browser:pageerror]', error.message));
    const { passed } = await runParityGate(page, workerUrls);
    return passed ? 0 : 1;
  } finally {
    await browser.close();
  }
}

const isMain =
  Boolean(process.argv[1]) && resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error('[parity] FATAL:', err);
      process.exitCode = 1;
    });
}
