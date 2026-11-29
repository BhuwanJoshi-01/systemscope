import { expect, test } from '@playwright/test';

test('shows the bundled demo when the address asks for it', async ({ page }) => {
  await page.goto('/?demo=1');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Demo');
  await expect(page.getByRole('note')).toContainText('Demo Shop, a made-up system');
  await expect(page.getByTestId('map').locator('.react-flow__node-system')).toHaveCount(12);
  // Every page works without a runner.
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Endpoints' })
    .click();
  await expect(page.getByText('10 of 10')).toBeVisible();
  await page.getByRole('link', { name: 'Leave the demo' }).click();
  await expect(page.getByRole('note')).toHaveCount(0);
});

test('falls back to the demo when no runner answers', async ({ page }) => {
  await page.route('**/api/**', (route) => route.abort('connectionrefused'));
  await page.goto('/');
  await expect(page.getByRole('note')).toContainText('No SystemScope runner is answering');
  await expect(page.getByTestId('map').locator('.react-flow__node-system')).toHaveCount(12);
  await page.screenshot({ path: 'test-results/demo.png' });
});
