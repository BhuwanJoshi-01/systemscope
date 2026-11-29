import { execFileSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

/**
 * A map written by `systemscope export static`, hosted the way GitHub Pages would host it: by a
 * plain web server that knows nothing of SystemScope, in a folder below its root.
 */
const REPO = fileURLToPath(new URL('..', import.meta.url));
const SITE = fileURLToPath(new URL('./.generated/static-site/', import.meta.url));
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown',
};

let server: Server;
let base = '';
/** Every path the web host was asked for, to show the page asks for nothing else. */
const asked: string[] = [];

test.beforeAll(async () => {
  await rm(SITE, { recursive: true, force: true });
  execFileSync(
    process.execPath,
    [
      '--conditions=development',
      '--no-warnings=ExperimentalWarning',
      'packages/systemscope/src/bin.ts',
      'export',
      'static',
      '--manifest',
      'examples/demo-shop',
      '--out',
      join(SITE, 'maps', 'shop'),
    ],
    { cwd: REPO, stdio: 'pipe' },
  );
  server = createServer(async (request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://host').pathname);
    asked.push(path);
    const file = join(SITE, normalize(path.endsWith('/') ? `${path}index.html` : path));
    try {
      const body = await readFile(file);
      response.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/maps/shop/`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function open(page: Page, hash = ''): Promise<void> {
  await page.goto(`${base}${hash}`);
  await expect(page.getByRole('note')).toContainText('A snapshot of the Demo Shop map');
}

test('shows an exported map from a folder on a plain web host', async ({ page }) => {
  await open(page);
  await expect(page).toHaveTitle('Demo Shop - SystemScope');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Snapshot');
  await expect(page.getByRole('note')).toContainText(
    'Environment addresses and issues were left out.',
  );
  await expect(page.locator('.react-flow__node-system')).toHaveCount(12);
});

test('keeps its pages after the hash, through a reload and the back button', async ({ page }) => {
  await open(page);
  await page.getByRole('link', { name: 'Endpoints' }).click();
  await expect(page).toHaveURL(`${base}#/endpoints`);
  await expect(page.getByText('10 of 10')).toBeVisible();
  await page.reload();
  await expect(page.getByText('10 of 10')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Flows' })).toHaveAttribute('href', '#/flows');
  await page.goBack();
  await expect(page.locator('.react-flow__node-system')).toHaveCount(12);
  // An address shared from another page opens on it.
  await open(page, '#/stack');
  await expect(page.getByRole('link', { name: 'Stack' })).toHaveAttribute('aria-current', 'page');
});

test('calls nothing on any page, and logs no errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  asked.length = 0;
  await open(page);
  for (const name of ['Endpoints', 'Console', 'Flows', 'Tests', 'Load', 'Stack', 'Issues']) {
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page.getByRole('link', { name, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }
  // Only the page's own files: no runner to ask, and no address of the map's.
  expect(asked.filter((path) => !path.startsWith('/maps/shop/'))).toEqual([]);
  expect(asked.filter((path) => path.includes('/api'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('meets WCAG 2.1 AA', async ({ page }) => {
  await open(page);
  await expect(page.locator('.react-flow__node-system')).toHaveCount(12);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
});
