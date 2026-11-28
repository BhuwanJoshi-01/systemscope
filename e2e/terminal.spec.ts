import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

const CONFIG_DIR = fileURLToPath(new URL('./.generated/config/', import.meta.url));

/** Runs the CLI from the sources, as a separate process, and resolves to its exit code. */
function cli(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--conditions=development',
        '--no-warnings=ExperimentalWarning',
        'packages/systemscope/src/bin.ts',
        ...args,
      ],
      {
        env: { ...process.env, SYSTEMSCOPE_CONFIG_DIR: CONFIG_DIR, NO_COLOR: '1' },
        stdio: 'ignore',
      },
    );
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? -1));
  });
}

test('a test run from the terminal shows up live on the open map', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  const card = (name: string) => page.locator('.node-card').filter({ hasText: name });
  await expect(card('Shop API')).toBeVisible();
  // A new page is sent recent results, so use an environment no other browser test runs in.
  await page.getByRole('combobox', { name: 'Environment' }).selectOption('shared');
  // On a retry, the first attempt's results are among the recent ones the page is sent.
  if (test.info().retry === 0) {
    await expect(page.locator('.node-card[data-health]')).toHaveCount(0);
  }

  const workspace = (await (await page.request.get('/api/workspace')).json()) as { path: string };
  // Another process: it writes its events to the runner's data folder, which the runner follows.
  const code = await cli([
    'test',
    'everything-up',
    '--manifest',
    workspace.path,
    '--env',
    'shared',
    '--trust',
  ]);
  expect(code).toBe(0);

  await expect(card('Shop API')).toHaveAttribute('data-health', 'ok', { timeout: 10_000 });
  await expect(card('Web shop')).toHaveAttribute('data-health', 'ok');
  // The shared environment has no address for the cache, so it was not checked.
  await expect(card('Redis')).not.toHaveAttribute('data-health', /.+/);
});
