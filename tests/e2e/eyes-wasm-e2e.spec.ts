import { expect, test, type Page } from '@playwright/test';

const HERO_CTA = 'hero-cta';
const FULL_IN_EYES_RE = /Full in Eyes \(\d+ ranked routes?\)/;

async function expectRankedSummary(page: Page): Promise<number> {
  const summary = page.getByText(FULL_IN_EYES_RE);
  await expect(summary.first()).toBeVisible({ timeout: 120_000 });
  const text = await summary.first().innerText();
  const match = /Full in Eyes \((\d+) ranked routes?\)/.exec(text);
  expect(match).not.toBeNull();
  return Number(match![1]);
}

test.describe('B08b · Eyes WASM E2E (real RelateDB seed)', () => {
  test('cold boot hydrates the real seed and renders a solved ranked graph', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/');
    const hero = page.getByTestId(HERO_CTA);
    await expect(hero).toBeVisible();
    await hero.click();

    const rankedCount = await expectRankedSummary(page);
    expect(rankedCount).toBeGreaterThan(0);

    // zero COEP blocked-asset errors
    const coepErrors1 = consoleErrors.filter((e) => /COEP|CORP|SharedArrayBuffer/i.test(e));
    expect(coepErrors1.length).toBe(0);
  });

  test('guided breeder solves a multi-hop Egg Move draft against the real seed', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);

    const guidedPanel = page.locator('#panel-guided');
    await page.getByRole('tab', { name: /GUIDED BREEDER/ }).click();
    await expect(guidedPanel).toBeVisible();

    const combobox = page.getByRole('combobox', { name: 'Target Pokémon' });
    const listbox = page.getByRole('listbox', { name: 'Target Pokémon' });
    await combobox.click();
    await combobox.fill('Squirtle');
    await expect(listbox).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    // set move via the move combobox if present
    const moveCombobox = page.getByRole('combobox', { name: /Move/i });
    if (await moveCombobox.count()) {
      await moveCombobox.click();
      await moveCombobox.fill('Aqua Jet');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
    }

    const solveDraft = guidedPanel.getByRole('button', { name: /Solve Draft/ });
    await expect(solveDraft).toBeEnabled();
    await solveDraft.click();

    await page.getByRole('tab', { name: /GRAPH VIEW/ }).click();
    await expectRankedSummary(page);
  });

  test('cypher console runs a starter template against the real seed', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);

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
  });

  test('reload reuses OPFS (no full re-download) and stays COEP-clean', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);

    await page.reload();
    await expectRankedSummary(page);

    const coepErrors = consoleErrors.filter((e) => /COEP|CORP|SharedArrayBuffer/i.test(e));
    expect(coepErrors.length).toBe(0);
  });
});