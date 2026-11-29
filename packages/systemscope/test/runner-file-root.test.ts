import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { CallService } from '../src/runner/calls.ts';
import { EventHub } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';
import { TrustStore } from '../src/trust/store.ts';

// A map whose project.root points somewhere else must not read files from there: that folder is
// the manifest's to choose, and could be any folder at all (/proc/self, ~/.aws).

const PORT = 7361;
const ORIGIN = `http://127.0.0.1:${PORT}`;
// Built at run time, so the secret scanner never sees a literal.
const CODE_SECRET = ['code', 'folder', 'secret'].join('-');
const MAP_VALUE = ['map', 'folder', 'value'].join('-');

let api: Server;
let dir: string;
let workspace: Workspace;
let app: ReturnType<typeof createApp>;
let cookie = '';
const received: string[] = [];

beforeAll(async () => {
  api = createServer((req, res) => {
    received.push(String(req.headers['x-token'] ?? ''));
    req.resume();
    req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  dir = await realpath(await mkdtemp(join(tmpdir(), 'ss-file-root-')));
  await mkdir(join(dir, 'code'));
  await mkdir(join(dir, 'map'));
  await writeFile(join(dir, 'code', 'token.txt'), CODE_SECRET);
  await writeFile(join(dir, 'map', 'token.txt'), MAP_VALUE);
  await writeFile(
    join(dir, 'map', 'systemscope.yaml'),
    [
      'version: 1',
      'name: Elsewhere',
      'project: { root: ../code }',
      'nodes:',
      '  api:',
      '    kind: service',
      '    endpoints:',
      '      beside: { method: GET, path: /beside, headers: { X-Token: "${file:token.txt}" } }',
      '      code: { method: GET, path: /code, headers: { X-Token: "${file:../code/token.txt}" } }',
      'environments:',
      `  local: { kind: local, urls: { api: "${base}" } }`,
      '',
    ].join('\n'),
  );
  const hub = new EventHub();
  workspace = new Workspace(join(dir, 'map', 'systemscope.yaml'), hub, { debounceMs: 20 });
  await workspace.load();
  const calls = new CallService({
    workspace,
    trust: new TrustStore(join(dir, 'config', 'trust.json')),
    allowFiles: [],
    hub,
    dataDir: join(dir, 'map', '.systemscope'),
  });
  app = createApp({
    port: PORT,
    manifestPath: join(dir, 'map', 'systemscope.yaml'),
    sessions: createSessions(PORT, 'root-token'),
    hub,
    workspace,
    calls,
  });
  const login = await app.request(`${ORIGIN}/?token=root-token`);
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
});

afterAll(async () => {
  workspace.close();
  api.closeAllConnections();
  await new Promise((resolve) => api.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

async function call(path: string, body: unknown) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('files are read beside the manifest, wherever project.root points', () => {
  it('shows that folder in the trust prompt', async () => {
    const trusted = await call('/api/trust', {});
    expect(trusted.body.reach).toMatchObject({ fileRoot: join(dir, 'map') });
  });

  it('reads a file beside the manifest', async () => {
    const res = await call('/api/requests', { env: 'local', endpoint: 'api.beside' });
    expect(res.body).toMatchObject({ status: 'passed' });
    expect(received).toContain(MAP_VALUE);
  });

  it('refuses a file in the code folder, and sends nothing', async () => {
    const before = received.length;
    const res = await call('/api/requests', { env: 'local', endpoint: 'api.code' });
    expect(JSON.stringify(res.body)).toContain("outside the manifest's folder");
    expect(received.length).toBe(before);
    expect(received).not.toContain(CODE_SECRET);
  });
});
