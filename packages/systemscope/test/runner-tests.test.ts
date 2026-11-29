import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunRecord } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { CallService, parseTestRunRequest } from '../src/runner/calls.ts';
import { EventHub } from '../src/runner/events.ts';
import { followStats } from '../src/runner/server.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';
import { ulidFactory } from '../src/runs/ulid.ts';
import { TrustStore } from '../src/trust/store.ts';

const PORT = 7357;
const ORIGIN = `http://127.0.0.1:${PORT}`;

let api: Server;
let base: string;
let project: string;
let workspace: Workspace;
let hub: EventHub;
let app: ReturnType<typeof createApp>;
let calls: CallService;
let stopStats: () => void;
let cookie = '';
/** Milliseconds the fake API waits before answering. */
let delay = 0;

beforeAll(async () => {
  api = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      setTimeout(() => {
        res.writeHead(req.url === '/orders' ? 201 : 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }, delay);
    });
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  project = await realpath(await mkdtemp(join(tmpdir(), 'ss-runner-tests-')));
  await writeFile(
    join(project, 'systemscope.yaml'),
    [
      'version: 1',
      'name: Tests',
      'nodes:',
      '  api:',
      '    kind: service',
      '    health: { path: /health }',
      '    endpoints:',
      '      health: { method: GET, path: /health }',
      '      orders.create: { method: POST, path: /orders }',
      'environments:',
      `  local: { kind: local, urls: { api: "${base}" } }`,
      `  shared: { kind: staging, urls: { api: "${base}" } }`,
      `  frozen: { kind: staging, readOnly: true, urls: { api: "${base}" } }`,
      `  prod: { kind: production, urls: { api: "${base}" } }`,
      // Called local, but its address is a name: it could be any host at all.
      '  named: { kind: local, urls: { api: "http://loadtarget.example:8080" } }',
      'flows:',
      '  buy:',
      '    label: Buy something',
      '    steps:',
      '      - { call: api.orders.create, expect: { status: 201 } }',
      'tests:',
      '  up: { type: health, tags: [smoke] }',
      '  ping: { type: smoke, calls: [api.health], tags: [smoke] }',
      '  order: { type: smoke, calls: [api.orders.create], expect: { status: 201 } }',
      '  steady: { type: load, target: api.health, profile: { rps: 50, duration: 1s } }',
      '  long: { type: load, target: api.health, profile: { rps: 20, duration: 10s } }',
      '  buyers: { type: load, flow: buy, profile: { vus: 2, duration: 1s } }',
      '',
    ].join('\n'),
  );
  hub = new EventHub();
  workspace = new Workspace(join(project, 'systemscope.yaml'), hub, { debounceMs: 20 });
  await workspace.load();
  calls = new CallService({
    workspace,
    trust: new TrustStore(join(project, 'config', 'trust.json')),
    allowFiles: [],
    hub,
    dataDir: join(project, '.systemscope'),
  });
  stopStats = followStats(hub, calls.stats);
  app = createApp({
    port: PORT,
    manifestPath: join(project, 'systemscope.yaml'),
    sessions: createSessions(PORT, 'test-token'),
    hub,
    workspace,
    calls,
  });
  const login = await app.request(`${ORIGIN}/?token=test-token`);
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
});

afterAll(async () => {
  stopStats();
  workspace.close();
  api.closeAllConnections();
  await new Promise((resolve) => api.close(resolve));
  await rm(project, { recursive: true, force: true });
});

async function post(path: string, body: unknown) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const runsOf = (body: Record<string, unknown>) => body.runs as RunRecord[];
const finished = () => hub.since(0).filter((event) => event.type === 'run.finished').length;

