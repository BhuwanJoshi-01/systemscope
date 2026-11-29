import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test.beforeEach(async ({ page }) => {
  // The startup link signs the browser in and removes the token from the address bar.
  await page.goto(`/?token=${E2E_TOKEN}`);
  await expect(page).toHaveURL(/\/$/);
});

test('loads the demo workspace and goes live', async ({ page }) => {
  await expect(page.getByRole('banner')).toContainText('Demo Shop');
  await expect(page.getByRole('banner')).toContainText('systemscope.yaml');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Live');
});

test('shows the shell with every page in the rail', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'Pages' });
  for (const label of [
    'Map',
    'Endpoints',
    'Flows',
    'Tests',
    'Load',
    'Stack',
    'Issues',
    'Settings',
  ]) {
    await expect(nav.getByRole('link', { name: label })).toBeVisible();
  }
  await expect(nav.getByRole('link', { name: 'Map' })).toHaveAttribute('aria-current', 'page');
  await page.screenshot({ path: 'test-results/shell.png' });
});

test('navigates between pages and keeps the URL in sync', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'Pages' });
  await nav.getByRole('link', { name: 'Endpoints' }).click();
  await expect(page).toHaveURL(/\/endpoints$/);
  await expect(nav.getByRole('link', { name: 'Endpoints' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.goBack();
  await expect(nav.getByRole('link', { name: 'Map' })).toHaveAttribute('aria-current', 'page');
});

test('collapses and expands the inspector', async ({ page }) => {
  const toggle = page.getByRole('button', { name: 'Collapse the inspector' });
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Expand the inspector' })).toBeVisible();
});

test('refuses the API without a session', async ({ request }) => {
  const res = await request.get('/api/workspace');
  expect(res.status()).toBe(401);
});

test('draws the demo map with every node and frame', async ({ page }) => {
  const map = page.getByTestId('map');
  await expect(map.locator('.react-flow__node-system')).toHaveCount(12);
  await expect(map.locator('.react-flow__node-frame')).toHaveCount(4);
  await expect(map.getByText('Shop API')).toBeVisible();
  await page.screenshot({ path: 'test-results/map.png' });
});

test('labels edges only when zoomed in', async ({ page }) => {
  const map = page.getByTestId('map');
  await expect(map.locator('.react-flow__node-system')).toHaveCount(12);
  await expect(page.locator('.edge-label')).toHaveCount(0);
  const zoomIn = page.getByRole('button', { name: /zoom in/i });
  for (let i = 0; i < 4; i++) await zoomIn.click();
  await expect(page.locator('.edge-label').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/map-zoomed.png' });
});

test('inspects a node: technology, speed, endpoints and connections', async ({ page }) => {
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(inspector).toContainText('In this manifest');
  await page.getByTestId('map').getByText('Shop API').click();
  await expect(inspector.getByRole('heading', { name: 'Shop API' })).toBeVisible();
  await expect(inspector).toContainText('A minimal web framework for Node.js.');
  await expect(inspector).toContainText('p95 under 250ms, errors under 1%');
  await expect(inspector.getByRole('heading', { name: /Endpoints/ })).toContainText('10');
  await expect(inspector).toContainText('/orders/{id}');
  await page.screenshot({ path: 'test-results/inspector-node.png' });
  await page
    .getByTestId('map')
    .locator('.react-flow__pane')
    .click({ position: { x: 20, y: 20 } });
  await expect(inspector).toContainText('In this manifest');
});

test('inspects an endpoint and an edge', async ({ page }) => {
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await page.getByTestId('map').getByText('Shop API').click();
  await inspector.getByRole('button', { name: /GET\s*\/orders\/\{id\}/ }).click();
  await expect(inspector).toContainText('api.orders.get');
  await expect(inspector).toContainText('read only');
  await expect(inspector).toContainText('A customer places an order');
  await inspector.getByRole('button', { name: 'Shop API' }).click();
  await inspector.getByRole('button', { name: /uses\s*Postgres/ }).click();
  await expect(inspector.getByRole('heading', { level: 2 })).toHaveText(
    'Shop API reads and writes Postgres',
  );
  await page.screenshot({ path: 'test-results/inspector-edge.png' });
});

test('highlights panel selections on the map; Esc clears them', async ({ page }) => {
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  const map = page.getByTestId('map');
  await map.getByText('Shop API').click();
  await inspector.getByRole('button', { name: /uses\s*Postgres/ }).click();
  await expect(map.locator('.react-flow__edge.selected')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(inspector).toContainText('In this manifest');
  await expect(map.locator('.react-flow__edge.selected')).toHaveCount(0);
  await page.keyboard.press('f');
  await expect(map.locator('.react-flow__node-system')).toHaveCount(12);
});

test('filters the endpoints table and inspects a row', async ({ page }) => {
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Endpoints' })
    .click();
  await expect(page.getByRole('heading', { name: 'Endpoints', level: 1 })).toBeVisible();
  await expect(page.getByRole('row')).toHaveCount(11); // header + 10
  await page.getByLabel('Method').selectOption('POST');
  await expect(page.getByText('3 of 10')).toBeVisible();
  await page.getByLabel('Filter endpoints').fill('orders');
  await page.getByRole('cell', { name: /POST\s*\/orders/ }).click();
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText(
    'api.orders.create',
  );
  await page.screenshot({ path: 'test-results/endpoints.png' });
});

test('summarises the stack and links tech to nodes', async ({ page }) => {
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Stack' })
    .click();
  await expect(page.getByRole('heading', { name: 'Stack', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Databases' })).toBeVisible();
  await expect(page.getByText('An open-source relational database.')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Postgres' }).first().click();
  await expect(
    page.getByRole('complementary', { name: 'Inspector' }).getByRole('heading', { level: 2 }),
  ).toHaveText('Postgres');
  await page.screenshot({ path: 'test-results/stack.png', fullPage: true });
});

test('lists issues by severity and links them to nodes', async ({ page }) => {
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Issues' })
    .click();
  await expect(page.getByRole('heading', { name: /Medium/ })).toBeVisible();
  await expect(
    page.getByText('One Redis instance holds sessions, carts and the job queue'),
  ).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Redis' }).click();
  await expect(
    page.getByRole('complementary', { name: 'Inspector' }).getByRole('heading', { level: 2 }),
  ).toHaveText('Redis');
});

test('settings explains environments and auth', async ({ page }) => {
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Settings' })
    .click();
  await expect(page.getByText('The manifest has no problems.')).toBeVisible();
  await expect(
    page.getByText('Locked: nothing runs until you unlock it by typing its name.'),
  ).toBeVisible();
  await expect(page.getByText('Signs in with api.auth.login.')).toBeVisible();
  await page.screenshot({ path: 'test-results/settings.png' });
});

const unknownKey = (file: string) => ({
  code: 'SS101',
  severity: 'error',
  message: 'Unknown key "endpionts".',
  hint: 'Did you mean "endpoints"?',
  path: ['nodes', 'api', 'endpionts'],
  file,
  line: 41,
  column: 5,
});

test('keeps the last good map when the manifest breaks', async ({ page }) => {
  await page.route('**/api/workspace', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: { ...body, stale: true, diagnostics: [unknownKey(body.path)] },
    });
  });
  await page.reload();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The manifest has 1 error.');
  await expect(alert).toContainText('systemscope.yaml:41:5');
  await expect(page.getByTestId('map').locator('.react-flow__node-system')).toHaveCount(12);
  await page.screenshot({ path: 'test-results/stale.png' });
  await alert.getByRole('button', { name: 'See all problems' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('main')).toContainText('Did you mean "endpoints"?');
});

test('explains a manifest that never loaded', async ({ page }) => {
  await page.route('**/api/workspace', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: { ...body, manifest: undefined, stale: false, diagnostics: [unknownKey(body.path)] },
    });
  });
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'The manifest could not be loaded' }),
  ).toBeVisible();
  await expect(page.getByRole('main')).toContainText('systemscope.yaml:41:5');
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText(
    'Nothing to inspect until the manifest loads.',
  );
  await page.screenshot({ path: 'test-results/broken.png' });
});

