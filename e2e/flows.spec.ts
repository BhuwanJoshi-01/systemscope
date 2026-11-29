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
  const steps = page.getByTestId('waterfall').getByRole('listitem');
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
