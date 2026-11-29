import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

/** The demo's manifest on disk: each test edits it through the page and puts it back after. */
let manifestPath = '';
let original = '';

const label = async (page: Page) => {
  const workspace = await (await page.request.get('/api/workspace')).json();
  return workspace.manifest?.nodes?.api?.label as string | undefined;
};

/** Someone else edits the file, as an editor or an agent would. */
async function changeOutside(page: Page, from: string, to: string) {
  writeFileSync(manifestPath, readFileSync(manifestPath, 'utf8').replace(from, to));
  await expect.poll(() => label(page)).toBe(to.replace('    label: ', ''));
}

test.beforeEach(async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  const workspace = await (await page.request.get('/api/workspace')).json();
  manifestPath = workspace.path;
  original = readFileSync(manifestPath, 'utf8');
  await page.getByTestId('map').waitFor();
});

test.afterEach(async ({ page }) => {
  writeFileSync(manifestPath, original);
  rmSync(join(dirname(manifestPath), 'systemscope.layout.json'), { force: true });
  await expect.poll(() => label(page)).toBe('Shop API');
});

test('adds a part, joins it to the API, saves, and the map still has it after a reload', async ({
  page,
}) => {
  await page.keyboard.press('e');
  await page.getByRole('button', { name: 'Add part' }).click();
  const name = page.getByRole('textbox', { name: 'Label' });
  await name.fill('Ledger');
  await name.press('Enter');
  await page.getByRole('combobox', { name: 'Kind' }).selectOption('database');
  // Fit the map, so both ends of the new arrow are in view.
  await page.keyboard.press('f');
  const from = page.locator('.react-flow__node[data-id="api"] .react-flow__handle.source');
  const to = page.locator('.react-flow__node[data-id="new-part"] .react-flow__handle.target');
  await expect(to).toBeVisible();
  await from.dragTo(to);
  await expect(page.getByRole('group', { name: 'Editing the map' })).toContainText(
    '4 unsaved changes',
  );

  await page.keyboard.press('Control+s');
  const dialog = page.getByRole('dialog', { name: 'Save changes' });
  await expect(dialog).toContainText('to: new-part');
  await expect(dialog).toContainText('label: Ledger');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();

  const saved = readFileSync(manifestPath, 'utf8');
  expect(saved).toContain('  new-part:\n    kind: database\n    label: Ledger\n');
  expect(saved).toMatch(/to: new-part, protocol: sql|to: new-part\n\s+protocol: sql/);
  await page.reload();
  await expect(page.locator('.react-flow__node[data-id="new-part"]')).toContainText('Ledger');
  await expect(page.locator('.react-flow__edge[data-id="api->new-part"]')).toHaveCount(1);
});

test('when someone else changed the same thing, keeps mine or uses theirs', async ({ page }) => {
  await page.keyboard.press('e');
  await page.locator('.react-flow__node[data-id="api"]').click();
  const name = page.getByRole('textbox', { name: 'Label' });
  const dialog = page.getByRole('dialog', { name: 'Save changes' });

  // Keep mine: their label is replaced by mine.
  await name.fill('Mine');
  await name.press('Enter');
  await changeOutside(page, '    label: Shop API', '    label: Theirs');
  await page.keyboard.press('Control+s');
  await expect(dialog).toContainText('Someone else changed this while you edited.');
  await expect(dialog).toContainText('nodes.api.label');
  await dialog.getByRole('button', { name: 'Keep mine' }).click();
  await expect(dialog).toContainText('label: Mine');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(readFileSync(manifestPath, 'utf8')).toContain('    label: Mine\n');

  // Use theirs: my change is dropped, theirs stays.
  await name.fill('Mine again');
  await name.press('Enter');
  await changeOutside(page, '    label: Mine', '    label: Theirs again');
  await page.keyboard.press('Control+s');
  await expect(dialog).toContainText('Someone else changed this while you edited.');
  await dialog.getByRole('button', { name: 'Use theirs' }).click();
  await expect(dialog).toBeHidden();
  await expect(name).toHaveValue('Theirs again');
  expect(readFileSync(manifestPath, 'utf8')).toContain('    label: Theirs again\n');
  await expect(page.getByRole('group', { name: 'Editing the map' })).toContainText(
    'No changes yet',
  );
});

test('saves a Console call as a test, and shows it in the diff first', async ({
  page,
  baseURL,
}) => {
  // Calls need a trusted workspace; trusting again is harmless.
  await page.request.post('/api/trust', {
    headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
    data: {},
  });
  await page.goto('/console?endpoint=api.products.list');
  await page.getByRole('button', { name: 'Send' }).click();
  const answer = page.getByRole('region', { name: 'Answer' });
  await expect(answer).toContainText('200');
  await answer.getByRole('button', { name: 'Save as test' }).click();
  await answer.getByRole('button', { name: /Latency test/ }).click();
  await expect(answer.getByRole('status').filter({ hasText: 'Added' })).toContainText(
    'tests.api-products-list-latency',
  );

  // The Console fills in the endpoint's example query; the test keeps what was sent.
  const line =
    '  api-products-list-latency: { type: latency, target: api.products.list, env: [local], query: { page: "1" } }';
  await page.keyboard.press('Control+s');
  const dialog = page.getByRole('dialog', { name: 'Save changes' });
  await expect(dialog).toContainText(line.trim());
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(readFileSync(manifestPath, 'utf8')).toContain(`${line}\n`);
});

test('moves a part with the arrow keys, and keeps it there', async ({ page }) => {
  const card = page.locator('.react-flow__node[data-id="api"]');
  const before = await card.boundingBox();
  if (!before) throw new Error('The API card is not on screen.');
  await page.keyboard.press('e');
  await card.focus();
  await page.keyboard.press('Enter');
  await expect(card).toHaveClass(/selected/);
  for (let press = 0; press < 8; press += 1) await page.keyboard.press('ArrowDown');
  // Saved once the keys go quiet, as a drag is saved when it ends.
  const layout = join(dirname(manifestPath), 'systemscope.layout.json');
  await expect.poll(() => existsSync(layout)).toBe(true);
  expect(Object.keys(JSON.parse(readFileSync(layout, 'utf8')).nodes)).toEqual(['api']);
  await page.reload();
  const moved = await card.boundingBox();
  expect(Math.round((moved?.y ?? 0) - before.y)).toBeGreaterThan(20);
});

test('moves a part, keeps it there after a reload, and tidies up again', async ({ page }) => {
  const card = page.locator('.react-flow__node[data-id="api"]');
  const before = await card.boundingBox();
  if (!before) throw new Error('The API card is not on screen.');
  await page.keyboard.press('e');
  await page.mouse.move(before.x + 60, before.y + 20);
  await page.mouse.down();
  await page.mouse.move(before.x + 60, before.y + 80, { steps: 8 });
  await page.mouse.up();
  const layout = join(dirname(manifestPath), 'systemscope.layout.json');
  await expect.poll(() => existsSync(layout)).toBe(true);
  const saved = JSON.parse(readFileSync(layout, 'utf8'));
  expect(Object.keys(saved.nodes)).toEqual(['api']);

  await page.reload();
  const moved = await card.boundingBox();
  expect(Math.round((moved?.y ?? 0) - before.y)).toBeGreaterThan(30);

  await page.keyboard.press('e');
  await page.getByRole('button', { name: 'Tidy up' }).click();
  await expect.poll(() => JSON.parse(readFileSync(layout, 'utf8')).nodes).toEqual({});
  await page.reload();
  const back = await card.boundingBox();
  expect(Math.abs((back?.y ?? 0) - before.y)).toBeLessThan(2);
});
