import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { EventHub } from '../src/runner/events.ts';
import { LAYOUT_FILE } from '../src/runner/layout-routes.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';

const PORT = 7703;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MAP = 'version: 1\nname: Shop\nnodes:\n  api: { kind: service }\n  web: { kind: frontend }\n';

const made: string[] = [];
const open: Workspace[] = [];
afterEach(async () => {
  for (const ws of open.splice(0)) ws.close();
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function runner() {
  const dir = await mkdtemp(join(tmpdir(), 'ss-runner-layout-'));
  made.push(dir);
  await writeFile(join(dir, 'systemscope.yaml'), MAP);
  const workspace = new Workspace(join(dir, 'systemscope.yaml'), new EventHub(), {
    debounceMs: 60_000,
  });
  open.push(workspace);
  await workspace.load();
  const sessions = createSessions(PORT, 'layout-token');
  const app = createApp({
    port: PORT,
    manifestPath: join(dir, 'systemscope.yaml'),
    sessions,
    workspace,
  });
  const login = await app.request(`${ORIGIN}/?token=layout-token`);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const send = async (method: string, body?: unknown) => {
    const res = await app.request(`${ORIGIN}/api/layout`, {
      method,
      headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { dir, file: join(dir, LAYOUT_FILE), send };
}

describe('where people put the parts of the map', () => {
  it('saves positions of parts the manifest has, rounded, and reads them back', async () => {
    const r = await runner();
    expect(await r.send('GET')).toEqual({ status: 200, body: { nodes: {} } });
    const saved = await r.send('PUT', {
      nodes: { web: { x: 40.4, y: -12.6 }, api: { x: 300, y: 10 }, ghost: { x: 1, y: 1 } },
    });
    expect(saved).toEqual({
      status: 200,
      body: { nodes: { api: { x: 300, y: 10 }, web: { x: 40, y: -13 } } },
    });
    expect(JSON.parse(await readFile(r.file, 'utf8'))).toEqual({ version: 1, ...saved.body });
    expect((await r.send('GET')).body).toEqual(saved.body);
  });

  it('refuses a layout it cannot use, and lays out again when the file is broken', async () => {
    const r = await runner();
    const bad = await r.send('PUT', { nodes: { api: { x: 'left', y: 0 } } });
    expect(bad.status).toBe(400);
    expect(String(bad.body.error)).toMatch(/^The layout is not valid: nodes\.api\.x: /);
    await writeFile(r.file, '{ not json');
    expect(await r.send('GET')).toEqual({ status: 200, body: { nodes: {} } });
  });
});

describe('a layout file that is a link', () => {
  it('is neither read nor written through', async () => {
    const { dir, file, send } = await runner();
    const precious = join(dir, 'authorized_keys');
    await writeFile(precious, '{ "nodes": { "api": { "x": 1, "y": 2 } } }\n');
    await symlink(precious, file);
    expect((await send('GET')).body).toEqual({ nodes: {} });
    const saved = await send('PUT', { nodes: { api: { x: 10, y: 20 } } });
    expect(saved.status).toBe(409);
    expect(String(saved.body.error)).toContain('is a link');
    expect(await readFile(precious, 'utf8')).toBe('{ "nodes": { "api": { "x": 1, "y": 2 } } }\n');
  });
});
