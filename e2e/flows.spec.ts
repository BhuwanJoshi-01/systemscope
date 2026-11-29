import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test.beforeEach(async ({ page, baseURL }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  // Calls need a trusted workspace; trusting again is harmless.
  await page.request.post('/api/trust', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
});

test('runs the checkout flow and shows each step in time', async ({ page }) => {
  await page.goto('/flows?flow=checkout');
  await expect(page.getByRole('heading', { name: 'A customer places an order' })).toBeVisible();
  // The steps only: each may hold a list of what the services did for it.
  const steps = page.getByTestId('waterfall').locator(':scope > li');
  await expect(steps).toHaveCount(7);
  await expect(steps.nth(2)).toContainText('api → jobs');

  await page.getByRole('button', { name: /^Run in local/ }).click();
  await expect(page.getByText(/^Last run passed in local/)).toBeVisible({ timeout: 20_000 });
  await expect(steps.nth(2)).toContainText('described');
  // The last step waits for the worker to mark the order paid, so it asks more than once.
  await expect(steps.nth(6)).toContainText(/\d+ tries/);

  // Played back at 20 times the speed, the whole run is over in a moment.
  const replay = page.getByTestId('replay');
  await replay.getByRole('button', { name: '20×' }).click();
  await expect(replay).toHaveAttribute('data-state', 'done');
  await expect(replay).toContainText(/of 1\.\d+s/);
  await expect(steps.and(page.locator('[data-replay="done"]'))).toHaveCount(7);
  // At real speed it plays out: the last step is still to come a moment in.
  await replay.getByRole('button', { name: '1×' }).click();
  await expect(replay).toHaveAttribute('data-state', 'playing');
  await expect(steps.nth(6)).toHaveAttribute('data-replay', /waiting|running/);
  await page.screenshot({ path: test.info().outputPath('flows.png') });
});

test('shows what the services did for each step, from their own spans', async ({ page }) => {
  await page.goto('/flows?flow=checkout');
  await page.getByRole('button', { name: /^Run in local/ }).click();
  await expect(page.getByText(/^Last run passed in local/)).toBeVisible({ timeout: 20_000 });
  // The demo's services trace their work: the order step holds the API's spans and, after the
  // queue, the worker's. Each is named as the map names its part.
  const order = page.getByRole('list', { name: 'What the services did for step 2' });
  await expect(order).toContainText('Shop API POST /orders', { timeout: 15_000 });
  await expect(order).toContainText('Shop API INSERT shop.orders');
  await expect(order).toContainText('Order worker order.created process', { timeout: 15_000 });
  await expect(order).toContainText('Order worker POST');
  // The name the service reports is still there, on hover.
  await expect(order.getByText('Shop API', { exact: true }).first()).toHaveAttribute(
    'title',
    'Sent as service.name shop-api',
  );
  await expect(page.getByRole('list', { name: 'What the services did for step 1' })).toContainText(
    'Shop API POST /cart/items',
  );
  await page.screenshot({ path: test.info().outputPath('flow-spans.png'), fullPage: true });
});

test('shows a flow on the map, numbered by step, and clears it', async ({ page }) => {
  await page.goto('/flows?flow=checkout');
  await page.getByRole('button', { name: 'Show on map' }).click();
  const panel = page.getByTestId('flow-on-map');
  await expect(panel).toContainText('A customer places an order');
  // The web shop calls the API in steps 1, 2 and 7; step 3 is the hop to the jobs queue.
  await expect(page.locator('.flow-badge', { hasText: /^1 · 2 · 7$/ })).toHaveCount(1);
  await expect(page.locator('.flow-badge', { hasText: /^3$/ })).toHaveCount(1);
  // The admin app takes no part in checkout, so it fades.
  await expect(page.locator('.react-flow__node[data-id="admin"]')).toHaveCSS('opacity', '0.4');
  await expect(page.locator('.react-flow__node[data-id="api"]')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: test.info().outputPath('flow-on-map.png') });
  await panel.getByRole('button', { name: 'Clear' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.flow-badge')).toHaveCount(0);
});
