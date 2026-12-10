import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

/**
 * B08b · QG3/D3 — Milestone 1 real RelateDB WASM end-to-end gate.
 *
 * Hard requirements enforced here (fail closed, never skip):
 *  - The app runs on the Worker/WASM engine (`data-engine="worker"`), never
 *    MockBreederEngine (R2-B08b-2).
 *  - Storage resolved to OPFS and reused across reload (`cacheHit`), with zero
 *    seed bytes re-downloaded after F5 (D3 / domain-infra-wasm-r2 §3.2).
 *  - Guided Breeder donor parity against the golden contract case gold_022
 *    (`contracts/golden-eval.jsonl`, validated against `data/pokedex.rl`
 *    upstream by B05): a guaranteed 2-hop Egg Move chain (Axew + Night Slash
 *    via Stunky) with the exact expected solution count and Top-1 donor.
 *  - Zero COEP/CORP blocked-asset failures (response-level, not just console).
 */

const RUNTIME_STATUS = '[data-testid="eyes-runtime-status"]';
const HERO_CTA = 'hero-cta';
const FULL_IN_EYES_RE = /Full in Eyes \((\d+) ranked routes?\)/;

// gold_022: "What is the quickest chain for Night Slash on Axew?" — the
// canonical guaranteed multi-hop Egg Move case from the frozen golden set.
const GOLDEN = loadGoldenCase('gold_022');

function loadGoldenCase(id: string): {
  entities: { targetPokemon: string; move: string };
  expectedTotalSolutions: number;
  expectedTop1: string;
} {
  const raw = readFileSync(new URL('../../contracts/golden-eval.jsonl', import.meta.url), 'utf8');
  const line = raw
    .split('\n')
    .find((candidate) => candidate.includes(`"${id}"`));
  if (!line) throw new Error(`Golden case ${id} missing from contracts/golden-eval.jsonl`);
  const parsed = JSON.parse(line) as {
    gold_ir: { entities: { targetPokemon: string; move: string } };
    expected_status: string;
    expected_total_solutions: number;
    expected_top1_signature: string | null;
  };
  if (parsed.expected_status !== 'ok' || !parsed.expected_top1_signature) {
    throw new Error(`Golden case ${id} is not a solved case — donor parity needs a solved golden.`);
  }
  return {
    entities: parsed.gold_ir.entities,
    expectedTotalSolutions: parsed.expected_total_solutions,
    expectedTop1: parsed.expected_top1_signature,
  };
}

async function expectRankedSummary(page: Page, expectedCount?: number): Promise<number> {
  const summary = page.getByText(/Full in Eyes \(\d+ ranked routes?\)/);
  await expect(summary.first()).toBeVisible({ timeout: 120_000 });
  const text = await summary.first().innerText();
  const match = FULL_IN_EYES_RE.exec(text);
  expect(match).not.toBeNull();
  const count = Number(match![1]);
  if (expectedCount !== undefined) {
    expect(count, 'ranked route count must match the golden expected_total_solutions').toBe(expectedCount);
  }
  return count;
}

/** R2-B08b-2: fail the run if the app is NOT on the real Worker/WASM engine with OPFS. */
async function expectRealWasmRuntime(page: Page): Promise<void> {
  const status = page.locator(RUNTIME_STATUS);
  await expect(status).toBeAttached();
  await expect
    .poll(async () => status.getAttribute('data-engine'), { timeout: 30_000 })
    .toBe('worker');
  await expect
    .poll(async () => status.getAttribute('data-state'), { timeout: 120_000 })
    .toBe('ready');
  const storageMode = await status.getAttribute('data-storage-mode');
  expect(
    storageMode,
    'the wasm E2E must run against the OPFS-hydrated worker engine, not in-memory RAM or the mock'
  ).toBe('opfs');
}

