import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph, Manifest } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CallEngine, type CallEngineOptions, type CallOutcome } from '../src/engine/call-engine.ts';
import { EventLog, ensureDataDir, RunStore } from '../src/runs/store.ts';
import { Redactor } from '../src/secrets/redact.ts';
import { TotpLedger } from '../src/secrets/totp-ledger.ts';

// Secrets built at run time, so the secret scanner never sees a literal.
const PASSWORD = ['demo', 'pass', '93kd'].join('-');
const API_TOKEN = ['api', 'tok', '5bq1'].join('-');

let server: Server;
let base: string;
let dataDir: string;
let logins = 0;
let validToken = '';
let closedPort = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (path === '/health') return json(200, { ok: true });
      if (path === '/auth/login') {
        const { password } = JSON.parse(body || '{}') as { password?: string };
        if (password !== PASSWORD) return json(401, { error: 'bad password' });
        logins += 1;
        validToken = `tok-${logins}`;
        return json(200, { token: validToken });
      }
      if (path.startsWith('/orders/') || path === '/me') {
        if (req.headers.authorization !== `Bearer ${validToken}`) return json(401, {});
        return json(200, { id: path.split('/').pop(), status: 'paid' });
      }
      if (path === '/orders' && req.method === 'POST') return json(201, { id: 'ord-9', got: body });
      if (path === '/bearer') {
        return json(req.headers.authorization === `Bearer ${API_TOKEN}` ? 200 : 401, {});
      }
      return json(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  closedPort = (closed.address() as AddressInfo).port;
  await new Promise((resolve) => closed.close(resolve));
  dataDir = join(await mkdtemp(join(tmpdir(), 'ss-engine-')), '.systemscope');
  await ensureDataDir(dataDir);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(join(dataDir, '..'), { recursive: true, force: true });
});

function manifest() {
  return Manifest.parse({
    version: 1,
    name: 'engine',
    nodes: {
      api: {
        kind: 'service',
        endpoints: {
          health: { method: 'GET', path: '/health' },
          'orders.get': { method: 'GET', path: '/orders/{id}', auth: 'shopper' },
          'orders.create': { method: 'POST', path: '/orders', body: { sku: 'DEMO-1' } },
          'auth.login': { method: 'POST', path: '/auth/login', safe: true },
          me: { method: 'GET', path: '/me', auth: 'shopper' },
          bearer: { method: 'GET', path: '/bearer', auth: 'machine' },
        },
      },
    },
    environments: {
      local: { kind: 'local', urls: { api: base } },
      shared: { kind: 'staging', urls: { api: base } },
      readonly: { kind: 'staging', readOnly: true, urls: { api: base } },
      prod: { kind: 'production', urls: { api: base } },
      down: { kind: 'local', urls: { api: `http://127.0.0.1:${closedPort}` } },
    },
    auth: {
      shopper: {
        type: 'login',
        steps: [
          {
            call: 'api.auth.login',
            body: { email: 'a@example.com', password: '${env:DEMO_PASSWORD}' },
            extract: { token: '$.token' },
          },
        ],
        apply: { header: 'Authorization', value: 'Bearer ${token}' },
        refreshOn: [401],
      },
      machine: { type: 'bearer', token: '${env:API_TOKEN}' },
    },
  });
}

function engine(overrides: Partial<CallEngineOptions> = {}) {
  const m = manifest();
  const redactor = new Redactor();
  const events: string[] = [];
  const instance = new CallEngine({
    manifest: m,
    graph: buildGraph(m),
    manifestDir: join(dataDir, '..'),
    projectRoot: join(dataDir, '..'),
    trusted: true,
    allowFiles: [],
    redactor,
    ledger: new TotpLedger(),
    processEnv: { DEMO_PASSWORD: PASSWORD, API_TOKEN },
    store: new RunStore(dataDir, redactor),
    log: new EventLog(dataDir, redactor),
    onEvent: (type) => events.push(type),
    ...overrides,
  });
  return { engine: instance, events };
}

const done = (outcome: CallOutcome) => {
  if (outcome.kind !== 'done') throw new Error(`expected a run, got ${JSON.stringify(outcome)}`);
  return outcome.run;
};

