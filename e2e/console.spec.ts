import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test.beforeEach(async ({ page, baseURL }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  // Calls need a trusted workspace; trusting again is harmless.
  const trusted = await page.request.post('/api/trust', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
  expect(trusted.status()).toBe(200);
});

const answer = (page: import('@playwright/test').Page) =>
  page.getByRole('region', { name: 'Answer' });

test('sends a request and shows the answer with where the time went', async ({ page }) => {
  await page.goto('/console?endpoint=api.products.list');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(answer(page).getByRole('status')).toContainText('200 OK');
  await expect(answer(page).getByRole('figure', { name: 'Where the time went' })).toBeVisible();
  await expect(answer(page)).toContainText('Desk lamp');
  await page.screenshot({ path: 'test-results/console.png' });
});

test('signs in with the demo profile, and the page never sees the secrets', async ({ page }) => {
  await page.goto('/console?endpoint=api.auth.me');
  const response = page.waitForResponse('**/api/requests');
  await page.getByRole('button', { name: 'Send' }).click();
  const body = await (await response).text();
  await expect(answer(page)).toContainText('shopper@example.com');
  expect(body).toContain('Bearer [redacted]');
  expect(body).not.toMatch(/demo-[A-Za-z0-9_-]{8}/);
});

test('asks before a call that changes data, then sends it', async ({ page }) => {
  await page.goto('/console?endpoint=api.cart.add');
  await page.getByRole('combobox', { name: 'Environment' }).selectOption('shared');
  await page.getByRole('button', { name: 'Send' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send this call?' });
  await expect(dialog).toContainText('POST /cart/items can change data in shared. Send it?');
  await page.screenshot({ path: 'test-results/console-confirm.png' });
  await dialog.getByRole('button', { name: 'Send it' }).click();
  await expect(answer(page).getByRole('status')).toContainText('200');
});

test('unlocks a locked environment when its name is typed', async ({ page }) => {
  await page.goto('/console?endpoint=api.health');
  await page.getByRole('combobox', { name: 'Environment' }).selectOption('production');
  await page.getByRole('button', { name: 'Send' }).click();
  const dialog = page.getByRole('dialog', { name: 'Unlock production?' });
  await dialog.getByRole('textbox', { name: 'Environment name' }).fill('prod');
  await dialog.getByRole('button', { name: 'Unlock and send' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Type production exactly');
  await dialog.getByRole('textbox', { name: 'Environment name' }).fill('production');
  await dialog.getByRole('button', { name: 'Unlock and send' }).click();
  // The demo's production address does not exist: the call is made, and the failure explained.
  // Some resolvers take a few seconds to say a name does not exist.
  await expect(answer(page).getByRole('alert')).toContainText('could not be found', {
    timeout: 15_000,
  });
});

test('opens an endpoint in the console from the table and the inspector', async ({ page }) => {
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Endpoints' })
    .click();
  await page.getByRole('link', { name: 'Try: api.orders.create' }).click();
  await expect(page).toHaveURL(/\/console\?endpoint=api\.orders\.create$/);
  await expect(page.getByRole('combobox', { name: 'Endpoint' })).toHaveValue('api.orders.create');

  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Map' }).click();
  await page.getByTestId('map').getByText('Shop API', { exact: true }).click();
  await page
    .getByRole('complementary', { name: 'Inspector' })
    .getByRole('button', { name: /GET\s*\/health/ })
    .click();
  await page.getByRole('link', { name: 'Try in the Console: api.health' }).click();
  await expect(page.getByRole('combobox', { name: 'Endpoint' })).toHaveValue('api.health');
});

test('lists runs as they finish and opens one in the console', async ({ page }) => {
  await page.goto('/console?endpoint=api.products.get');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(answer(page).getByRole('status')).toContainText('200');
  const runs = page.getByRole('region', { name: 'Runs' });
  await runs.getByRole('button', { name: 'Runs' }).click();
  const row = runs.getByRole('link', { name: /GET \/products\/\{id\}/ }).first();
  await expect(row).toBeVisible();
  await page.goto('/console');
  await page.getByRole('region', { name: 'Runs' }).getByRole('button', { name: 'Runs' }).click();
  await page
    .getByRole('region', { name: 'Runs' })
    .getByRole('link', { name: /GET \/products\/\{id\}/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/console\?run=/);
  await expect(answer(page)).toContainText('Desk lamp');
  await page.screenshot({ path: 'test-results/runs.png' });
});

test('copies the request as curl, with variables instead of secrets', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/console?endpoint=api.auth.me');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(answer(page).getByRole('status')).toContainText('200');
  await answer(page).getByRole('button', { name: 'Copy as curl' }).click();
  await expect(answer(page).getByRole('button', { name: 'Copied' })).toBeVisible();
  const command = await page.evaluate(() => navigator.clipboard.readText());
  expect(command).toContain('# Set first: AUTHORIZATION=');
  expect(command).toContain("curl 'http://127.0.0.1:4401/auth/me'");
  expect(command).toContain('Bearer ${AUTHORIZATION}');
  expect(command).not.toContain('[redacted]');
});
