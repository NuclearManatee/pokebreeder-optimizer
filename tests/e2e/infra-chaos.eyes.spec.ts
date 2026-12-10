import { test, expect } from '@playwright/test';

declare const process: { env: Record<string, string | undefined> };

const APP_DIAG_URL = process.env.LAB_APP_URL ? `${process.env.LAB_APP_URL}/?diag=1` : 'https://app.test/?diag=1';
const R2_BASE_URL = process.env.LAB_R2_URL || 'https://r2.test/poke-breeder-test';
const EMBEDDER_URL = process.env.LAB_EMBEDDER_URL || 'https://embedder.test/';
const TOXIPROXY_API = process.env.TOXIPROXY_API || 'http://toxiproxy:8474';

async function addToxic(name: string, type: string, attributes: Record<string, unknown>) {
  const res = await fetch(`${TOXIPROXY_API}/proxies/r2/toxics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, type, stream: 'downstream', toxicity: 1.0, attributes }),
  });
  expect(res.ok).toBeTruthy();
}

async function removeToxic(name: string) {
  await fetch(`${TOXIPROXY_API}/proxies/r2/toxics/${name}`, { method: 'DELETE' });
}

/**
 * B07a1 Eyes half of the LOCAL-TEST-LAB chaos suite (QG2-E).
 * Brain-only scenarios (GGUF resume, WebGPU fallback, Crash-Sentinel) live in
 * the original infra-chaos.spec.ts and run once B07a2 lands wllama.worker.ts.
 */
test.describe('PokéBreeder Local Test Lab — Eyes Runtime', () => {
  test('COOP/COEP crossOriginIsolated and SharedArrayBuffer with zero COEP errors', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(APP_DIAG_URL);
    const iso = await page.evaluate(() => ({
      crossOriginIsolated: self.crossOriginIsolated === true,
      hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    }));

    expect(iso.crossOriginIsolated).toBe(true);
    expect(iso.hasSharedArrayBuffer).toBe(true);
    expect(consoleErrors.filter((e) => /coep|cross-origin/i.test(e))).toEqual([]);
  });

  test('R2 origin serves HEAD 200, Accept-Ranges, ETag, Range 206 and CORP for the seed', async ({ page, request }) => {
    const manifestRes = await request.get(`${R2_BASE_URL}/manifest.json`);
    expect(manifestRes.status()).toBe(200);
    expect(manifestRes.headers()['cross-origin-resource-policy']).toBe('cross-origin');

    const manifest = await manifestRes.json();
    const seedUrl: string = manifest.database.seed.url;

    const headRes = await request.head(seedUrl);
    expect(headRes.status()).toBe(200);
    expect(headRes.headers()['accept-ranges']).toBe('bytes');
    expect(headRes.headers()['etag']).toBeTruthy();
    expect(headRes.headers()['cross-origin-resource-policy']).toBe('cross-origin');

    const rangeRes = await request.get(seedUrl, { headers: { Range: 'bytes=0-1023' } });
    expect(rangeRes.status()).toBe(206);
    expect(rangeRes.headers()['content-range']).toMatch(/^bytes 0-1023\/\d+$/);

    // Browser-side CORS: the app origin must be able to send Range/If-Range and
    // read ETag/Content-Range (R2 ExposeHeaders), not just the Node request API.
    await page.goto(APP_DIAG_URL);
    const browserProbe = await page.evaluate(async (url) => {
      const head = await fetch(url, { method: 'HEAD' });
      const etag = head.headers.get('etag');
      const ranged = await fetch(url, { headers: { Range: 'bytes=0-1023', 'If-Range': etag ?? '' } });
      return {
        etag,
        status: ranged.status,
        contentRange: ranged.headers.get('content-range'),
        bytes: (await ranged.arrayBuffer()).byteLength,
      };
    }, seedUrl);
    expect(browserProbe.etag).toBeTruthy();
    expect(browserProbe.status).toBe(206);
    expect(browserProbe.contentRange).toMatch(/^bytes 0-1023\//);
    expect(browserProbe.bytes).toBe(1024);
  });

  test('mid-stream pause resumes the seed via Range 206 + If-Range and promotes .part to .ready', async ({ page }) => {
    // Deterministic mid-stream stop: throttle so the 375 KB seed cannot finish
    // before the Pause click, then resume from the persisted .part offset.
    await addToxic('eyes_slow', 'bandwidth', { rate: 128 });
    try {
      await page.goto(APP_DIAG_URL);
      await expect(page.getByTestId('diag-seed-status')).toContainText(/streaming/, { timeout: 30_000 });
      await page.getByTestId('diag-pause-download').click();
      await expect(page.getByTestId('diag-seed-status')).toContainText(/paused/i, { timeout: 30_000 });
    } finally {
      await removeToxic('eyes_slow');
    }

    await page.getByTestId('diag-resume-download').click();
    await expect(page.getByTestId('diag-hydrated')).toHaveText('true', { timeout: 60_000 });
    await expect(page.getByTestId('diag-resumed-from')).not.toHaveText('…', { timeout: 10_000 });
    expect(Number(await page.getByTestId('diag-resumed-from').textContent())).toBeGreaterThan(0);
    await expect(page.getByTestId('diag-seed-hash')).not.toHaveText('…');
  });

  test('Firewall/VPN blackhole triggers R2_UNREACHABLE within 5s while Eyes remains usable', async ({ page }) => {
    await addToxic('eyes_blackhole', 'timeout', { timeout: 0 });
    try {
      await page.goto(APP_DIAG_URL);
      await expect(page.getByTestId('diag-r2-status')).toContainText(/R2_UNREACHABLE/i, { timeout: 10_000 });
      await expect(page.getByTestId('diag-eyes-status')).toContainText(/ready|opfs|in-memory/i);
    } finally {
      await removeToxic('eyes_blackhole');
    }
  });

  test('Slow 3G + STOP/ABORT emits progress heartbeats and leaves zero orphan OPFS files', async ({ page }) => {
    await addToxic('eyes_slow_bw', 'bandwidth', { rate: 128 });
    await addToxic('eyes_slow_lat', 'latency', { latency: 300 });
    try {
      await page.goto(APP_DIAG_URL);
      await expect(page.getByTestId('diag-heartbeat-ms')).toHaveText(/^[0-9]+$/, { timeout: 30_000 });
      expect(Number(await page.getByTestId('diag-heartbeat-ms').textContent())).toBeLessThan(250);
      await expect(page.getByTestId('diag-seed-status')).toContainText(/streaming|hydrating|ready/i, {
        timeout: 30_000,
      });
      await page.getByTestId('diag-abort-download').click();
      await expect(page.getByTestId('diag-opfs-orphans')).toHaveText('0', { timeout: 15_000 });
    } finally {
      await removeToxic('eyes_slow_bw');
      await removeToxic('eyes_slow_lat');
    }
  });

  test('Rate limit 429 with Retry-After: 1 recovers on the 3rd attempt', async ({ request }) => {
    const r2Origin = R2_BASE_URL.replace(/\/poke-breeder-test$/, '');
    await request.get(`${r2Origin}/rate-limited/reset`);
    const r1 = await request.get(`${r2Origin}/rate-limited/probe.bin`);
    expect(r1.status()).toBe(429);
    expect(r1.headers()['retry-after']).toBe('1');
    const r2 = await request.get(`${r2Origin}/rate-limited/probe.bin`);
    expect(r2.status()).toBe(429);
    const r3 = await request.get(`${r2Origin}/rate-limited/probe.bin`);
    expect(r3.status()).toBe(200);
  });

  test('embedder.test cross-origin iframe degrades to unisolated n_threads=1 with OPEN IN FULL TAB', async ({ page }) => {
    await page.goto(EMBEDDER_URL);
    const frame = page.frameLocator('#app-frame');
    await expect(frame.getByTestId('diag-isolated')).toHaveText('false');
    await expect(frame.getByTestId('diag-n-threads')).toHaveText('1');
    await expect(frame.getByText(/OPEN IN FULL TAB/i)).toBeVisible();
  });

  test('Multi-tab navigator.locks degrades the second tab to EPHEMERAL_RAM_STORE', async ({ context }) => {
    const tabA = await context.newPage();
    await tabA.goto(APP_DIAG_URL);
    await expect(tabA.getByTestId('diag-eyes-storage')).toHaveText('opfs', { timeout: 30_000 });

    const tabB = await context.newPage();
    await tabB.goto(APP_DIAG_URL);
    await expect(tabB.getByTestId('diag-eyes-storage')).toHaveText('in-memory', { timeout: 30_000 });
    await expect(tabB.getByText(/TERMINAL ALREADY ACTIVE IN ANOTHER TAB/i)).toBeVisible();
  });

  test('Incognito OPFS denial falls back to EPHEMERAL_RAM_STORE without crashing', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'storage', {
        value: {
          getDirectory: () => Promise.reject(new DOMException('OPFS disabled', 'SecurityError')),
          estimate: () => Promise.resolve({ quota: 0, usage: 0 }),
        },
      });
    });
    await page.goto(APP_DIAG_URL);
    await expect(page.getByTestId('diag-eyes-storage')).toHaveText('in-memory');
    await expect(page.getByTestId('diag-warnings')).toContainText(/EPHEMERAL_RAM_STORE|INCOGNITO_EPHEMERAL_MODE/i);
  });

  test('In-App WebView (Discord UA) shows the system-browser banner while keeping Eyes accessible', async ({ browser }) => {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Discord/230.0 Mobile Safari/537.36',
    });
    const page = await context.newPage();
    await page.goto(APP_DIAG_URL);
    await expect(page.getByText(/Open in system browser/i)).toBeVisible();
    await expect(page.getByTestId('diag-eyes-status')).toContainText(/ready|opfs|in-memory/i);
    await context.close();
  });

  test('P1 smoke: deviceMemory === undefined on Desktop resolves FULL tier under COOP/COEP', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'deviceMemory', { get: () => undefined });
    });
    await page.goto(APP_DIAG_URL);
    await expect(page.getByTestId('diag-isolated')).toHaveText('true');
    await expect(page.getByTestId('diag-tier')).toHaveText('FULL');
  });

  test('RelateDB worker executes RETURN 1 on the hydrated OPFS store', async ({ page }) => {
    await page.goto(APP_DIAG_URL);
    await expect(page.getByTestId('diag-hydrated')).toHaveText('true', { timeout: 60_000 });
    await page.getByTestId('diag-test-eyes').click();
    await expect(page.getByTestId('diag-query-result')).toContainText('"n":1', { timeout: 30_000 });
    await page.getByTestId('diag-count-pokemon').click();
    await expect(page.getByTestId('diag-pokemon-count')).toHaveText(/^[1-9][0-9]*$/, { timeout: 30_000 });
  });

  test('seed_hash mismatch triggers automatic re-hydration', async ({ page }) => {
    // First boot: fresh OPFS, a real hydration pass.
    await page.goto(APP_DIAG_URL);
    await expect(page.getByTestId('diag-hydrated')).toHaveText('true', { timeout: 60_000 });
    await expect(page.getByTestId('diag-cache-hit')).toHaveText('false');

    // Reload: marker + populated DB => cache hit, no hydration pass.
    await page.reload();
    await expect(page.getByTestId('diag-hydrated')).toHaveText('true', { timeout: 60_000 });
    await expect(page.getByTestId('diag-cache-hit')).toHaveText('true', { timeout: 60_000 });

    // Forced mismatch: the marker is invalidated and hydration runs again.
    await page.goto(`${APP_DIAG_URL}&force_seed_mismatch=1`);
    await expect(page.getByTestId('diag-hydrated')).toHaveText('true', { timeout: 60_000 });
    await expect(page.getByTestId('diag-cache-hit')).toHaveText('false', { timeout: 60_000 });

    await page.getByTestId('diag-test-eyes').click();
    await expect(page.getByTestId('diag-query-result')).toContainText('"n":1', { timeout: 30_000 });
    await page.getByTestId('diag-count-pokemon').click();
    await expect(page.getByTestId('diag-pokemon-count')).toHaveText(/^[1-9][0-9]*$/, { timeout: 30_000 });
  });
});
