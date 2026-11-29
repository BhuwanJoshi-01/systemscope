import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

// Every page, in both themes, checked with axe against WCAG 2.1 A and AA. A violation fails the
// test with what broke, where, and how axe says to fix it.

const PAGES = [
  { path: '/', ready: (page: Page) => page.locator('.react-flow__node-system').first() },
  { path: '/endpoints', ready: (page: Page) => page.getByRole('table') },
  {
    path: '/console?endpoint=api.products.list',
    ready: (page: Page) => page.getByRole('button', { name: 'Send' }),
  },
  { path: '/flows', ready: (page: Page) => page.getByRole('heading', { level: 1 }) },
  { path: '/tests', ready: (page: Page) => page.getByRole('heading', { level: 1 }) },
  { path: '/load', ready: (page: Page) => page.getByRole('heading', { level: 1 }) },
  { path: '/stack', ready: (page: Page) => page.getByRole('heading', { level: 1 }) },
  { path: '/issues', ready: (page: Page) => page.getByRole('heading', { level: 1 }) },
  { path: '/settings', ready: (page: Page) => page.getByRole('heading', { level: 1 }) },
];

/** States people see on the map that the pages at rest do not show. None calls anything. */
const STATES = [
  {
    name: 'the command palette',
    open: async (page: Page) => {
      await page.keyboard.press('Control+k');
      await page.keyboard.type('post ord');
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await expect(palette.getByRole('option').first()).toContainText('POST /orders');
    },
  },
  {
    name: 'a part in the inspector',
    open: async (page: Page) => {
      await page.getByTestId('map').getByText('Shop API').click();
      await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText(
        'Expected speed',
      );
    },
  },
  {
    name: 'the trust review',
    open: async (page: Page) => {
      await page
        .getByRole('region', { name: 'Workspace trust' })
        .getByRole('button', { name: 'Review and trust' })
        .click();
      await expect(page.getByRole('dialog', { name: 'Trust this workspace' })).toBeVisible();
    },
  },
  {
    name: 'edit mode',
    open: async (page: Page) => {
      await page.keyboard.press('e');
      await expect(page.getByRole('button', { name: 'Add part' })).toBeVisible();
    },
  },
  {
    name: 'the live traces panel',
    open: async (page: Page) => {
      await page.getByRole('button', { name: 'Traces', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Live traces' })).toBeVisible();
    },
  },
  {
    name: 'the runs panel',
    open: async (page: Page) => {
      const runs = page.getByRole('region', { name: 'Runs' });
      await runs.getByRole('button', { name: 'Runs' }).click();
      await expect(runs.getByRole('button', { name: 'Runs' })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
    },
  },
];

async function violations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return results.violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    help: violation.help,
    where: violation.nodes.slice(0, 5).map((node) => ({
      target: node.target.join(' '),
      why: node.failureSummary?.split('\n').slice(1, 3).join(' '),
    })),
  }));
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(`${theme} theme`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('systemscope.theme', value), theme);
      await page.goto(`/?token=${E2E_TOKEN}`);
    });

    for (const { path, ready } of PAGES) {
      test(`${path} has no accessibility violations`, async ({ page }) => {
        await page.goto(path);
        await expect(ready(page)).toBeVisible();
        expect(await violations(page)).toEqual([]);
      });
    }

    for (const { name, open } of STATES) {
      test(`${name} has no accessibility violations`, async ({ page, baseURL }) => {
        // The trust review shows only while the workspace is not trusted, as when the demo starts.
        await page.request.delete('/api/trust', {
          headers: { origin: baseURL ?? '', 'content-type': 'application/json' },
          data: {},
        });
        await page.goto('/');
        await expect(page.locator('.react-flow__node-system').first()).toBeVisible();
        await open(page);
        expect(await violations(page)).toEqual([]);
      });
    }
  });
}