test('switches between dark and light and remembers the choice', async ({ page }) => {
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Switch to the light theme' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(page.getByTestId('map').locator('.react-flow')).toHaveClass(/light/);
  await page.screenshot({ path: 'test-results/light.png' });
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Settings' })
    .click();
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
  await page.getByRole('radio', { name: 'Dark' }).check();
  await expect(html).toHaveAttribute('data-theme', 'dark');
});

test('jumps anywhere with the command palette', async ({ page }) => {
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await page
    .getByRole('navigation', { name: 'Pages' })
    .getByRole('link', { name: 'Stack' })
    .click();
  await page.keyboard.press('Control+k');
  await expect(palette).toBeVisible();
  await page.keyboard.type('post ord');
  await expect(palette.getByRole('option').first()).toContainText('POST /orders');
  await page.screenshot({ path: 'test-results/palette.png' });
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(page).toHaveURL(/\/$/);
  await expect(inspector).toContainText('api.orders.create');
  await expect(page.getByTestId('map').locator('.react-flow__node.selected')).toContainText(
    'Shop API',
  );

  await page.getByRole('button', { name: 'Search' }).click();
  await expect(palette).toBeVisible();
  await page.keyboard.type('issues');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/issues$/);
  await expect(palette).toBeHidden();

  await page.keyboard.press('Control+k');
  await page.keyboard.type('zzzz');
  await expect(palette).toContainText('Nothing matches “zzzz”.');
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
});

