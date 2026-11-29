import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { EventHub } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';

const PORT = 7704;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MAP = [
  'version: 1',
  'name: Demo Shop',
  'nodes:',
  '  api:',
  '    kind: service',
  '    endpoints:',
  '      list: { method: GET, path: /products }',
  'environments:',
  '  local: { kind: local, urls: { api: "http://127.0.0.1:4001" } }',
  '  prod: { kind: production, urls: { api: "https://api.example.com" } }',
  'tests:',
  '  up: { type: health, target: api }',
  '  busy: { type: load, target: api.list, profile: { rps: 5, duration: 10s } }',
].join('\n');

const made: string[] = [];
const open: Workspace[] = [];
afterEach(async () => {
  for (const ws of open.splice(0)) ws.close();
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function runner(map = MAP) {
  const dir = await mkdtemp(join(tmpdir(), 'ss-runner-export-'));
  made.push(dir);
  await writeFile(join(dir, 'systemscope.yaml'), map);
  const workspace = new Workspace(join(dir, 'systemscope.yaml'), new EventHub(), {
    debounceMs: 60_000,
  });
  open.push(workspace);
  await workspace.load();
  const app = createApp({
    port: PORT,
    manifestPath: join(dir, 'systemscope.yaml'),
    sessions: createSessions(PORT, 'export-token'),
    workspace,
  });
  const login = await app.request(`${ORIGIN}/?token=export-token`);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return async (query: string) => {
    const res = await app.request(`${ORIGIN}/api/export/k6${query}`, { headers: { cookie } });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
}

describe('GET /api/export/k6', () => {
  it('writes every load test as a k6 script for an environment, production included', async () => {
    const get = await runner();
    const { status, body } = await get('?env=prod');
    expect(status).toBe(200);
    expect(body.filename).toBe('demo-shop-prod-k6.js');
    expect(body.notes).toEqual([]);
    expect(body.script).toContain('export function run_busy(session)');
    expect(body.script).toContain('`https://api.example.com/products`');
    expect((await get('?env=local&tests=busy')).status).toBe(200);
  });

  it('says what is wrong with a request', async () => {
    const get = await runner();
    expect(await get('')).toEqual({
      status: 400,
      body: { error: 'Say which environment the script calls: ?env=…' },
    });
    expect(await get('?env=__proto__')).toEqual({
      status: 400,
      body: { error: 'There is no environment __proto__.' },
    });
    expect(await get('?env=local&tests=nope')).toEqual({
      status: 400,
      body: { error: 'There is no test nope.' },
    });
    expect(await get('?env=local&tests=constructor')).toEqual({
      status: 400,
      body: { error: 'There is no test constructor.' },
    });
    expect(await get('?env=local&tests=up')).toEqual({
      status: 400,
      body: { error: 'up is a health test, not a load test.' },
    });
  });

  it('says when there is nothing to export', async () => {
    const get = await runner(MAP.replace(/\n {2}busy:.*$/m, ''));
    expect(await get('?env=local')).toEqual({
      status: 400,
      body: { error: 'The manifest has no load tests.' },
    });
  });

  it('needs the session, like the rest of the API', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-runner-export-'));
    made.push(dir);
    await writeFile(join(dir, 'systemscope.yaml'), MAP);
    const workspace = new Workspace(join(dir, 'systemscope.yaml'), new EventHub(), {
      debounceMs: 60_000,
    });
    open.push(workspace);
    await workspace.load();
    const app = createApp({
      port: PORT,
      manifestPath: join(dir, 'systemscope.yaml'),
      sessions: createSessions(PORT, 'export-token'),
      workspace,
    });
    expect((await app.request(`${ORIGIN}/api/export/k6?env=local`)).status).toBe(401);
  });
});
