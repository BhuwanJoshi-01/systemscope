import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test.beforeEach(async ({ page, baseURL }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  const trusted = await page.request.post('/api/trust', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
  expect(trusted.status()).toBe(200);
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Load' }).click();
  await expect(page.getByRole('heading', { name: 'catalogue-load', level: 1 })).toBeVisible();
});

const seconds = (page: import('@playwright/test').Page) =>
  page.getByTestId('load-chart').getAttribute('data-seconds').then(Number);

test('says what a load test asks for before it runs', async ({ page }) => {
  await expect(page.getByText('50 calls a second for 15s, after a 3s ramp-up.')).toBeVisible();
  await expect(
    page.getByText('Passes with p95 at most 150ms and at most 1% of calls failing.'),
  ).toBeVisible();
  await expect(
    page.getByText('Here a load may reach 2,000 calls a second, 500 at once, for 10m.'),
  ).toBeVisible();
});

test('stops a run part way, keeping the seconds it had', async ({ page }) => {
  await page.getByRole('button', { name: 'Run in local' }).click();
  await expect(page.getByText(/^Running in local: second \d+ of 15/)).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(() => seconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  const began = Date.now();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText(/^Last run cancelled in local/)).toBeVisible({ timeout: 5_000 });
  // The runner drains for at most two seconds.
  expect(Date.now() - began).toBeLessThan(5_000);
  await expect(page.getByText('Stopped before the end.')).toBeVisible();
  expect(await seconds(page)).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole('button', { name: 'Run in local' })).toBeEnabled();
});

test('runs a load test to the end, live, then judges it', async ({ page }) => {
  await page.getByRole('button', { name: 'Run in local' }).click();
  await expect.poll(() => seconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: 'test-results/load-running.png' });
  await expect(page.getByText(/^Last run passed in local/)).toBeVisible({ timeout: 30_000 });
  expect(await seconds(page)).toBeGreaterThanOrEqual(15);

  const numbers = page.getByTestId('load-numbers');
  await expect(numbers).toContainText(/\d+ sent, \d+ answered, 0 failed/);
  await expect(numbers.getByRole('columnheader', { name: 'Limit' })).toBeVisible();
  await expect(numbers.getByRole('rowheader', { name: 'p95' })).toBeVisible();

  // The chart reads out each second from the keyboard.
  const chart = page.getByRole('slider', { name: 'Seconds of the run' });
  await chart.focus();
  await page.keyboard.press('Home');
  await expect(chart).toHaveAttribute('aria-valuetext', /^0s to 1s: \d+ sent, 0 failed/);
  await page.keyboard.press('ArrowRight');
  await expect(chart).toHaveAttribute('aria-valuenow', '1');
  await page.getByText('Every second as a table').click();
  // A header row, then one row a second.
  const table = page.locator('details').getByRole('row');
  await expect(table).toHaveCount((await seconds(page)) + 1);
  await page.screenshot({ path: 'test-results/load-finished.png', fullPage: true });
});

test('loads a whole flow: every run goes through each step', async ({ page }) => {
  await page
    .getByRole('navigation', { name: 'Load tests' })
    .getByRole('button', { name: /browsing-load/ })
    .click();
  await expect(page.getByRole('heading', { name: 'browsing-load', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'A visitor browses the catalogue' })).toBeVisible();
  await expect(page.getByText('Each run: GET /products, then GET /products/{id}.')).toBeVisible();
  await expect(page.getByText('4 virtual users running it back to back for 5s.')).toBeVisible();
  await page.getByRole('button', { name: 'Run in local' }).click();
  await expect(page.getByText(/^Last run passed in local/)).toBeVisible({ timeout: 30_000 });
  const numbers = page.getByTestId('load-numbers');
  await expect(numbers).toContainText(/[\d,]+ runs started, [\d,]+ finished, 0 failed/);
  await expect(page.getByText('Runs a second', { exact: true })).toBeVisible();
  const steps = numbers.getByRole('table', { name: "Each step's own calls" });
  await expect(steps.getByRole('rowheader')).toHaveText(['GET /products', 'GET /products/{id}']);
  await page.screenshot({ path: 'test-results/load-flow.png', fullPage: true });
});

test('exports the test as a k6 script to save', async ({ page }) => {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export k6' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('demo-shop-local-k6.js');
  const script = await readFile((await file.path()) ?? '', 'utf8');
  expect(script).toContain('export function run_catalogue_load(session)');
  expect(script).toContain('"http_req_duration{scenario:catalogue-load}": ["p(95)<=150"]');
});