test('copies the map as Mermaid from the palette', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await expect(page.getByTestId('map').locator('.react-flow__node-system')).toHaveCount(12);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('mermaid');
  await page.keyboard.press('Enter');
  // The palette closes, so a message says what happened.
  await expect(page.getByTestId('toast')).toHaveText(
    'Copied the map as a Mermaid chart. Paste it into a README or an issue, and GitHub draws it.',
  );
  const chart = await page.evaluate(() => navigator.clipboard.readText());
  expect(chart.startsWith('```mermaid\n---\ntitle: "Demo Shop"\n---\nflowchart LR\n')).toBe(true);
  expect(chart).toContain('n_api["Shop API<br/>TypeScript, Node.js, Express"]');
  expect(chart).toContain('n_jobs -.->|"Redis: order.created"| n_worker');
  expect(chart.endsWith('```\n')).toBe(true);
  await page.screenshot({ path: 'test-results/mermaid-toast.png' });
});

test('works the map from the keyboard', async ({ page }) => {
  const map = page.getByTestId('map');
  await expect(map.locator('.react-flow__node-system')).toHaveCount(12);
  // The parts are the map's tab stops. Arrows are reached from each part's connections in the
  // inspector, and groups from the palette, so they are not.
  await expect(map.locator('.react-flow__node-system[tabindex="0"]')).toHaveCount(12);
  await expect(map.locator('.react-flow__edge[tabindex="0"]')).toHaveCount(0);
  await expect(map.locator('.react-flow__node-frame[tabindex="0"]')).toHaveCount(0);
  // Names a screen reader can say.
  await expect(map.locator('.react-flow__edge').first()).toHaveAttribute(
    'aria-label',
    'Web shop to Shop API, HTTP',
  );
  const api = map.getByRole('group', { name: 'Shop API, service' });
  await page.keyboard.press('Tab');
  await api.focus();
  // The focused part shows a ring, as every other control does.
  await expect(api.locator('.node-card')).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(api).toHaveClass(/selected/);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(inspector).toContainText('Expected speed');
  // From there, the keyboard reaches each of its arrows.
  await inspector
    .getByRole('button', { name: /Postgres/ })
    .first()
    .press('Enter');
  await expect(map.locator('.react-flow__edge.selected')).toHaveAttribute(
    'aria-label',
    'Shop API to Postgres, SQL',
  );
});

test('turns nodes into name-only chips when zoomed far out', async ({ page }) => {
  const map = page.getByTestId('map');
  await expect(map.locator('.react-flow__node-system')).toHaveCount(12);
  await expect(map.locator('.node-card--chip')).toHaveCount(0);
  const zoomOut = page.getByRole('button', { name: /zoom out/i });
  for (let i = 0; i < 4; i++) await zoomOut.click();
  await expect(map.locator('.node-card--chip')).toHaveCount(12);
  await page.screenshot({ path: 'test-results/chips.png' });
  await page.keyboard.press('f');
  await expect(map.locator('.node-card--chip')).toHaveCount(0);
});

test('redraws within a second when the manifest is saved', async ({ page }) => {
  // The demo server runs on a temporary copy, so the test can edit the real file.
  const { path } = (await (await page.request.get('/api/workspace')).json()) as { path: string };
  const original = await readFile(path, 'utf8');
  const map = page.getByTestId('map');
  await expect(map.getByText('Shop API', { exact: true })).toBeVisible();
  try {
    await writeFile(path, original.replace('label: Shop API', 'label: Shop API v2'));
    await expect(map.getByText('Shop API v2', { exact: true })).toBeVisible({ timeout: 1_000 });
    // A broken save keeps the last good map and says what is wrong.
    await writeFile(path, original.replace('label: Shop API', 'label: [Shop API'));
    await expect(page.getByRole('alert')).toContainText('The manifest has', { timeout: 1_000 });
    await expect(map.getByText('Shop API v2', { exact: true })).toBeVisible();
  } finally {
    await writeFile(path, original);
  }
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(map.getByText('Shop API', { exact: true })).toBeVisible();
});

test('chooses the environment and says when it is read-only or locked', async ({ page }) => {
  const picker = page.getByRole('combobox', { name: 'Environment' });
  await expect(picker).toHaveValue('local');
  await picker.selectOption('staging');
  await expect(page.getByRole('banner')).toContainText('read-only');
  await picker.selectOption('production');
  await expect(page.getByRole('banner')).toContainText('locked');
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Environment' })).toHaveValue('production');
  await page.getByRole('combobox', { name: 'Environment' }).selectOption('local');
});
