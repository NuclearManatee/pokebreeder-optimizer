import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * B09a · Brain E2E on the LOCAL-TEST-LAB pilot substitute.
 *
 * The pilot GGUF is gitignored and is NEVER uploaded: a Range-capable loopback
 * server streams it from artifacts/models, while Playwright intercepts the
 * r2.test origin to serve manifest.pilot.json (model URLs rewritten to the
 * loopback server) and the real RelateDB seed from artifacts/db.
 */

const REPO_ROOT = process.cwd();
const PILOT_MANIFEST = join(REPO_ROOT, 'infra', 'local-test-lab', 'fixtures', 'manifest.pilot.json');
const PILOT_GGUF = join(REPO_ROOT, 'artifacts', 'models', 'pokebreeder-qwen3.5-0.8b-dsl-v1-799c85c7dbf5.q4_k_m.gguf');
const SEED_GZ = join(REPO_ROOT, 'artifacts', 'db', 'pokedex-seed-a736df6cb172.json.gz');
const R2_ORIGIN = 'https://r2.test/poke-breeder-test';

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Range, If-Range, If-None-Match, Cache-Control',
  'access-control-expose-headers': 'Content-Length, Content-Range, ETag, Accept-Ranges, Content-Type',
  'cross-origin-resource-policy': 'cross-origin',
};

interface ModelServer {
  origin: string;
  requestCount: number;
  close(): Promise<void>;
}

function startModelServer(): Promise<ModelServer> {
  const size = existsSync(PILOT_GGUF) ? statSync(PILOT_GGUF).size : 0;
  const state: ModelServer = {
    origin: '',
    requestCount: 0,
    close: async () => {},
  };

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    state.requestCount += 1;
    const headers: Record<string, string> = {
      ...CORS_HEADERS,
      'accept-ranges': 'bytes',
      etag: '"pilot-gguf"',
      'content-type': 'application/octet-stream',
    };

    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers).end();
      return;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...headers, 'content-length': String(size) }).end();
      return;
    }

    const range = req.headers.range;
    const match = range ? /bytes=(\d+)-(\d*)/.exec(range) : null;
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
      createReadStream(PILOT_GGUF, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, { ...headers, 'content-length': String(size) });
    createReadStream(PILOT_GGUF).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      state.origin = `http://127.0.0.1:${port}`;
      state.close = () => new Promise<void>((done) => server.close(() => done()));
      resolve(state);
    });
  });
}

interface RouteOptions {
  modelOrigin: string;
  /** Serve a drifted contract to exercise CONTRACT_VERSION_MISMATCH. */
  contractVersion?: string;
  /** Drop the manifest request to exercise R2_UNREACHABLE. */
  abortManifest?: boolean;
}

