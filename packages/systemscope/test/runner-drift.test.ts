import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DriftPayload } from '@systemscope/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { EventHub } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';

const PORT = 7701;
const made: string[] = [];
const open: Workspace[] = [];
afterEach(async () => {
  for (const ws of open.splice(0)) ws.close();
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function runner(files: Record<string, string>, drift?: false) {
  const dir = await mkdtemp(join(tmpdir(), 'ss-runner-drift-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  const workspace = new Workspace(join(dir, 'systemscope.yaml'), new EventHub());
  open.push(workspace);
  await workspace.load();
  const sessions = createSessions(PORT, 'drift-token');
  const app = createApp({
    port: PORT,
    manifestPath: join(dir, 'systemscope.yaml'),
    sessions,
    workspace,
    ...(drift === false ? { drift } : {}),
  });
  const login = await app.request(`http://127.0.0.1:${PORT}/?token=drift-token`);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return {
    dir,
    get: (path: string) => app.request(`http://127.0.0.1:${PORT}${path}`, { headers: { cookie } }),
  };
}

const CODE = {
  'api/src/app.ts': [
    "import express from 'express';",
    'const app = express();',
    "app.get('/health', (req, res) => res.send('ok'));",
    "app.get('/users/:id', (req, res) => res.json({}));",
    'export default app;',
  ].join('\n'),
};
const MAP = [
  'version: 1',
  'name: Shop',
  'nodes:',
  '  api:',
  '    kind: service',
  '    tech: [typescript, express]',
  '    code: api',
  '    endpoints:',
  '      health: { method: GET, path: /health }',
  '',
].join('\n');

describe('GET /api/drift', () => {
  it('compares the map with the code, as check does', async () => {
    const { get } = await runner({ ...CODE, 'systemscope.yaml': MAP });
    const res = await get('/api/drift');
    expect(res.status).toBe(200);
    const body = (await res.json()) as DriftPayload;
    expect(body.compared).toEqual({ nodes: 1, routes: 2 });
    expect(body.items.map((i) => [i.kind, i.severity, i.suggestion?.yaml])).toEqual([
      [
        'endpoint-missing-in-map',
        'error',
        'users.get: { method: GET, path: "/users/{id}", evidence: "api/src/app.ts:4", confidence: confirmed }',
      ],
    ]);
  });

  it('leaves out what the manifest ignores and what the baseline knows', async () => {
    const ignoring = MAP.replace('nodes:', 'drift:\n  ignore: ["api/src/**"]\nnodes:');
    const { get } = await runner({ ...CODE, 'systemscope.yaml': ignoring });
    const body = (await (await get('/api/drift')).json()) as DriftPayload;
    expect(body.items).toEqual([]);
    expect(body.ignored).toBe(1);
  });

  it('keeps a recent scan, and scans again when asked to', async () => {
    const { dir, get } = await runner({ ...CODE, 'systemscope.yaml': MAP });
    expect(((await (await get('/api/drift')).json()) as DriftPayload).items).toHaveLength(1);
    await writeFile(
      join(dir, 'api/src/app.ts'),
      `${CODE['api/src/app.ts']}\napp.post('/orders', (req, res) => res.json({}));\n`,
    );
    expect(((await (await get('/api/drift')).json()) as DriftPayload).items).toHaveLength(1);
    expect(((await (await get('/api/drift?fresh=1')).json()) as DriftPayload).items).toHaveLength(
      2,
    );
  });

  it('is not there for a project with no code, like the demo', async () => {
    const { get } = await runner({ 'systemscope.yaml': MAP }, false);
    expect((await get('/api/drift')).status).toBe(404);
  });

  it('refuses to compare a manifest that has problems', async () => {
    const { get } = await runner({
      ...CODE,
      'systemscope.yaml': 'version: 1\nname: Shop\nnodes:\n  api: { kind: nope }\n',
    });
    expect((await get('/api/drift')).status).toBe(409);
  });
});
