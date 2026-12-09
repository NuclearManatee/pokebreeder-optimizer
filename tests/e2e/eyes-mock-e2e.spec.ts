import { expect, test, type Page } from '@playwright/test';

/**
 * B08a · Eyes Mock E2E lane (step-b08a-ui-eyes-mock · QG2).
 *
 * Covers the MockBreederEngine workbench surfaces: cold landing hero CTA,
 * solved ranked routes + Top-1 highlight, `[]` empty state, SAFE_GUARD mobile
 * layout, Guided Breeder, Cypher Console, keyboard a11y, prefers-reduced-motion
 * and the B08a hard invariants (zero nested buttons, bay slots, WebGL, canvas,
 * external traffic, 44x44 primary buttons).
 */

const HERO_CTA = 'hero-cta';
const EMPTY_STATE_TESTID = 'empty-state';
const EMPTY_REASON_TESTID = 'empty-reason';
const EMPTY_TARGET_TESTID = 'empty-target';
const RANKED_GROUP = 'Ranked breeding routes';
const FULL_IN_EYES_RE = /Full in Eyes \(\d+ ranked routes?\)/;

async function expectRankedSummary(page: Page): Promise<number> {
  const summary = page.getByText(FULL_IN_EYES_RE);
  await expect(summary.first()).toBeVisible();
  const text = await summary.first().innerText();
  const match = /Full in Eyes \((\d+) ranked routes?\)/.exec(text);
  expect(match, 'ranked routes summary must render "Full in Eyes (N ranked routes)"').not.toBeNull();
  const raw = match?.[1];
  expect(raw, 'ranked routes summary must include the numeric count').not.toBeNull();
  const count = Number(raw);
  expect(Number.isFinite(count), 'ranked routes count must be numeric').toBe(true);
  return count;
}

async function expectRankedCards(page: Page, count: number): Promise<void> {
  const group = page.getByRole('group', { name: RANKED_GROUP });
  await expect(group).toBeVisible();
  await expect(group.getByRole('button')).toHaveCount(count);
}

async function expectFocusedInsideDialog(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const active = document.activeElement;
    if (!(dialog instanceof HTMLElement)) return false;
    if (!(active instanceof HTMLElement)) return false;
    return dialog.contains(active);
  });
}