async function installR2Routes(page: Page, options: RouteOptions): Promise<void> {
  const seedEtag = '"pilot-seed"';

  await page.route(`${R2_ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }

    if (url.pathname.endsWith('/manifest.json')) {
      if (options.abortManifest) {
        await route.abort('failed');
        return;
      }
      const manifest = JSON.parse(readFileSync(PILOT_MANIFEST, 'utf8')) as Record<string, any>;
      if (options.contractVersion) manifest.contract_version = options.contractVersion;
      manifest.models.silly_brain.variants.q4_k_m.url = `${options.modelOrigin}/pilot.gguf`;
      manifest.models.brain_plus.variants.q4_k_m.url = `${options.modelOrigin}/pilot.gguf`;
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify(manifest),
      });
      return;
    }

    if (url.pathname.includes('/db/')) {
      const seed = readFileSync(SEED_GZ);
      const baseHeaders: Record<string, string> = {
        ...CORS_HEADERS,
        'accept-ranges': 'bytes',
        etag: seedEtag,
        'content-type': 'application/gzip',
      };
      if (method === 'HEAD') {
        await route.fulfill({ status: 200, headers: { ...baseHeaders, 'content-length': String(seed.length) } });
        return;
      }
      const range = request.headers()['range'];
      const match = range ? /bytes=(\d+)-(\d*)/.exec(range) : null;
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), seed.length - 1) : seed.length - 1;
        if (start >= seed.length || end < start) {
          await route.fulfill({ status: 416, headers: { ...baseHeaders, 'content-range': `bytes */${seed.length}` } });
          return;
        }
        await route.fulfill({
          status: 206,
          headers: {
            ...baseHeaders,
            'content-range': `bytes ${start}-${end}/${seed.length}`,
            'content-length': String(end - start + 1),
          },
          body: seed.subarray(start, end + 1),
        });
        return;
      }
      await route.fulfill({ status: 200, headers: { ...baseHeaders, 'content-length': String(seed.length) }, body: seed });
      return;
    }

    await route.continue();
  });
}

async function preparePage(page: Page, options?: Partial<RouteOptions>): Promise<ModelServer> {
  const modelServer = await startModelServer();
  await page.addInitScript((origin: string) => {
    (globalThis as { __POKEBREEDER_R2_URL__?: string }).__POKEBREEDER_R2_URL__ = origin;
  }, R2_ORIGIN);
  await installR2Routes(page, { modelOrigin: modelServer.origin, ...options });
  return modelServer;
}

async function bootEyes(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('hero-cta').click();
  await expect(page.getByText(/Full in Eyes \(\d+ ranked routes?\)/).first()).toBeVisible({ timeout: 120_000 });
}

async function openBrainCard(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'CPU-B Wise-Core', exact: true }).click();
  await expect(page.getByTestId('brain-activation')).toBeVisible();
}

async function bootBrain(page: Page): Promise<void> {
  await page.getByTestId('brain-boot').click();
  await expect(page.getByTestId('brain-status')).toHaveText('ONLINE', { timeout: 600_000 });
}

async function ask(page: Page, prompt: string): Promise<void> {
  const input = page.getByLabel(/Ask a Gen 9 breeding question/);
  await input.fill(prompt);
  await input.press('Control+Enter');
}

test.describe('B09a · Brain on the pilot GGUF (LOCAL-TEST-LAB)', () => {
  test.describe.configure({ mode: 'serial' });

  test('boots lazily, answers, abstains, handles [] and Abort', async ({ page }) => {
    test.skip(
      !existsSync(PILOT_GGUF) || !existsSync(SEED_GZ),
      'Pilot GGUF / seed are gitignored local artifacts (never tracked).'
    );
    test.setTimeout(1_800_000);
    const modelServer = await preparePage(page);

    try {
      await bootEyes(page);
      expect(modelServer.requestCount).toBe(0); // Brain stays lazy until CPU-B is engaged.

      await openBrainCard(page);
      await bootBrain(page);

      // Tier switch reuses the same pilot hash (purge notice then ONLINE).
      await page.getByTestId('brain-switch-silly').click();
      await expect(page.getByTestId('brain-status')).toHaveText('ONLINE', { timeout: 600_000 });
      await page.keyboard.press('Escape'); // close the Service Manual

      // Solved turn: prose arrives and Guided hydrates without touching settings.
      const settingsBefore = await page.evaluate(() => localStorage.getItem('pokebreeder_session_settings'));
      await ask(page, 'Teach Dragon Dance to Squirtle.');
      await expect(page.getByTestId('brain-chat')).toBeVisible();
      await expect(page.getByTestId('execution-trace-drawer')).toBeVisible({ timeout: 300_000 });
      const settingsAfter = await page.evaluate(() => localStorage.getItem('pokebreeder_session_settings'));
      expect(settingsAfter).toBe(settingsBefore);

      // Abstain: instant static card, zero Cypher.
      await ask(page, 'What are Garchomp base stats?');
      await expect(page.getByTestId('brain-abstain-card')).toBeVisible({ timeout: 300_000 });
      await expect(page.getByTestId('trace-cypher')).toHaveText('(none)');

      // Empty [] honesty (no relaxation).
      await ask(page, 'Can I get Dragon Dance onto Gengar?');
      await expect(page.getByText('[] NO ROUTE FOUND')).toBeVisible({ timeout: 300_000 });

      // Abort mid-stream returns control to the terminal.
      await ask(page, 'Give me the full evolution path from Charmander to Charizard with items.');
      await page.getByRole('button', { name: '[ STOP ]' }).click();
      await expect(page.getByRole('button', { name: '[ STOP ]' })).toBeDisabled({ timeout: 60_000 });
      const streaming = page.getByTestId('brain-streaming');
      if ((await streaming.count()) > 0) {
        await expect(streaming).toHaveAttribute('data-streaming', 'false');
      }
    } finally {
      await modelServer.close();
    }
  });

  test('SAFE_GUARD keeps Eyes playable and blocks auto-download', async ({ page }) => {
    const modelServer = await preparePage(page);
    try {
      await page.goto('/?safeguard=1');
      await bootEyes(page);
      await openBrainCard(page);
      await page.getByTestId('brain-boot').click();

      await expect(page.getByTestId('brain-mobile-guard')).toBeVisible();
      await expect(page.getByTestId('mobile-guard-stay')).toBeVisible();
      expect(modelServer.requestCount).toBe(0);
    } finally {
      await modelServer.close();
    }
  });

  test('CONTRACT_VERSION_MISMATCH renders a typed error card', async ({ page }) => {
    const modelServer = await preparePage(page, { contractVersion: 'dsl-v1-000000000000' });
    try {
      await page.goto('/');
      await openBrainCard(page);
      await page.getByTestId('brain-boot').click();
      await expect(page.getByTestId('brain-error-card')).toContainText('CONTRACT_VERSION_MISMATCH');
    } finally {
      await modelServer.close();
    }
  });

  test('R2_UNREACHABLE renders a typed error card', async ({ page }) => {
    const modelServer = await preparePage(page, { abortManifest: true });
    try {
      await page.goto('/');
      await openBrainCard(page);
      await page.getByTestId('brain-boot').click();
      await expect(page.getByTestId('brain-error-card')).toContainText('R2_UNREACHABLE');
    } finally {
      await modelServer.close();
    }
  });
});
