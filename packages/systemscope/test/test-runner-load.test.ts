import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph, type LoadProgress, Manifest, type RunRecord } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CallEngine } from '../src/engine/call-engine.ts';
import { TestRunner } from '../src/engine/tests.ts';
import { Redactor } from '../src/secrets/redact.ts';
import { TotpLedger } from '../src/secrets/totp-ledger.ts';

let server: Server;
let base = '';
/** How many times each order was looked at, by id - 1. */
const orders: number[] = [];
let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ss-load-'));
  server = createServer((req, res) => {
    const answer = (status = 200, body: unknown = { items: [] }) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const order = /^\/orders\/(\d+)$/.exec(req.url ?? '');
    if (req.method === 'POST' && req.url === '/orders') {
      orders.push(0);
      answer(201, { id: orders.length });
    } else if (order) {
      const index = Number(order[1]) - 1;
      const looks = orders[index];
      if (looks === undefined) return answer(404, { error: 'no such order' });
      orders[index] = looks + 1;
      // Slow enough to be over a 1ms budget, whatever the machine.
      setTimeout(() => answer(200, { status: looks >= 2 ? 'paid' : 'pending' }), 5);
    } else if (req.url === '/slow') setTimeout(answer, 20);
    else if (req.url === '/fail') answer(500);
    else answer();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(() => resolve(null)));
  await rm(dir, { recursive: true, force: true });
});

function runner() {
  const manifest = Manifest.parse({
    version: 1,
    name: 'load',
    nodes: {
      api: {
        kind: 'service',
        health: { skip: true },
        endpoints: {
          fast: { method: 'GET', path: '/fast' },
          slow: { method: 'GET', path: '/slow' },
          broken: { method: 'GET', path: '/fail' },
          login: { method: 'GET', path: '/fast', limits: { requests: 20, window: '60s' } },
          'orders.create': { method: 'POST', path: '/orders' },
          'orders.get': { method: 'GET', path: '/orders/{id}', budget: { p95: '1ms' } },
        },
      },
    },
    environments: {
      local: { kind: 'local', urls: { api: base } },
      shared: { kind: 'staging', urls: { api: base } },
      public: { kind: 'staging', urls: { api: 'http://93.184.216.34' } },
      prod: { kind: 'production', urls: { api: base } },
      // An address that would come from an earlier step: no load can check where it goes.
      odd: { kind: 'local', urls: { api: 'http://${steps.login.host}' } },
    },
    flows: {
      checkout: {
        budget: { total: '5s' },
        steps: [
          {
            id: 'order',
            call: 'api.orders.create',
            body: { sku: 'DEMO-1', ref: '${uuid()}' },
            expect: { status: 201 },
            extract: { id: '$.id' },
          },
          { wait: '10ms' },
          {
            id: 'paid',
            call: 'api.orders.get',
            params: { id: '${steps.order.id}' },
            until: { body: { '$.status': 'paid' }, interval: '10ms', timeout: '1s' },
            expect: { status: 200 },
          },
        ],
      },
      broken: { steps: [{ call: 'api.broken' }, { call: 'api.fast' }] },
      coded: { steps: [{ call: 'api.fast', headers: { 'x-code': '${totp:env:SHOP_TOTP}' } }] },
    },
    tests: {
      quick: { type: 'smoke', calls: ['api.fast'], tags: ['smoke'] },
      steady: {
        type: 'load',
        target: 'api.fast',
        profile: { rps: 50, duration: '1s' },
        tags: ['smoke', 'perf'],
      },
      strict: {
        type: 'load',
        target: 'api.slow',
        profile: { vus: 2, duration: '500ms' },
        thresholds: { p95: '1ms' },
      },
      hard: { type: 'load', target: 'api.fast', profile: { rps: 100, duration: '1s' } },
      limited: { type: 'load', target: 'api.login', profile: { rps: 10, duration: '500ms' } },
      long: { type: 'load', target: 'api.fast', profile: { rps: 20, duration: '10s' } },
      failing: {
        type: 'load',
        target: 'api.broken',
        profile: { rps: 20, duration: '500ms' },
        thresholds: { errorRate: '50%' },
      },
      shoppers: { type: 'load', flow: 'checkout', profile: { vus: 3, duration: '600ms' } },
      crowd: { type: 'load', flow: 'checkout', profile: { rps: 30, duration: '1s' } },
      outage: { type: 'load', flow: 'broken', profile: { vus: 1, duration: '300ms' } },
      'one-time': { type: 'load', flow: 'coded', profile: { vus: 1, duration: '300ms' } },
    },
  });
  const graph = buildGraph(manifest);
  const events: { type: string; data: unknown }[] = [];
  const engine = new CallEngine({
    manifest,
    graph,
    manifestDir: dir,
    projectRoot: dir,
    trusted: true,
    allowFiles: [],
    redactor: new Redactor(),
    ledger: new TotpLedger(),
    processEnv: {},
    onEvent: (type, data) => events.push({ type, data }),
  });
  return {
    tests: new TestRunner(engine, manifest, graph, { projectRoot: dir, manifestDir: dir }),
    events,
    engine,
  };
}

