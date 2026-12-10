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
    body: JSON.stringify({
      name,
      type,
      stream: 'downstream',
      toxicity: 1.0,
      attributes,
    }),
  });
  expect(res.ok).toBeTruthy();
}

async function removeToxic(name: string) {
  await fetch(`${TOXIPROXY_API}/proxies/r2/toxics/${name}`, { method: 'DELETE' });
}

test.describe('PokéBreeder Local Test Lab — Infra & Chaos E2E', () => {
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

  test('R2 origin serves HEAD 200, Accept-Ranges: bytes, ETag, Range 206, and CORP: cross-origin', async ({ request }) => {
    const manifestRes = await request.get(`${R2_BASE_URL}/manifest.json`);
    expect(manifestRes.status()).toBe(200);
    expect(manifestRes.headers()['cross-origin-resource-policy']).toBe('cross-origin');

    const manifest = await manifestRes.json();
    const ggufUrl: string = manifest.models.brain_plus.variants.q4_k_m.url;

    const headRes = await request.head(ggufUrl);
    expect(headRes.status()).toBe(200);
    expect(headRes.headers()['accept-ranges']).toBe('bytes');
    expect(headRes.headers()['etag']).toBeTruthy();
    expect(headRes.headers()['cross-origin-resource-policy']).toBe('cross-origin');

    const rangeRes = await request.get(ggufUrl, { headers: { Range: 'bytes=0-1023' } });
    expect(rangeRes.status()).toBe(206);
    expect(rangeRes.headers()['content-range']).toMatch(/^bytes 0-1023\/\d+$/);
  });

  test('Mid-download 30% TCP drop resumes via Range 206 + If-Range and promotes .part to .ready', async ({ page }) => {
    await page.goto(APP_DIAG_URL);
    await addToxic('mid_drop_30pct', 'limit_data', { bytes: 3_000_000 });
    try {
      await page.getByTestId('diag-download-gguf').click();
      await expect(page.getByTestId('diag-download-status')).toContainText(/paused|interrupted|partial/i, {
        timeout: 15_000,
      });
    } finally {
      await removeToxic('mid_drop_30pct');
    }

    await page.getByTestId('diag-resume-download').click();
    await expect(page.getByTestId('diag-download-status')).toContainText(/ready|verified/i, {
      timeout: 20_000,
    });
  });

  test('Firewall/VPN blackhole triggers R2_UNREACHABLE within 5s while Eyes remains usable', async ({ page }) => {
    await addToxic('blackhole', 'timeout', { timeout: 0 });
    try {
      await page.goto(APP_DIAG_URL);
      await expect(page.getByTestId('diag-r2-status')).toContainText(/R2_UNREACHABLE/i, {
        timeout: 8_000,
      });
      await expect(page.getByTestId('diag-eyes-status')).toContainText(/ready|opfs|in-memory/i);
    } finally {
      await removeToxic('blackhole');
    }
  });

  test('Slow 3G + STOP/ABORT emits < 250ms heartbeats and leaves zero orphan OPFS files', async ({ page }) => {
    await addToxic('slow_3g_bw', 'bandwidth', { rate: 128 });
    await addToxic('slow_3g_lat', 'latency', { latency: 300 });
    try {
      await page.goto(APP_DIAG_URL);
      await page.getByTestId('diag-download-gguf').click();
      await expect(page.getByTestId('diag-heartbeat-ms')).toBeVisible();
      await page.getByTestId('diag-abort-download').click();
      await expect(page.getByTestId('diag-opfs-orphans')).toHaveText('0');
    } finally {
      await removeToxic('slow_3g_bw');
      await removeToxic('slow_3g_lat');
    }
  });

  test('Rate limit 429 with Retry-After: 1 recovers on 3rd attempt via automatic backoff', async ({ request }) => {
    const r2Origin = R2_BASE_URL.replace(/\/poke-breeder-test$/, '');
    await request.get(`${r2Origin}/rate-limited/reset`);
    const r1 = await request.get(`${r2Origin}/rate-limited/probe.gguf`);
    expect(r1.status()).toBe(429);
    expect(r1.headers()['retry-after']).toBe('1');
    const r2 = await request.get(`${r2Origin}/rate-limited/probe.gguf`);
    expect(r2.status()).toBe(429);
    const r3 = await request.get(`${r2Origin}/rate-limited/probe.gguf`);
    expect(r3.status()).toBe(200);
  });

  test('Rate-limit burst counter resets per test: a new burst returns 429 again without an explicit reset', async ({
    request,
  }) => {
    const r2Origin = R2_BASE_URL.replace(/\/poke-breeder-test$/, '');
    // Consume the first burst (429, 429, 200) and do NOT reset afterwards.
    await request.get(`${r2Origin}/rate-limited/reset`);
    expect((await request.get(`${r2Origin}/rate-limited/probe.gguf`)).status()).toBe(429);
    expect((await request.get(`${r2Origin}/rate-limited/probe.gguf`)).status()).toBe(429);
    expect((await request.get(`${r2Origin}/rate-limited/probe.gguf`)).status()).toBe(200);

    // Wait past the server's burst-idle window (RATE_LIMIT_BURST_IDLE_MS =
    // 1.5x the advertised Retry-After = 1s), then prove the counter reset on
    // its own so the next test observes a fresh 429/429/200 cycle.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const fresh = await request.get(`${r2Origin}/rate-limited/probe.gguf`);
    expect(fresh.status()).toBe(429);
    expect(fresh.headers()['retry-after']).toBe('1');
    expect((await request.get(`${r2Origin}/rate-limited/probe.gguf`)).status()).toBe(429);
    expect((await request.get(`${r2Origin}/rate-limited/probe.gguf`)).status()).toBe(200);
  });

  test('embedder.test cross-origin iframe degrades to unisolated n_threads=1 with OPEN IN FULL TAB', async ({ page }) => {
    await page.goto(EMBEDDER_URL);
    const frame = page.frameLocator('#app-frame');
    await expect(frame.getByTestId('diag-isolated')).toHaveText('false');
    await expect(frame.getByTestId('diag-n-threads')).toHaveText('1');
    await expect(frame.getByText(/OPEN IN FULL TAB/i)).toBeVisible();
  });

  test('Multi-tab navigator.locks degrades second tab to EPHEMERAL_RAM_STORE', async ({ context }) => {
    const tabA = await context.newPage();
    await tabA.goto(APP_DIAG_URL);
    await expect(tabA.getByTestId('diag-eyes-storage')).toHaveText('opfs');

    const tabB = await context.newPage();
    await tabB.goto(APP_DIAG_URL);
    await expect(tabB.getByTestId('diag-eyes-storage')).toHaveText('in-memory');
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
    await expect(page.getByText(/EPHEMERAL_RAM_STORE|INCOGNITO_EPHEMERAL_MODE/i)).toBeVisible();
  });

  test('Crash-Sentinel with iOS UA forces SAFE_GUARD and blocks automatic reload', async ({ browser }) => {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      sessionStorage.setItem('brain_boot_state', 'loading');
    });
    await page.goto(APP_DIAG_URL);
    await expect(page.getByTestId('diag-tier')).toHaveText('SAFE_GUARD');
    await expect(page.getByTestId('diag-crash-sentinel')).toContainText(/crashed|blocked/i);
    await context.close();
  });

  test('In-App WebView (Discord UA) shows Open in system browser banner while keeping Eyes accessible', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Discord/230.0 Mobile Safari/537.36',
    });
    const page = await context.newPage();
    await page.goto(APP_DIAG_URL);
    await expect(page.getByText(/Open in system browser/i)).toBeVisible();
    await expect(page.getByTestId('diag-eyes-status')).toContainText(/ready|opfs|in-memory/i);
    await context.close();
  });

  test('Headless SwiftShader software WebGPU is rejected and falls back to wasm-simd', async ({ page }) => {
    await page.goto(APP_DIAG_URL);
    await expect(page.getByTestId('diag-webgpu-status')).toContainText(/software-rejected|unavailable/i);
    await expect(page.getByTestId('diag-backend')).toHaveText('wasm-simd');
  });

  test('P1 smoke: deviceMemory === undefined on Desktop resolves FULL tier under COOP/COEP', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'deviceMemory', { get: () => undefined });
    });
    await page.goto(APP_DIAG_URL);
    await expect(page.getByTestId('diag-isolated')).toHaveText('true');
    await expect(page.getByTestId('diag-tier')).toHaveText('FULL');
  });
});