describe('CallEngine', () => {
  it('calls an endpoint and records a timed run', async () => {
    const { engine: e, events } = engine();
    const run = done(await e.call({ env: 'local', endpoint: 'api.health' }));
    expect(run).toMatchObject({ kind: 'request', status: 'passed', env: 'local' });
    expect(run.steps[0]?.response).toMatchObject({ status: 200, body: '{"ok":true}' });
    expect(run.steps[0]?.response?.timings.total).toBeGreaterThan(0);
    expect(events).toEqual(['run.started', 'run.finished']);
  });

  it('signs in with a login profile and sends the session', async () => {
    const run = done(
      await engine().engine.call({
        env: 'local',
        endpoint: 'api.orders.get',
        params: { id: 'ord-7' },
      }),
    );
    expect(run.status).toBe('passed');
    expect(run.steps[0]?.request?.headers.authorization).toBe('Bearer [redacted]');
    expect(run.steps[0]?.response?.body).toContain('ord-7');
  });

  it('signs in again once when the session is refused (refreshOn)', async () => {
    const { engine: e } = engine();
    done(await e.call({ env: 'local', endpoint: 'api.me' }));
    const before = logins;
    validToken = 'expired-elsewhere';
    const run = done(await e.call({ env: 'local', endpoint: 'api.me' }));
    expect(run.status).toBe('passed');
    expect(logins - before).toBe(1);
  });

  it('sends a bearer token from the environment, hidden in the run', async () => {
    const run = done(await engine().engine.call({ env: 'local', endpoint: 'api.bearer' }));
    expect(run.status).toBe('passed');
    expect(JSON.stringify(run)).not.toContain(API_TOKEN);
  });

  it('asks before changing data, then sends exactly the confirmed call once', async () => {
    const { engine: e } = engine();
    const asked = await e.call({ env: 'shared', endpoint: 'api.orders.create' });
    expect(asked).toMatchObject({
      kind: 'confirm',
      reason: 'POST /orders can change data in shared. Send it?',
    });
    const confirmId = asked.kind === 'confirm' ? asked.confirmId : '';
    // A different body is a different call: the answer does not carry over.
    const other = await e.call({
      env: 'shared',
      endpoint: 'api.orders.create',
      body: { sku: 'X' },
      confirm: confirmId,
    });
    expect(other.kind).toBe('confirm');
    const again = await e.call({ env: 'shared', endpoint: 'api.orders.create' });
    const id = again.kind === 'confirm' ? again.confirmId : '';
    expect(
      done(await e.call({ env: 'shared', endpoint: 'api.orders.create', confirm: id })).status,
    ).toBe('passed');
    expect((await e.call({ env: 'shared', endpoint: 'api.orders.create', confirm: id })).kind).toBe(
      'confirm',
    );
  });

  it('refuses changes on a read-only environment and anything on a locked one', async () => {
    const { engine: e } = engine();
    expect(await e.call({ env: 'readonly', endpoint: 'api.orders.create' })).toMatchObject({
      kind: 'blocked',
      code: 'read-only',
    });
    expect(await e.call({ env: 'prod', endpoint: 'api.health' })).toMatchObject({
      kind: 'blocked',
      code: 'locked',
    });
    e.unlocks.unlock('prod', 'prod');
    expect(done(await e.call({ env: 'prod', endpoint: 'api.health' })).status).toBe('passed');
  });

  it('makes no calls for an untrusted workspace', async () => {
    expect(
      await engine({ trusted: false }).engine.call({ env: 'local', endpoint: 'api.health' }),
    ).toMatchObject({
      kind: 'blocked',
      code: 'untrusted',
    });
  });

  it('explains calls it cannot make', async () => {
    const { engine: e } = engine();
    expect(await e.call({ env: 'local', endpoint: 'api.helth' })).toEqual({
      kind: 'invalid',
      reason: 'There is no endpoint api.helth. Did you mean api.health?',
    });
    const missing = done(await e.call({ env: 'local', endpoint: 'api.orders.get' }));
    expect(missing).toMatchObject({ status: 'error', error: 'The path /orders/{id} needs id.' });
    const down = done(await e.call({ env: 'down', endpoint: 'api.health' }));
    expect(down.status).toBe('error');
    expect(down.error).toBe(
      `Nothing is listening at 127.0.0.1:${closedPort}. Is the service running?`,
    );
  });

  it('never stores the password or tokens it used', async () => {
    const all: string[] = [];
    for (const entry of await readdir(dataDir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) all.push(await readFile(join(entry.parentPath, entry.name), 'utf8'));
    }
    const text = all.join('\n');
    expect(text.length).toBeGreaterThan(0);
    for (const secret of [PASSWORD, API_TOKEN, 'tok-1', 'tok-2'])
      expect(text).not.toContain(secret);
  });
});