describe('load tests', () => {
  it('run only when picked by id, type or tag: never as part of every test or a smoke run', () => {
    const { tests } = runner();
    const ids = (picked: [string, unknown][]) => picked.map(([id]) => id);
    expect(ids(tests.select())).toEqual(['quick']);
    expect(ids(tests.smokeSuite())).toEqual(['quick']);
    expect(ids(tests.select({ ids: ['long'] }))).toEqual(['long']);
    expect(ids(tests.select({ tags: ['perf'] }))).toEqual(['steady']);
    expect(ids(tests.select({ types: ['load'] }))).toEqual([
      'steady',
      'strict',
      'hard',
      'limited',
      'long',
      'failing',
      'shoppers',
      'crowd',
      'outage',
      'one-time',
    ]);
  });

  it('keeps to the rate, reports each second as it goes, and judges the timings', async () => {
    const { tests, events } = runner();
    const run = await tests.run('steady', { env: 'local' });
    expect(run.status).toBe('passed');
    const load = run.steps[0]?.load;
    expect(load?.sent).toBeGreaterThanOrEqual(47);
    expect(load?.sent).toBeLessThanOrEqual(53);
    // No thresholds of its own: held to the endpoint's budget.
    expect(load).toMatchObject({
      errors: 0,
      dropped: 0,
      target: 'api.fast',
      rps: 50,
      strict: false,
    });
    expect(load?.done).toBe(load?.sent);
    expect(load?.p95).toBeGreaterThan(0);
    const progress = events
      .filter((e) => e.type === 'run.progress')
      .map((e) => e.data as LoadProgress);
    expect(progress.length).toBeGreaterThanOrEqual(1);
    expect(progress[0]).toMatchObject({ runId: run.id, second: 0 });
    // A load never mixes into the endpoint's usual speed: it records no single call's timing.
    expect(run.steps[0]).not.toHaveProperty('response');
    expect(run.steps[0]).not.toHaveProperty('latency');
  });

  it('fails when the timings go past its own thresholds', async () => {
    const run = await runner().tests.run('strict', { env: 'local' });
    expect(run.status).toBe('failed');
    expect(run.steps[0]?.error).toMatch(/^p95 was \d+(\.\d+)?ms; the limit is 1ms\./);
    expect(run.steps[0]?.load).toMatchObject({ strict: true, limits: { p95: 1 } });
  });

  it('counts each failed call once, so every call failing is 100% failed', async () => {
    const run = await runner().tests.run('failing', { env: 'local' });
    const load = run.steps[0]?.load;
    expect(run.status).toBe('failed');
    expect(load?.errors).toBeGreaterThan(0);
    expect(load?.errors).toBe(load?.done);
    expect(run.steps[0]?.error).toBe(
      `${load?.errors} of ${load?.done} calls failed (100%); the limit is 50%.`,
    );
  });

  it('runs nothing where it is not allowed, or harder than allowed, and says why', async () => {
    const { tests } = runner();
    expect((await tests.run('hard', { env: 'shared' })).steps[0]).toMatchObject({
      status: 'blocked',
      error: '100 requests per second is over the cap of 50 here.',
    });
    const away = await tests.run('steady', { env: 'public' });
    expect(away.steps[0]?.status).toBe('blocked');
    expect(away.steps[0]?.error).toContain('set allowLoad: true');
    expect((await tests.run('steady', { env: 'prod' })).steps[0]).toMatchObject({
      status: 'blocked',
      error:
        'prod is production: load tests never run there. Export the test to k6 and run it with care.',
    });
  });

  it("warns when a load goes past the service's own rate limit", async () => {
    const run = await runner().tests.run('limited', { env: 'local' });
    expect(run.steps[0]?.load?.warnings).toEqual([
      'GET /fast allows 20 requests per 60s: 10 per second is over it, so most calls will be refused.',
    ]);
  });

  it('stops when cancelled, and says so', async () => {
    const { tests, events } = runner();
    const running = tests.run('long', { env: 'local' });
    // Cancel once the first second is in.
    await new Promise<void>((resolve) => {
      const wait = setInterval(() => {
        const started = events.find((e) => e.type === 'run.progress');
        if (!started) return;
        clearInterval(wait);
        expect(tests.cancel((started.data as LoadProgress).runId)).toBe(true);
        resolve();
      }, 20);
    });
    const run: RunRecord = await running;
    expect(run.status).toBe('cancelled');
    expect(run.steps[0]).toMatchObject({ status: 'cancelled', error: 'Stopped before the end.' });
    expect(run.durationMs).toBeLessThan(5000);
    expect(tests.cancel(run.id)).toBe(false);
  });

  describe('of a whole flow', () => {
    it('runs it again and again, each run with its own order, and judges whole runs', async () => {
      const { tests, events } = runner();
      const before = orders.length;
      const run = await tests.run('shoppers', { env: 'local' });
      const step = run.steps[0];
      expect(step).toMatchObject({ label: 'Load on the checkout flow', status: 'passed' });
      const load = step?.load;
      expect(load).toMatchObject({ flow: 'checkout', vus: 3, errors: 0, strict: false });
      const runs = load?.done ?? 0;
      expect(runs).toBeGreaterThanOrEqual(3);
      // Every run made its own order, and looked at it until it was paid: three looks each.
      expect(orders.length - before).toBe(runs);
      expect(orders.slice(before).every((looks) => looks === 3)).toBe(true);
      expect(load?.calls).toBe(runs * 4);
      // Each step's own calls, and the step over its endpoint's budget said so as a warning.
      expect(load?.steps?.map((s) => [s.id, s.label, s.calls, s.errors])).toEqual([
        ['order', 'POST /orders', runs, 0],
        ['paid', 'GET /orders/{id}', runs * 3, 0],
      ]);
      expect(load?.steps?.[1]).toMatchObject({ budget: 1, verdict: 'over' });
      expect(load?.warnings).toEqual([
        expect.stringMatching(
          /^Step paid \(GET \/orders\/\{id\}\) had a p95 of .+, over the 1ms its endpoint expects\.$/,
        ),
      ]);
      // Runs are held to the flow's total budget.
      expect(load?.limits).toEqual({ p95: 5000 });
      const progress = events
        .filter((e) => e.type === 'run.progress')
        .map((e) => e.data as LoadProgress);
      expect(progress.reduce((sum, second) => sum + (second.calls ?? 0), 0)).toBe(runs * 4);
    });

    it('holds a rate to the cap on calls, counting every try its until allows', async () => {
      const { tests } = runner();
      const run = await tests.run('crowd', { env: 'local' });
      expect(run.steps[0]).toMatchObject({
        status: 'blocked',
        error:
          '30 runs per second of a flow that makes up to 102 calls a run could be 3060 calls per second, over the cap of 2000 here.',
      });
    });

    it('stops each run at the step that fails, and says which and why', async () => {
      const { tests } = runner();
      const run = await tests.run('outage', { env: 'local' });
      const load = run.steps[0]?.load;
      const runs = load?.done ?? 0;
      expect(runs).toBeGreaterThan(0);
      expect(run.steps[0]).toMatchObject({
        status: 'failed',
        error: `${runs} of ${runs} runs failed: step-1: it answered 500`,
      });
      expect(load?.failures).toEqual([{ reason: 'step-1: it answered 500', count: runs }]);
      expect(load?.steps?.map((s) => s.calls)).toEqual([runs, 0]);
    });

    it('prepares no step whose address an earlier step would choose', async () => {
      const { engine } = runner();
      // The environment's addresses are filled in whole to know where it may go, so this one
      // is refused there, before a step could leave a hole in it.
      expect(await engine.prepareWithHoles({ env: 'odd', endpoint: 'api.fast' })).toEqual({
        ok: false,
        status: 'error',
        reason: 'Step login has not run yet, so ${steps.login.host} has no value.',
      });
    });

    it('refuses a step that sends a one-time code, before anything is sent', async () => {
      const { tests } = runner();
      const run = await tests.run('one-time', { env: 'local' });
      expect(run.steps[0]).toMatchObject({
        status: 'blocked',
        error:
          'Step 1 (api.fast): GET /fast sends a one-time code (${totp:env:SHOP_TOTP}), which a load would send again and again.',
      });
    });
  });
});