describe('running tests over the API', () => {
  it('runs nothing before the workspace is trusted', async () => {
    const res = await post('/api/tests/run', { env: 'local', preset: 'smoke' });
    expect(res).toMatchObject({ status: 403, body: { code: 'untrusted' } });
  });

  it('runs the smoke tests and answers with their runs when asked to wait', async () => {
    await post('/api/trust', {});
    const res = await post('/api/tests/run?wait=1', { env: 'local', preset: 'smoke' });
    expect(res.status).toBe(200);
    expect(runsOf(res.body).map((run) => [run.label, run.kind, run.status])).toEqual([
      ['up', 'test', 'passed'],
      ['ping', 'test', 'passed'],
    ]);
    const types = hub.since(0).map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(['run.started', 'step.finished', 'run.finished']));
  });

  it('starts tests in the background with 202, refusing a second suite meanwhile', async () => {
    delay = 150;
    const before = finished();
    const started = await post('/api/tests/run', { env: 'local', ids: ['up', 'ping'] });
    expect(started).toEqual({ status: 202, body: { tests: ['up', 'ping'] } });
    const again = await post('/api/tests/run', { env: 'local', ids: ['ping'] });
    expect(again).toMatchObject({ status: 403, body: { code: 'busy' } });
    await vi.waitFor(() => expect(finished()).toBe(before + 2), { timeout: 5_000, interval: 20 });
    delay = 0;
  });

  it('asks once for a suite with calls that change data, then runs it', async () => {
    const asked = await post('/api/tests/run', { env: 'shared', ids: ['order'] });
    expect(asked.status).toBe(428);
    expect(asked.body.reason).toBe(
      'These tests make calls that can change data in shared: POST /orders. Run them?',
    );
    const ran = await post('/api/tests/run?wait=1', {
      env: 'shared',
      ids: ['order'],
      confirm: asked.body.confirmId,
    });
    expect(runsOf(ran.body)[0]?.status).toBe('passed');
    const reused = await post('/api/tests/run', {
      env: 'shared',
      ids: ['order'],
      confirm: asked.body.confirmId,
    });
    expect(reused.status).toBe(428);
  });

  it('runs a flow by itself, asking first when it changes data', async () => {
    const asked = await post('/api/flows/buy/run', { env: 'shared' });
    expect(asked.status).toBe(428);
    expect(asked.body.reason).toBe(
      'This flow makes calls that can change data in shared: POST /orders. Run it?',
    );
    const ran = await post('/api/flows/buy/run?wait=1', {
      env: 'shared',
      confirm: asked.body.confirmId,
    });
    const [run] = runsOf(ran.body);
    expect(run).toMatchObject({
      kind: 'flow',
      flow: 'buy',
      label: 'Buy something',
      status: 'passed',
    });
    expect(run).not.toHaveProperty('test');
    expect(run?.steps[0]?.offsetMs).toBeGreaterThanOrEqual(0);
    expect(await post('/api/flows/nope/run', { env: 'local' })).toEqual({
      status: 400,
      body: { error: 'There is no flow nope.' },
    });
  });

  it('runs a load test, sending its seconds out as they end', async () => {
    const seconds: unknown[] = [];
    const stop = hub.subscribe((event) => {
      if (event.type === 'run.progress') seconds.push(event.data);
    });
    const res = await post('/api/tests/run?wait=1', { env: 'local', ids: ['steady'] });
    stop();
    const [run] = runsOf(res.body);
    expect(run?.status).toBe('passed');
    expect(run?.steps[0]?.load?.sent).toBeGreaterThanOrEqual(47);
    expect(seconds[0]).toMatchObject({ runId: run?.id, second: 0 });
  });

  it('asks before putting a shared environment under load', async () => {
    const asked = await post('/api/tests/run', { env: 'shared', ids: ['steady'] });
    expect(asked.status).toBe(428);
    expect(asked.body.reason).toBe(
      'This puts shared under load (steady). Others using it will notice. Run it?',
    );
    const ran = await post('/api/tests/run?wait=1', {
      env: 'shared',
      ids: ['steady'],
      confirm: asked.body.confirmId,
    });
    expect(runsOf(ran.body)[0]?.status).toBe('passed');
  });

  it('asks before a load an environment called local sends to a host it only names', async () => {
    const asked = await post('/api/tests/run', { env: 'named', ids: ['steady'] });
    expect(asked.status).toBe(428);
    expect(asked.body.reason).toContain('under load');
    // A load of a whole flow, by every call its steps make.
    const flow = await post('/api/tests/run', { env: 'named', ids: ['buyers'] });
    expect(flow.status).toBe(428);
    expect(flow.body.reason).toContain('under load');
  });

  it('asks before putting a shared environment under the load of a flow that changes data', async () => {
    const asked = await post('/api/tests/run', { env: 'shared', ids: ['buyers'] });
    expect(asked.status).toBe(428);
    // One answer covers both, so both are said.
    expect(asked.body.reason).toBe(
      'This puts shared under load (buyers), and its calls can change data: POST /orders. Others using it will notice. Run it?',
    );
  });

  it('stops a load test on request, answering all the while', async () => {
    const finished = new Promise<{ id: string; status: string }>((resolve) => {
      const stop = hub.subscribe((event) => {
        if (event.type !== 'run.finished') return;
        stop();
        resolve(event.data as { id: string; status: string });
      });
    });
    const first = new Promise<string>((resolve) => {
      const stop = hub.subscribe((event) => {
        if (event.type !== 'run.progress') return;
        stop();
        resolve((event.data as { runId: string }).runId);
      });
    });
    expect((await post('/api/tests/run', { env: 'local', ids: ['long'] })).status).toBe(202);
    const runId = await first;
    // The load runs in its own thread: the runner keeps answering at once.
    for (let i = 0; i < 5; i++) {
      const began = performance.now();
      const health = await app.request(`http://127.0.0.1:${PORT}/api/health`, {
        headers: { cookie },
      });
      expect(health.status).toBe(200);
      expect(performance.now() - began).toBeLessThan(200);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    expect(await post(`/api/runs/${runId}/cancel`, {})).toEqual({
      status: 200,
      body: { cancelling: true },
    });
    expect(await finished).toMatchObject({ id: runId, status: 'cancelled' });
    expect((await post(`/api/runs/${runId}/cancel`, {})).status).toBe(409);
  });

  it('runs what it may in a read-only environment and blocks the rest step by step', async () => {
    const res = await post('/api/tests/run?wait=1', { env: 'frozen', ids: ['ping', 'order'] });
    expect(res.status).toBe(200);
    const [ping, order] = runsOf(res.body);
    expect(ping?.status).toBe('passed');
    expect(order?.status).toBe('blocked');
    expect(order?.steps[0]?.error).toContain('frozen is read-only');
  });

  it('keeps a locked environment locked until it is unlocked', async () => {
    const locked = await post('/api/tests/run', { env: 'prod', preset: 'smoke' });
    expect(locked).toMatchObject({ status: 403, body: { code: 'locked' } });
    expect((await post('/api/unlock', { env: 'prod', name: 'prod' })).status).toBe(200);
    const res = await post('/api/tests/run?wait=1', { env: 'prod', preset: 'smoke' });
    expect(runsOf(res.body).map((run) => run.status)).toEqual(['passed', 'passed']);
  });

  it('explains requests it cannot run with 400', async () => {
    expect(await post('/api/tests/run', { preset: 'smoke' })).toEqual({
      status: 400,
      body: { error: 'Say which environment to test: "env".' },
    });
    expect(await post('/api/tests/run', { env: 'nowhere', preset: 'smoke' })).toEqual({
      status: 400,
      body: { error: 'There is no environment nowhere.' },
    });
    expect(await post('/api/tests/run', { env: 'local', tags: ['nightly'] })).toEqual({
      status: 400,
      body: { error: 'No tests match.' },
    });
  });
});

