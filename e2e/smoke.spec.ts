import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test.beforeEach(async ({ page, baseURL }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  // Tests need a trusted workspace; trusting again is harmless.
  const trusted = await page.request.post('/api/trust', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
  expect(trusted.status()).toBe(200);
});

const card = (page: import('@playwright/test').Page, name: string) =>
  page.locator('.node-card').filter({ hasText: name });

test('Run smoke turns the map green', async ({ page }) => {
  await page.goto('/');
  await expect(card(page, 'Shop API')).toBeVisible();
  // A new page is sent recent results; on a retry, this test's first attempt is among them.
  if (test.info().retry === 0) {
    await expect(page.locator('.node-card[data-health]')).toHaveCount(0);
  }

  await page.getByRole('button', { name: 'Run smoke tests' }).click();
  await expect(page.getByRole('link', { name: 'All passed' })).toBeVisible({ timeout: 30_000 });

  // Every part the demo can check answered: its apps, API, search, Redis and database.
  for (const name of [
    'Web shop',
    'Admin app',
    'Shop API',
    'Postgres',
    'Redis',
    'Order jobs',
    'Search',
  ]) {
    await expect(card(page, name)).toHaveAttribute('data-health', 'ok');
  }
  await expect(page.locator('.node-card[data-health="failing"]')).toHaveCount(0);
  // What cannot be checked stays as it was: an external API, a mobile app.
  await expect(card(page, 'Stripe')).not.toHaveAttribute('data-health', /.+/);
  await expect(card(page, 'Shop API').getByRole('img', { name: 'Healthy' })).toBeVisible();
  await page.screenshot({ path: 'test-results/map-smoke.png' });
});

test('failures turn a part red, and a locked environment asks first', async ({ page, baseURL }) => {
  await page.goto('/');
  await expect(card(page, 'Shop API')).toBeVisible();

  // Staging points at addresses that do not exist, so its checks fail.
  await page.getByRole('combobox', { name: 'Environment' }).selectOption('staging');
  await page.getByRole('button', { name: 'Run smoke tests' }).click();
  await expect(page.getByRole('link', { name: /\d+ failed/ })).toBeVisible({ timeout: 60_000 });
  await expect(card(page, 'Shop API')).toHaveAttribute('data-health', 'failing');
  await expect(card(page, 'Shop API').getByRole('img', { name: 'Failing' })).toBeVisible();
  await page.screenshot({ path: 'test-results/map-smoke-failing.png' });

  // Production is locked: nothing runs until its name is typed. Another test may have unlocked
  // it on this runner, so lock it again first.
  const locked = await page.request.post('/api/lock', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: { env: 'production' },
  });
  expect(locked.status()).toBe(200);
  await page.getByRole('combobox', { name: 'Environment' }).selectOption('production');
  await expect(page.locator('.node-card[data-health]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Run smoke tests' }).click();
  const dialog = page.getByRole('dialog', { name: 'Unlock production?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('shows how fast each part and endpoint answered, against its budget', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Run smoke tests' }).click();
  await expect(page.getByRole('link', { name: 'All passed' })).toBeVisible({ timeout: 30_000 });

  // Cards show the p95 of their health checks, coloured against the budget.
  await expect(card(page, 'Shop API')).toContainText(/p95 \d+(\.\d+)?ms/);
  await expect(card(page, 'Redis')).toContainText(/p95 \d/);
  await page.screenshot({ path: 'test-results/map-speed.png' });

  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await page.getByTestId('map').getByText('Shop API').click();
  await expect(inspector.getByRole('heading', { name: 'Measured speed' })).toBeVisible();
  await expect(inspector).toContainText(/the last (\d+ )?health checks?/);
  await expect(inspector).toContainText('within budget');

  // Endpoints show what their calls took next to what they should take.
  await page.getByRole('link', { name: 'Endpoints' }).click();
  const products = page.getByRole('row').filter({ hasText: '/products' }).first();
  await expect(products).toContainText(/p95 \d/);
  await page.screenshot({ path: 'test-results/endpoints-speed.png' });
});
