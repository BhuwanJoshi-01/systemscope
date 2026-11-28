import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

type Captured = { captured: string[] };

/**
 * The P3 security check: after calls that use every kind of secret, none of them appears in the
 * runner's files, its live events, its API answers or the page itself.
 */
test('no secret reaches stored runs, live events, the API or the page', async ({
  page,
  baseURL,
}) => {
  const write = { origin: baseURL ?? '', 'content-type': 'application/json' };
  await page.goto(`/?token=${E2E_TOKEN}`);
  expect((await page.request.post('/api/trust', { headers: write, data: {} })).status()).toBe(200);

  // Capture every live event the runner sends from here on.
  await page.evaluate(() => {
    const w = window as unknown as Captured;
    w.captured = [];
    const source = new EventSource('/api/stream');
    for (const type of ['run.started', 'run.finished', 'trust.changed', 'workspace.changed']) {
      source.addEventListener(type, (event) => {
        w.captured.push(`${type} ${(event as MessageEvent<string>).data}`);
      });
    }
  });

  // Calls that use each kind of secret: a login with the demo password, the admin token, and a
  // change in the shared environment (confirmed through the API, as the Console would).
  const call = (data: Record<string, unknown>) =>
    page.request.post('/api/requests', { headers: write, data });
  expect((await call({ env: 'local', endpoint: 'api.auth.me' })).status()).toBe(200);
  expect((await call({ env: 'local', endpoint: 'api.orders.list' })).status()).toBe(200);
  const asked = await call({ env: 'shared', endpoint: 'api.cart.add' });
  expect(asked.status()).toBe(428);
  const { confirmId } = (await asked.json()) as { confirmId: string };
  expect(
    (await call({ env: 'shared', endpoint: 'api.cart.add', confirm: confirmId })).status(),
  ).toBe(200);

  // And one through the Console, so the page has shown a signed-in answer. In-app navigation
  // keeps this document, and with it the event capture.
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Console' })
    .click();
  await page.getByRole('combobox', { name: 'Endpoint' }).selectOption('api.orders.create');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('region', { name: 'Answer' }).getByRole('status')).toContainText(
    '201',
  );

  // The real secrets of this run, from the demo's own .env.demo.
  const { path } = (await (await page.request.get('/api/workspace')).json()) as { path: string };
  const env = await readFile(join(dirname(path), '.env.demo'), 'utf8');
  const secrets = ['DEMO_PASSWORD', 'DEMO_ADMIN_TOKEN'].map((name) => {
    const value = new RegExp(`^${name}=(.+)$`, 'm').exec(env)?.[1];
    if (!value) throw new Error(`${name} missing from .env.demo`);
    return value;
  });

  // Everything that left the runner, or was stored by it.
  const dataDir = join(dirname(path), '.systemscope');
  const files: string[] = [];
  for (const entry of await readdir(dataDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) files.push(await readFile(join(entry.parentPath, entry.name), 'utf8'));
  }
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Captured).captured.length))
    .toBeGreaterThan(6);
  const events = await page.evaluate(() => (window as unknown as Captured).captured.join('\n'));
  const runs = await (await page.request.get('/api/runs?limit=50')).text();
  const html = await page.content();

  const places = { files: files.join('\n'), events, runs, html };
  expect(files.length).toBeGreaterThan(3);
  for (const [where, text] of Object.entries(places)) {
    for (const secret of secrets) expect(text, `a secret in ${where}`).not.toContain(secret);
    // Session tokens are random, so look for any bearer value that is not hidden.
    expect(text, `a bearer token in ${where}`).not.toMatch(
      /Bearer (?!\[redacted\])[A-Za-z0-9_-]{8,}/,
    );
  }
  expect(places.files).toContain('Bearer [redacted]');
});
