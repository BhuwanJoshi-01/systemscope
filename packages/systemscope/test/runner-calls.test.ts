import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { CallService, parseCallRequest } from '../src/runner/calls.ts';
import { EventHub } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';
import { TrustStore } from '../src/trust/store.ts';

const PORT = 7357;
const ORIGIN = `http://127.0.0.1:${PORT}`;

let api: Server;
let base: string;
let project: string;
let workspace: Workspace;
let hub: EventHub;
let app: ReturnType<typeof createApp>;
let cookie = '';

beforeAll(async () => {
  api = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(req.url === '/orders' ? 201 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  project = await realpath(await mkdtemp(join(tmpdir(), 'ss-runner-calls-')));
  await writeFile(
    join(project, 'systemscope.yaml'),
    [
      'version: 1',
      'name: Calls',
      'nodes:',
      '  api:',
      '    kind: service',
      '    endpoints:',
      '      health: { method: GET, path: /health }',
      '      orders.create: { method: POST, path: /orders }',
      'environments:',
      `  local: { kind: local, urls: { api: "${base}" } }`,
      `  shared: { kind: staging, urls: { api: "${base}" } }`,
      '',
    ].join('\n'),
  );
  hub = new EventHub();
  workspace = new Workspace(join(project, 'systemscope.yaml'), hub, { debounceMs: 20 });
  await workspace.load();
  const calls = new CallService({
    workspace,
    trust: new TrustStore(join(project, 'config', 'trust.json')),
    allowFiles: [],
    hub,
    dataDir: join(project, '.systemscope'),
  });
  const sessions = createSessions(PORT, 'test-token');
  app = createApp({
    port: PORT,
    manifestPath: join(project, 'systemscope.yaml'),
    sessions,
    hub,
    workspace,
    calls,
  });
  const login = await app.request(`${ORIGIN}/?token=test-token`);
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
});

afterAll(async () => {
  workspace.close();
  api.closeAllConnections();
  await new Promise((resolve) => api.close(resolve));
  await rm(project, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const published = () => hub.since(0).map((event) => event.type);

describe('runner call API', () => {
  it('reports what the workspace would reach, untrusted at first', async () => {
    const res = await call('GET', '/api/trust');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ trusted: false, reach: { hosts: [new URL(base).host] } });
  });

  it('makes no calls before the workspace is trusted', async () => {
    const res = await call('POST', '/api/requests', { env: 'local', endpoint: 'api.health' });
    expect(res).toMatchObject({ status: 403, body: { code: 'untrusted' } });
  });

  it('trusts the workspace and says so on the live stream', async () => {
    const res = await call('POST', '/api/trust', {});
    expect(res.body).toMatchObject({ trusted: true });
    expect(published()).toContain('trust.changed');
  });

  it('runs a call and streams its progress', async () => {
    const res = await call('POST', '/api/requests', { env: 'local', endpoint: 'api.health' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'request', status: 'passed', env: 'local' });
    expect(published()).toEqual(expect.arrayContaining(['run.started', 'run.finished']));
  });

  it('asks before changing data, with 428, then sends the confirmed call', async () => {
    const asked = await call('POST', '/api/requests', {
      env: 'shared',
      endpoint: 'api.orders.create',
    });
    expect(asked.status).toBe(428);
    expect(asked.body).toMatchObject({
      reason: 'POST /orders can change data in shared. Send it?',
    });
    const sent = await call('POST', '/api/requests', {
      env: 'shared',
      endpoint: 'api.orders.create',
      confirm: asked.body.confirmId,
    });
    expect(sent).toMatchObject({ status: 200, body: { status: 'passed' } });
  });

  it('explains bad calls with 400', async () => {
    expect(await call('POST', '/api/requests', { endpoint: 'api.health' })).toEqual({
      status: 400,
      body: { error: 'Say which environment to call: "env".' },
    });
    expect(
      (await call('POST', '/api/requests', { env: 'local', endpoint: 'api.helth' })).body,
    ).toEqual({
      error: 'There is no endpoint api.helth. Did you mean api.health?',
    });
  });

  it('unlocks only when the name is typed exactly', async () => {
    expect((await call('POST', '/api/unlock', { env: 'shared', name: 'Shared' })).status).toBe(400);
    expect(await call('POST', '/api/unlock', { env: 'shared', name: 'shared' })).toEqual({
      status: 200,
      body: { env: 'shared', unlocked: true },
    });
    expect((await call('POST', '/api/lock', { env: 'shared' })).body).toEqual({
      env: 'shared',
      unlocked: false,
    });
  });

  it('lists stored runs and returns one by id', async () => {
    const { body } = await call('GET', '/api/runs?limit=10');
    const runs = body.runs as { id: string; status: string }[];
    expect(runs.length).toBeGreaterThanOrEqual(2);
    const one = await call('GET', `/api/runs/${runs[0]?.id}`);
    expect(one.body).toMatchObject({ id: runs[0]?.id });
    expect((await call('GET', '/api/runs/01ARYZ6S41TSV4RRFFQ69G5FAV')).status).toBe(404);
  });

  it('forgets the trust on request', async () => {
    expect((await call('DELETE', '/api/trust', {})).body).toMatchObject({ trusted: false });
  });

  it('only takes changes from the page itself', async () => {
    const res = await app.request(`${ORIGIN}/api/trust`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(403);
  });
});

describe('parseCallRequest', () => {
  it.each([
    [null, 'Send the call as a JSON object.'],
    [{ env: 'local', endpoint: 5 }, '"endpoint" must be text.'],
    [{ env: 'local', params: [] }, '"params" must be an object.'],
    [{ env: 'local', headers: { a: 1 } }, 'Every header value must be text.'],
    [{ env: 'local', examples: 'yes' }, '"examples" must be true or false.'],
    [
      { env: 'local', timeoutMs: 0 },
      '"timeoutMs" must be a whole number of milliseconds from 1 to 120000.',
    ],
  ])('rejects %j', (input, message) => {
    expect(parseCallRequest(input)).toBe(message);
  });

  it('keeps a body that is null or empty', () => {
    expect(parseCallRequest({ env: 'local', node: 'api', path: '/x', body: null })).toEqual({
      env: 'local',
      node: 'api',
      path: '/x',
      body: null,
    });
  });
});
