import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test('asks before trusting the workspace, lists what trust allows, and remembers it', async ({
  page,
  baseURL,
}) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  // Start untrusted, whatever earlier tests did.
  const forgot = await page.request.delete('/api/trust', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
  expect(forgot.status()).toBe(200);
  await page.reload();
  const banner = page.getByRole('region', { name: 'Workspace trust' });
  await expect(banner).toContainText('SystemScope has not called anything for this workspace yet.');
  await banner.getByRole('button', { name: 'Review and trust' }).click();

  const dialog = page.getByRole('dialog', { name: 'Trust this workspace' });
  await expect(dialog).toContainText('127.0.0.1:4401');
  await expect(dialog).toContainText('.env.demo');
  await expect(dialog).toContainText('DEMO_PASSWORD');
  await page.screenshot({ path: 'test-results/trust.png' });
  await dialog.getByRole('button', { name: 'Trust this workspace' }).click();
  await expect(banner).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('banner')).toContainText('Demo Shop');
  await expect(page.getByRole('region', { name: 'Workspace trust' })).toHaveCount(0);
});
