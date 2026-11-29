import type { K6ExportPayload } from '@systemscope/spec';
import type { Hono } from 'hono';
import { exportK6 } from '../export/k6.ts';
import type { Workspace } from './workspace.ts';

/** A file name from the manifest's name and the environment: `demo-shop-local-k6.js`. */
function fileName(name: string, env: string): string {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  return `${slug(name) || 'systemscope'}-${slug(env)}-k6.js`;
}

/**
 * `GET /api/export/k6?env=local&tests=a,b`: the manifest's load tests as a k6 script, with what
 * it leaves out, as `systemscope export k6` writes it. Without `tests`, every load test. Read-only:
 * nothing is called and no secret is read, so the workspace need not be trusted.
 */
export function registerExportRoutes(app: Hono, workspace: Workspace): void {
  app.get('/api/export/k6', (c) => {
    const loaded = workspace.lastGood;
    if (!loaded?.manifest || !loaded.graph) {
      return c.json({ error: 'The manifest has problems: fix them before exporting.' }, 409);
    }
    const { manifest, graph } = loaded;
    const env = c.req.query('env');
    const environments = manifest.environments ?? {};
    if (!env) return c.json({ error: 'Say which environment the script calls: ?env=…' }, 400);
    if (!Object.hasOwn(environments, env)) {
      return c.json({ error: `There is no environment ${env}.` }, 400);
    }
    const tests = manifest.tests ?? {};
    const asked = c.req
      .query('tests')
      ?.split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    for (const id of asked ?? []) {
      const test = Object.hasOwn(tests, id) ? tests[id] : undefined;
      if (!test) return c.json({ error: `There is no test ${id}.` }, 400);
      if (test.type !== 'load') {
        return c.json({ error: `${id} is a ${test.type} test, not a load test.` }, 400);
      }
    }
    const ids =
      asked && asked.length > 0
        ? asked
        : Object.entries(tests).flatMap(([id, test]) => (test.type === 'load' ? [id] : []));
    if (ids.length === 0) return c.json({ error: 'The manifest has no load tests.' }, 400);
    const { script, notes } = exportK6(manifest, graph, ids, env);
    const payload: K6ExportPayload = { script, notes, filename: fileName(manifest.name, env) };
    return c.json(payload);
  });
}