test.describe('B08b · Eyes WASM E2E (real RelateDB seed)', () => {
  let consoleErrors: string[] = [];
  let coepFailures: string[] = [];

  test.beforeEach(({ page }) => {
    consoleErrors = [];
    coepFailures = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('requestfailed', (request) => {
      const text = `${request.failure()?.errorText ?? ''} ${request.url()}`;
      if (/COEP|CORP|SharedArrayBuffer|blocked/i.test(text)) coepFailures.push(text);
    });
  });

  test('cold boot hydrates the real seed on the worker engine and renders a solved ranked graph', async ({ page }) => {
    await page.goto('/');
    const hero = page.getByTestId(HERO_CTA);
    await expect(hero).toBeVisible();
    await hero.click();

    const rankedCount = await expectRankedSummary(page);
    expect(rankedCount).toBeGreaterThan(0);
    await expectRealWasmRuntime(page);

    // zero COEP blocked-asset errors (console + failed responses)
    const coepErrors = consoleErrors.filter((e) => /COEP|CORP|SharedArrayBuffer/i.test(e));
    expect(coepErrors).toEqual([]);
    expect(coepFailures).toEqual([]);
  });

  test('guided breeder solves the golden multi-hop Egg Move with donor parity (QG3)', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);
    await expectRealWasmRuntime(page);

    const guidedPanel = page.locator('#panel-guided');
    await page.getByRole('tab', { name: /GUIDED BREEDER/ }).click();
    await expect(guidedPanel).toBeVisible();

    // Target: Axew (mandatory — no conditional blocks, R2-B08b-3)
    const combobox = page.getByRole('combobox', { name: 'Target Pokémon' });
    const listbox = page.getByRole('listbox', { name: 'Target Pokémon' });
    await combobox.click();
    await combobox.fill('Axew');
    await expect(listbox).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    // Move: Night Slash — the golden guaranteed multi-hop Egg Move. Mandatory.
    const moveCombobox = page.getByRole('combobox', { name: /Move/i });
    await expect(moveCombobox).toHaveCount(1);
    await moveCombobox.click();
    await moveCombobox.fill('Night Slash');
    await expect(page.getByRole('listbox', { name: /Move/i })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    const solveDraft = guidedPanel.getByRole('button', { name: /Solve Draft/ });
    await expect(solveDraft).toBeEnabled();
    await solveDraft.click();

    await page.getByRole('tab', { name: /GRAPH VIEW/ }).click();
    // Donor parity with data/pokedex.rl: exact solution count from gold_022.
    await expectRankedSummary(page, GOLDEN.expectedTotalSolutions);

    // Top-1 must be the golden donor chain: bp:axew:night-slash:stunky:h2:...
    const signatureMatch = /:([^:]+):h\d+:/.exec(GOLDEN.expectedTop1);
    const topDonor = signatureMatch?.[1];
    if (!topDonor) throw new Error(`Unexpected golden signature ${GOLDEN.expectedTop1}`);
    const top1 = page.locator('button[aria-current="true"]');
    await expect(top1.first()).toBeVisible();
    const top1Name = await top1.first().getAttribute('aria-label');
    expect(top1Name).not.toBeNull();
    expect(
      top1Name!.toLowerCase(),
      `Top-1 donor chain must match the golden signature ${GOLDEN.expectedTop1}`
    ).toContain(topDonor.toLowerCase());
    expect(top1Name!, 'golden case is a guaranteed multi-hop (2-hop) chain').toMatch(/2-hop/i);
  });

  test('cypher console runs a starter template against the real seed', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);
    await expectRealWasmRuntime(page);

    const cypherPanel = page.locator('#panel-cypher');
    await page.getByRole('tab', { name: /CYPHER CONSOLE/ }).click();
    await expect(cypherPanel).toBeVisible();

    await page.getByRole('button', { name: 'Natures', exact: true }).click();
    const runButton = page.getByRole('button', { name: /RUN/ });
    await expect(runButton).toBeEnabled();
    await runButton.click();

    const table = page.getByRole('table');
    await expect(table).toBeVisible({ timeout: 60_000 });
    await expect(table.getByRole('row')).toHaveCount(11);
    // Real-seed content check (not just a row count): the Gen 9 nature set.
    await expect(table).toContainText('Adamant');
  });

  test('reload reuses OPFS (0 MB re-download) and stays COEP-clean (D3)', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);
    await expectRealWasmRuntime(page);

    // Count every seed download AFTER the cold boot; the reload must not add one.
    let seedRequestsAfterReload = 0;
    page.on('request', (request) => {
      if (/pokedex-seed-/.test(request.url())) seedRequestsAfterReload += 1;
    });

    await page.reload();
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);

    const status = page.locator(RUNTIME_STATUS);
    await expect(status).toHaveAttribute('data-state', 'ready', { timeout: 120_000 });
    await expect(status).toHaveAttribute('data-storage-mode', 'opfs');
    // OPFS reuse proven by the worker's ready.cacheHit (no hydration pass).
    await expect(status).toHaveAttribute('data-cache-hit', 'true');
    expect(
      seedRequestsAfterReload,
      'reload (F5) must re-hydrate from OPFS with zero seed bytes fetched from R2'
    ).toBe(0);

    const coepErrors = consoleErrors.filter((e) => /COEP|CORP|SharedArrayBuffer/i.test(e));
    expect(coepErrors).toEqual([]);
    expect(coepFailures).toEqual([]);
  });
});
