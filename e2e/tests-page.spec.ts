import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test.beforeEach(async ({ page, baseURL }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  const trusted = await page.request.post('/api/trust', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
  expect(trusted.status()).toBe(200);
});

const row = (page: import('@playwright/test').Page, id: string) =>
  page
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: `Run ${id}`, exact: true }) });

test('lists the tests by kind and runs one, showing every step', async ({ page }) => {
  await page.getByRole('link', { name: 'Tests' }).click();
  await expect(page.getByRole('heading', { name: 'Tests', level: 1 })).toBeVisible();
  for (const kind of ['Health', 'Smoke', 'Contract', 'Latency', 'Flow', 'Load']) {
    await expect(page.getByRole('heading', { name: kind, level: 2 })).toBeVisible();
  }
  // Every kind can run now; a load only on its own.
  await expect(page.getByText(/come in a later version/)).toHaveCount(0);
  await expect(page.getByText(/never with every test/)).toHaveCount(1);

  const contract = row(page, 'product-contract');
  await contract.getByRole('button', { name: 'Run product-contract' }).click();
  await expect(contract.getByRole('img', { name: 'Passed' })).toBeVisible({ timeout: 15_000 });
  await contract.getByRole('button').first().click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByRole('heading', { name: 'product-contract' })).toBeVisible();
  await expect(result.getByRole('list', { name: 'Steps' })).toContainText('GET /products');
  await expect(result).toContainText('Passed in local');
});

test('shows how fast an endpoint was against its limit', async ({ page }) => {
  await page.getByRole('link', { name: 'Tests' }).click();
  const latency = row(page, 'catalogue-fast');
  await latency.getByRole('button', { name: 'Run catalogue-fast' }).click();
  await expect(latency.getByRole('img', { name: 'Passed' })).toBeVisible({ timeout: 30_000 });
  await latency.getByRole('button').first().click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByRole('columnheader', { name: 'Limit' })).toBeVisible();
  await expect(result.getByRole('rowheader', { name: 'p95' })).toBeVisible();
  await expect(result).toContainText('50 calls timed');
  await page.screenshot({ path: 'test-results/tests-page.png' });
});

test('opens a test run from the Runs panel on the Tests page', async ({ page }) => {
  await page.getByRole('link', { name: 'Tests' }).click();
  const health = row(page, 'everything-up');
  await health.getByRole('button', { name: 'Run everything-up' }).click();
  await expect(health.getByRole('img', { name: 'Passed' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('link', { name: 'Map' }).click();
  const runs = page.getByRole('region', { name: 'Runs' });
  await runs.getByRole('button', { name: 'Runs' }).click();
  await runs.getByRole('link', { name: 'Every node answers' }).first().click();
  await expect(page).toHaveURL(/\/tests\?run=/);
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByRole('list', { name: 'Steps' })).toContainText('Shop API is up');
});
