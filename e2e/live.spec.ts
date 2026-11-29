import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

// The demo runs with --live (see playwright.config.ts): shoppers use it all along, and its
// stand-in services send their spans to the runner. Nothing here runs a test.

test.beforeEach(async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
});

test('the map moves with live traffic, with no test run', async ({ page }) => {
  await expect(page.locator('.node-card').first()).toBeVisible();
  // A dot travels an edge for each call the demo's shoppers make.
  await expect
    .poll(() => page.locator('[data-packets] circle.packet').count(), { timeout: 20_000 })
    .toBeGreaterThan(0);
  // The parts busiest with calls glow.
  await expect
    .poll(() => page.locator('.node-card[data-busy]').count(), { timeout: 20_000 })
    .toBeGreaterThan(0);
  await page.screenshot({ path: test.info().outputPath('live-map.png') });

  // The pill says spans are arriving, and how to send them.
  const pill = page.getByRole('button', { name: 'Traces', exact: true });
  await expect(pill).toBeVisible({ timeout: 15_000 });
  await pill.click();
  const panel = page.getByRole('dialog', { name: 'Live traces' });
  await expect(panel).toContainText(/Spans are arriving: \d+ kept, in \d+ traces\./);
  await expect(panel).toContainText(/OTEL_EXPORTER_OTLP_ENDPOINT=http:\/\/127\.0\.0\.1:\d+/);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('with reduced motion, an edge lights up for a call instead of carrying a dot', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${baseURL}/?token=${E2E_TOKEN}`);
  await expect(page.locator('.node-card').first()).toBeVisible();
  await page.waitForFunction(() => document.querySelector('.protocol-edge--live') !== null, null, {
    timeout: 20_000,
  });
  expect(await page.locator('[data-packets] circle.packet').count()).toBe(0);
  await context.close();
});

test("the runner's live API says what it holds", async ({ page, baseURL }) => {
  // Other tests change the map for a moment, and traffic seen then would count against it:
  // start from fresh spans on the map as it is now. The page's cookie reads its own routes.
  const cleared = await page.request.post('/api/live/clear', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
  expect(cleared.status()).toBe(200);
  await expect
    .poll(async () => (await (await page.request.get('/api/live')).json()).spans, {
      timeout: 20_000,
    })
    .toBeGreaterThan(0);
  const { traces } = await (await page.request.get('/api/live/traces?limit=5')).json();
  expect(traces.length).toBeGreaterThan(0);
  const { spans } = await (await page.request.get(`/api/live/traces/${traces[0].traceId}`)).json();
  // Spans come placed on the demo map: every one at a part.
  expect(spans.every((span: { node?: string }) => span.node !== undefined)).toBe(true);
  // The demo's map has every part and arrow its traffic uses.
  const { findings } = await (await page.request.get('/api/live/findings')).json();
  expect(findings).toEqual([]);
});