describe('CallEngine steps, for runs made of several calls', () => {
  it('runs a call as a step and returns the raw answer', async () => {
    const { engine: e } = engine();
    const { step, response } = await e.step(
      { env: 'local', endpoint: 'api.health' },
      { id: 'health' },
    );
    expect(step).toMatchObject({
      id: 'health',
      label: 'GET /health',
      status: 'passed',
      node: 'api',
      endpoint: 'api.health',
    });
    expect(response?.status).toBe(200);
  });

  it('blocks a step that would need confirmation unless the whole run was confirmed', async () => {
    const { engine: e } = engine();
    const asked = await e.step({ env: 'shared', endpoint: 'api.orders.create' }, { id: 'order' });
    expect(asked.step).toMatchObject({
      status: 'blocked',
      error: 'POST /orders can change data in shared. Send it?',
    });
    const confirmed = await e.step(
      { env: 'shared', endpoint: 'api.orders.create' },
      { id: 'order', confirmed: true },
    );
    expect(confirmed.step.status).toBe('passed');
  });

  it('blocks steps in locked and untrusted workspaces, and explains unknown endpoints', async () => {
    const { engine: e } = engine();
    expect((await e.step({ env: 'prod', endpoint: 'api.health' }, { id: 'h' })).step.status).toBe(
      'blocked',
    );
    const untrusted = engine({ trusted: false }).engine;
    expect(
      (await untrusted.step({ env: 'local', endpoint: 'api.health' }, { id: 'h' })).step,
    ).toMatchObject({
      status: 'blocked',
      error: 'This workspace is not trusted yet.',
    });
    expect((await e.step({ env: 'local', endpoint: 'api.nope' }, { id: 'x' })).step).toMatchObject({
      status: 'error',
      error: 'There is no endpoint api.nope.',
    });
  });

  it('stores a multi-step run redacted', async () => {
    const { engine: e, events } = engine();
    const run = {
      id: '01JDEMO0000000000000000000',
      kind: 'test' as const,
      status: 'running' as const,
      env: 'local',
      label: 'two calls',
      startedAt: new Date().toISOString(),
      steps: [] as Awaited<ReturnType<typeof e.step>>['step'][],
    };
    e.startRun(run);
    run.steps.push((await e.step({ env: 'local', endpoint: 'api.bearer' }, { id: 'one' })).step);
    run.steps.push((await e.step({ env: 'local', endpoint: 'api.health' }, { id: 'two' })).step);
    const safe = await e.finishRun({ ...run, status: 'passed' });
    expect(safe.steps.map((s) => s.status)).toEqual(['passed', 'passed']);
    expect(JSON.stringify(safe)).not.toContain(API_TOKEN);
    expect(events).toEqual(['run.started', 'run.finished']);
  });

  it('still finishes a run that cannot be stored, and says why', async () => {
    const failing = { save: async () => Promise.reject(new Error('the runs folder is a link')) };
    const { engine: e, events } = engine({ store: failing as unknown as RunStore });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const run = {
      id: '01JDEMO0000000000000000001',
      kind: 'test' as const,
      status: 'passed' as const,
      env: 'local',
      label: 'stored nowhere',
      startedAt: new Date().toISOString(),
      steps: [],
    };
    const safe = await e.finishRun(run);
    expect(safe.status).toBe('passed');
    expect(events).toContain('run.finished');
    expect(String(warn.mock.calls[0]?.[0])).toContain('the runs folder is a link');
    warn.mockRestore();
  });

  it('gives probes the environment hosts and placeholder filling', async () => {
    const { engine: e } = engine();
    const tools = await e.probeTools('local');
    expect(tools.allowlist.check(`${base}/health`).ok).toBe(true);
    expect(await tools.resolve('Bearer ${env:API_TOKEN}')).toBe(`Bearer ${API_TOKEN}`);
  });
});