test.describe('B08a · Eyes Mock E2E (MockBreederEngine workbench)', () => {
  // ---------------------------------------------------------------- 1. Cold landing
  test('cold landing renders the hero CTA, MEM-A EJECTED; boot runs the sample chain into a solved Top-1 graph', async ({ page }) => {
    await page.goto('/');

    const hero = page.getByTestId(HERO_CTA);
    await expect(hero).toBeVisible();

    const bay = page.locator('section[aria-labelledby="hardware-bay-title"]');
    await expect(bay).toBeVisible();
    await expect(bay.getByText('EJECTED', { exact: true })).toBeVisible();

    await hero.click();

    await expect(bay.getByText('ONLINE (RAM)')).toBeVisible();

    const rankedCount = await expectRankedSummary(page);
    await expectRankedCards(page, rankedCount);

    const topCard = page.getByRole('button', { name: /Route 1:/ });
    await expect(topCard).toHaveAttribute('aria-pressed', 'true');
    await expect(topCard).toHaveAttribute('aria-current', 'true');
  });

  // ---------------------------------------------------------------- 2. Solved sample chain
  test('solved sample chain exposes the full ranked list and selects a route locally without re-solving', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();

    const rankedCount = await expectRankedSummary(page);
    expect(rankedCount, 'the sample chain must expose more than one ranked route').toBeGreaterThanOrEqual(2);
    await expectRankedCards(page, rankedCount);

    const topCard = page.getByRole('button', { name: /Route 1:/ });
    const secondCard = page.getByRole('button', { name: /Route 2:/ });
    await expect(topCard).toHaveAttribute('aria-pressed', 'true');
    await expect(secondCard).toHaveAttribute('aria-pressed', 'false');

    await secondCard.click();

    await expect(secondCard).toHaveAttribute('aria-pressed', 'true');
    await expect(topCard).toHaveAttribute('aria-pressed', 'false');

    // Path selection is a pure local highlight: no solver/loading state may appear.
    await expect(page.getByText(/SOLVING/)).toHaveCount(0);
  });

  // ---------------------------------------------------------------- 3. Empty []
  test('empty [] scenario renders the amber target, empty reason, zero edges and toggleable constraint chips', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /EMPTY \[\]/ }).click();

    await expect(page.getByTestId(EMPTY_STATE_TESTID)).toBeVisible();
    await expect(page.getByTestId(EMPTY_REASON_TESTID)).toBeVisible();
    await expect(page.getByTestId(EMPTY_TARGET_TESTID)).toBeVisible();

    // v1 renders no pruned/dynamic edges for an empty turn.
    await expect(page.locator('#panel-graph .react-flow__edge')).toHaveCount(0);
    await expect(page.locator('#panel-graph svg')).toHaveCount(0);

    const chips = page.getByRole('group', { name: 'Active constraint chips' });
    const allowDittoChip = page.locator('button[data-constraint-key="allowDitto"]');
    await expect(allowDittoChip).toBeVisible();
    await expect(allowDittoChip).toHaveAttribute('aria-pressed', 'true');

    await allowDittoChip.click();

    await expect(page.locator('button[data-constraint-key="allowDitto"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId(EMPTY_STATE_TESTID)).toBeVisible();
  });

  // ---------------------------------------------------------------- 4. SAFE_GUARD mobile
  test('SAFE_GUARD mobile layout keeps the four tab switcher, banner and guided/cypher surfaces usable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?safeguard=1');

    for (const label of ['TERMINAL', 'GRAPH', 'GUIDED', 'CYPHER']) {
      const tab = page.getByRole('tab', { name: new RegExp(label) });
      await expect(tab).toBeVisible();
    }

    await expect(page.getByText(/SAFE_GUARD ACTIVE/)).toBeVisible();

    const bay = page.locator('section[aria-labelledby="hardware-bay-title"]');
    await expect(bay.getByText('SAFE_GUARD', { exact: true })).toBeVisible();

    const guidedPanel = page.locator('#panel-guided');
    const guidedTab = page.getByRole('tab', { name: /GUIDED BREEDER/ });
    await guidedTab.click();
    await expect(guidedPanel).toBeVisible();
    const solveDraft = guidedPanel.getByRole('button', { name: /Solve Draft/ });
    await expect(solveDraft).toBeVisible();
    await expect(solveDraft).toBeEnabled();

    const cypherPanel = page.locator('#panel-cypher');
    const cypherTab = page.getByRole('tab', { name: /CYPHER CONSOLE/ });
    await cypherTab.click();
    await expect(cypherPanel).toBeVisible();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth, 'no horizontal document overflow expected on 390x844').toBeLessThanOrEqual(
      overflow.clientWidth
    );
  });

  // ---------------------------------------------------------------- 5. Guided Breeder
  test('guided breeder commits a target, toggles a constraint (TURN OVERRIDE), resets and solves a draft', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();

    const guidedPanel = page.locator('#panel-guided');
    await page.getByRole('tab', { name: /GUIDED BREEDER/ }).click();
    await expect(guidedPanel).toBeVisible();

    const combobox = page.getByRole('combobox', { name: 'Target Pokémon' });
    const listbox = page.getByRole('listbox', { name: 'Target Pokémon' });
    await combobox.click();
    await combobox.fill('Squirtle');
    await expect(listbox).toBeVisible();
    const optionCount = await listbox.getByRole('option').count();
    expect(optionCount, 'combobox must cap suggestions at 8').toBeLessThanOrEqual(8);
    expect(optionCount, 'combobox should return at least one suggestion for a valid target').toBeGreaterThan(0);

    // ArrowDown + Enter commits the highlighted suggestion.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    const mirrorHerbSwitch = page.getByRole('switch', { name: /Allow Mirror Herb/ });
    await expect(mirrorHerbSwitch).toBeVisible();
    await mirrorHerbSwitch.click();
    await expect(page.getByText(/TURN OVERRIDE/)).toBeVisible();

    const resetButton = guidedPanel.getByRole('button', { name: /Reset to Settings/ });
    await expect(resetButton).toBeVisible();
    await resetButton.click();
    await expect(page.getByText(/TURN OVERRIDE/)).toBeHidden();
    await expect(guidedPanel.getByRole('button', { name: /Reset to Settings/ })).toBeHidden();

    // Reset restores SessionSettings defaults (no target); re-commit to solve a real draft.
    await combobox.click();
    await combobox.fill('Squirtle');
    await expect(listbox).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    const solveDraft = guidedPanel.getByRole('button', { name: /Solve Draft/ });
    await expect(solveDraft).toBeEnabled();
    await solveDraft.click();

    await page.getByRole('tab', { name: /GRAPH VIEW/ }).click();
    await expectRankedSummary(page);
  });

  // ---------------------------------------------------------------- 6. Cypher console
  test('cypher console runs a starter template into a result table, then rejects the write demo with the read-only guard', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();

    const cypherPanel = page.locator('#panel-cypher');
    await page.getByRole('tab', { name: /CYPHER CONSOLE/ }).click();
    await expect(cypherPanel).toBeVisible();

    await page.getByRole('button', { name: 'Natures', exact: true }).click();
    const runButton = page.getByRole('button', { name: /RUN/ });
    await expect(runButton).toBeEnabled();
    await runButton.click();

    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader').first()).toHaveText(/slug/i);
    await expect(table.getByRole('row')).toHaveCount(6);

    await page.getByRole('button', { name: /Write attempt/ }).click();
    await runButton.click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/Read-only Cypher guard rejected/);
    await expect(page.getByRole('table')).toHaveCount(0);
  });

  // ---------------------------------------------------------------- 7. Keyboard a11y
  test('global keyboard: "/" focuses the terminal prompt; DIAG modal traps focus and restores on Escape', async ({ page }) => {
    await page.goto('/');
    const prompt = page.locator('#terminal-prompt');
    await expect(prompt).toBeVisible();
    await page.keyboard.press('/');
    await expect(prompt).toBeFocused();

    const diagButton = page.getByRole('button', { name: /DIAG/ });
    await diagButton.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press('Tab');
      await expect.poll(() => expectFocusedInsideDialog(page)).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(diagButton).toBeFocused();
  });

  // ---------------------------------------------------------------- 8. Reduced motion
  test('header reduced motion toggle mirrors data-reduced-motion and aria-pressed', async ({ page }) => {
    await page.goto('/');

    const reducedMotionButton = page.getByRole('button', { name: /REDUCED MOTION/ });
    await expect(reducedMotionButton).toBeVisible();
    await expect(reducedMotionButton).toHaveAttribute('aria-pressed', 'false');

    await reducedMotionButton.click();

    await expect(reducedMotionButton).toHaveAttribute('aria-pressed', 'true');
    await expect(reducedMotionButton).toHaveText(/REDUCED MOTION: ON/);
    const reducedMotionAttr = await page.evaluate(() => document.documentElement.dataset.reducedMotion);
    expect(reducedMotionAttr, 'data-reduced-motion must mirror the manual toggle').toBe('true');
  });

  test('prefers-reduced-motion media disables CSS animations below 0.01s on graph edges', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);

    const animation = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll<SVGPathElement>('.react-flow__edge path'));
      for (const element of candidates) {
        const computed = window.getComputedStyle(element);
        if (computed.animationName !== 'none') {
          return { found: true, name: computed.animationName, duration: computed.animationDuration };
        }
      }
      return { found: false, name: 'none', duration: '0s' };
    });
    expect(animation.found, 'an animated graph edge should exist after a solved turn').toBe(true);
    const seconds = Number.parseFloat(animation.duration);
    expect(Number.isFinite(seconds), `animation duration must parse, got ${animation.duration}`).toBe(true);
    expect(seconds, `animation duration must be <= 0.01s, got ${animation.duration}`).toBeLessThanOrEqual(0.01);
  });

  // ---------------------------------------------------------------- 9. Hard invariants
  test('hard invariants hold: no nested buttons, bay slots, WebGL, canvas, primary size, external traffic', async ({ page }) => {
    await page.addInitScript(() => {
      const scope = window as unknown as { __webglContextCount?: number };
      scope.__webglContextCount = 0;
      const proto = HTMLCanvasElement.prototype as unknown as {
        getContext: (...args: unknown[]) => unknown;
      };
      const original = proto.getContext;
      proto.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
        const type = String(args[0] ?? '').toLowerCase();
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
          scope.__webglContextCount = (scope.__webglContextCount ?? 0) + 1;
        }
        const fn = original as (this: HTMLCanvasElement, ...rest: unknown[]) => unknown;
        return fn.apply(this, args);
      };
    });

    const externalRequests: string[] = [];
    page.on('request', (request) => {
      const type = request.resourceType();
      if (type === 'websocket' || type === 'data' || type === 'blob') return;
      if (!request.url().startsWith('http://127.0.0.1:4173')) {
        externalRequests.push(request.url());
      }
    });

    await page.goto('/');

    expect(await page.evaluate(() => document.querySelectorAll('button button').length)).toBe(0);

    const slots = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[role="group"][aria-labelledby^="title-"]')
      ).map((group) => ({
        labelledby: group.getAttribute('aria-labelledby') ?? '',
        buttonCount: group.querySelectorAll('button').length,
        nestedButtonCount: group.querySelectorAll('button button').length,
      }))
    );
    expect(slots.length).toBe(4);
    for (const slot of slots) {
      expect(slot.buttonCount, `hardware bay slot ${slot.labelledby} must hold exactly 2 buttons`).toBe(2);
      expect(slot.nestedButtonCount, `hardware bay slot ${slot.labelledby} must never nest buttons`).toBe(0);
    }

    expect(await page.evaluate(() => document.querySelectorAll('canvas').length)).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __webglContextCount?: number }).__webglContextCount ?? 0)).toBe(0);

    await page.getByTestId(HERO_CTA).click();
    await expectRankedSummary(page);

    const visibleButtons = page.locator('button:visible');
    const buttonCount = await visibleButtons.count();
    expect(buttonCount, 'at least one visible button should render for the size audit').toBeGreaterThan(0);
    for (let index = 0; index < buttonCount; index += 1) {
      const button = visibleButtons.nth(index);
      const box = await button.boundingBox();
      expect(box, `visible button #${index} must have a bounding box`).not.toBeNull();
      expect(box!.height, `visible button #${index} height must be >= 44px`).toBeGreaterThanOrEqual(44);
      expect(box!.width, `visible button #${index} width must be >= 44px`).toBeGreaterThanOrEqual(44);
    }

    expect(externalRequests.length, 'zero external http(s) requests expected during a solved mock turn').toBe(0);
  });
});
