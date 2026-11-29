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
let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ss-load-'));
  server = createServer((req, res) => {
    const answer = (status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end('{"items":[]}');
    };
    if (req.url === '/slow') setTimeout(answer, 20);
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
        },
      },
    },
    environments: {
      local: { kind: 'local', urls: { api: base } },
      shared: { kind: 'staging', urls: { api: base } },
      public: { kind: 'staging', urls: { api: 'http://93.184.216.34' } },
      prod: { kind: 'production', urls: { api: base } },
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
});