describe('parseTestRunRequest', () => {
  it('accepts names, a preset and an answer', () => {
    expect(
      parseTestRunRequest({
        env: 'local',
        ids: ['a'],
        tags: ['ci'],
        types: ['smoke'],
        confirm: 'c1',
      }),
    ).toEqual({ env: 'local', ids: ['a'], tags: ['ci'], types: ['smoke'], confirm: 'c1' });
    expect(parseTestRunRequest({ env: 'local', preset: 'smoke' })).toEqual({
      env: 'local',
      preset: 'smoke',
    });
  });

  it.each([
    [[], 'Send the request as a JSON object.'],
    [{ env: '' }, 'Say which environment to test: "env".'],
    [{ env: 'local', ids: 'a' }, '"ids" must be a list of names.'],
    [{ env: 'local', tags: [''] }, '"tags" must be a list of names.'],
    [{ env: 'local', preset: 'load' }, '"preset" can only be "smoke".'],
    [{ env: 'local', confirm: 3 }, '"confirm" must be text.'],
  ])('refuses %j', (body, message) => {
    expect(parseTestRunRequest(body)).toBe(message);
  });
});

describe('speed stats', () => {
  const statsUpdates = () => hub.since(0).filter((event) => event.type === 'stats.updated').length;

  it('keeps the speed of each part and endpoint, and says when it moved', async () => {
    const before = statsUpdates();
    await post('/api/tests/run?wait=1', { env: 'local', ids: ['up', 'ping'] });
    await vi.waitFor(() => expect(statsUpdates()).toBeGreaterThan(before), { timeout: 3_000 });
    const res = await app.request(`${ORIGIN}/api/stats?env=local`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      env: string;
      nodes: Record<string, { source: string; count: number }>;
      endpoints: Record<string, { source: string }>;
    };
    expect(body.env).toBe('local');
    expect(body.nodes.api).toMatchObject({ source: 'health checks' });
    expect(body.nodes.api?.count).toBeGreaterThan(0);
    expect(body.endpoints['api.health']).toMatchObject({ source: 'calls' });
  });

  it('asks which environment', async () => {
    const res = await app.request(`${ORIGIN}/api/stats`, { headers: { cookie } });
    expect(res.status).toBe(400);
  });

  it('rebuilds the stats from stored runs when the runner starts again', async () => {
    const fresh = new CallService({
      workspace,
      trust: new TrustStore(join(project, 'config', 'trust.json')),
      allowFiles: [],
      dataDir: join(project, '.systemscope'),
    });
    expect(await fresh.rebuildStats()).toBeGreaterThan(0);
    expect(fresh.statsFor('local').nodes.api).toMatchObject({ source: 'health checks' });
  });

  it('skips a stored run it cannot read rather than fail to start', async () => {
    // A run file anyone could have put there, of the right name but the wrong shape.
    const id = ulidFactory(() => Date.now())();
    const day = new Date().toISOString().slice(0, 10);
    await mkdir(join(project, '.systemscope', 'runs', day), { recursive: true });
    await writeFile(
      join(project, '.systemscope', 'runs', day, `${id}.json`),
      JSON.stringify({
        id,
        kind: 'test',
        env: 'local',
        status: 'passed',
        startedAt: new Date().toISOString(),
        steps: [null],
      }),
    );
    const fresh = new CallService({
      workspace,
      trust: new TrustStore(join(project, 'config', 'trust.json')),
      allowFiles: [],
      dataDir: join(project, '.systemscope'),
    });
    expect(await fresh.rebuildStats()).toBeGreaterThan(0);
    expect(fresh.statsFor('local').nodes.api).toMatchObject({ source: 'health checks' });
  });
});
