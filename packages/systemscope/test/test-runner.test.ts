import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph, Manifest, type RunRecord } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CallEngine } from '../src/engine/call-engine.ts';
import { overallStatus, smokeCalls, TestRunner } from '../src/engine/tests.ts';
import { Redactor } from '../src/secrets/redact.ts';
import { TotpLedger } from '../src/secrets/totp-ledger.ts';

let api: HttpServer;
let redis: Server;
let db: Server;
const sockets = new Set<Socket>();
let base = '';
let redisPort = 0;
let dbPort = 0;
let dir = '';
let flaky = 0;
// Planted, built at run time so the secret scanner never sees a literal.
const TOKEN = ['tok', 'PLANTED', '41c9'].join('-');
let hits = 0;

const port = (s: { address(): unknown }) => (s.address() as AddressInfo).port;

beforeAll(async () => {
  api = createHttpServer((req, res) => {
    req.resume();
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/health') return json(200, { ok: true });
    if (path === '/products') return json(200, { items: [{ id: 1 }, { id: 2 }] });
    if (path === '/broken') return json(500, { error: 'boom' });
    if (path === '/flaky') {
      flaky += 1;
      return json(flaky % 2 === 1 ? 503 : 200, {});
    }
    if (path === '/orders' && req.method === 'POST') return json(201, { id: 'o1' });
    if (path === '/bad-shape') return json(200, { items: 'nope' });
    if (path === '/echo') return json(200, { auth: req.headers.authorization ?? null });
    if (path === '/slow') return void setTimeout(() => json(200, {}), 40);
    if (path === '/count') {
      hits += 1;
      return json(200, {});
    }
    return json(404, {});
  });
  redis = createServer((socket) => {
    socket.on('data', (chunk) => {
      if (chunk.toString().includes('PING')) socket.write('+PONG\r\n');
      else socket.write('$15\r\nredis_version:7\r\n');
    });
  });
  db = createServer(() => {});
  for (const server of [api, redis, db]) {
    server.on('connection', (socket: Socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }
  base = `http://127.0.0.1:${port(api)}`;
  redisPort = port(redis);
  dbPort = port(db);
  dir = await mkdtemp(join(tmpdir(), 'ss-tests-'));
  await writeFile(
    join(dir, 'openapi.yaml'),
    [
      'openapi: 3.1.0',
      'components:',
      '  schemas:',
      '    List: { type: object, required: [items], properties: { items: { type: array, items: { $ref: "#/components/schemas/Item" } } } }',
      '    Item: { type: object, required: [id], properties: { id: { type: integer } } }',
      '',
    ].join('\n'),
  );
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  for (const server of [api, redis, db])
    await new Promise((resolve) => server.close(() => resolve(null)));
  await rm(dir, { recursive: true, force: true });
});

function runner() {
  const manifest = Manifest.parse({
    version: 1,
    name: 'tests',
    nodes: {
      api: {
        kind: 'service',
        health: { path: '/health' },
        endpoints: {
          health: { method: 'GET', path: '/health' },
          products: {
            method: 'GET',
            path: '/products',
            response: {
              status: 200,
              contentType: 'application/json',
              schema: {
                type: 'object',
                required: ['items'],
                properties: {
                  items: { type: 'array', items: { type: 'object', required: ['id'] } },
                },
              },
            },
          },
          broken: { method: 'GET', path: '/broken' },
          flaky: { method: 'GET', path: '/flaky' },
          order: { method: 'GET', path: '/orders/{id}' },
          create: { method: 'POST', path: '/orders' },
        },
      },
      timed: {
        kind: 'service',
        health: { skip: true },
        endpoints: {
          slow: { method: 'GET', path: '/slow', budget: { p95: '10ms' } },
          count: { method: 'GET', path: '/count', budget: { p95: '100ms' } },
        },
      },
      guarded: {
        kind: 'service',
        health: { skip: true },
        endpoints: { echo: { method: 'GET', path: '/echo', auth: 'token' } },
      },
      contracts: {
        kind: 'service',
        health: { skip: true },
        endpoints: {
          file: {
            method: 'GET',
            path: '/products',
            response: { schema: 'openapi:openapi.yaml#/components/schemas/List' },
          },
          bad: {
            method: 'GET',
            path: '/bad-shape',
            response: {
              status: 200,
              schema: {
                type: 'object',
                required: ['items'],
                properties: { items: { type: 'array' } },
              },
            },
          },
          missing: {
            method: 'GET',
            path: '/products',
            response: { schema: 'openapi:missing.yaml#/X' },
          },
          wrongtype: {
            method: 'GET',
            path: '/products',
            response: { contentType: 'text/csv', schema: { type: 'object' } },
          },
        },
      },
      cache: { kind: 'cache', tech: ['redis'] },
      db: { kind: 'database', tech: ['postgresql'] },
      pay: { kind: 'external' },
    },
    environments: {
      local: {
        kind: 'local',
        urls: { api: base, timed: base, contracts: base, guarded: base },
        connections: { cache: `redis://127.0.0.1:${redisPort}`, db: `tcp://127.0.0.1:${dbPort}` },
      },
      shared: { kind: 'staging', urls: { api: base } },
    },
    auth: { token: { type: 'bearer', token: '${env:API_TOKEN}' } },
    tests: {
      up: { type: 'health' },
      'api-up': { type: 'health', target: 'api' },
      smoke: { type: 'smoke', target: 'api', label: 'API smoke' },
      'smoke-ok': {
        type: 'smoke',
        calls: ['api.products'],
        expect: { status: 200, body: { '$.items': { type: 'array' } } },
      },
      'smoke-bad': {
        type: 'smoke',
        calls: ['api.products'],
        expect: { body: { '$.items': { length: 5 } } },
      },
      'local-only': { type: 'smoke', env: ['local'], calls: ['api.health'] },
      later: { type: 'smoke', skip: 'waiting for data', calls: ['api.health'] },
      speed: { type: 'latency', target: 'api.products' },
      'slow-budget': { type: 'latency', target: 'timed.slow', samples: 3, warmup: 1 },
      counted: { type: 'latency', target: 'timed.count', samples: 7, warmup: 3, concurrency: 3 },
      'count-budget': { type: 'latency', target: 'timed.count', warmup: 0 },
      'count-strict': {
        type: 'latency',
        target: 'timed.count',
        warmup: 0,
        thresholds: { p95: '100ms' },
      },
      'count-errors': {
        type: 'latency',
        target: 'timed.count',
        warmup: 0,
        thresholds: { errorRate: '10%' },
      },
      'change-speed': { type: 'latency', target: 'api.create', samples: 5 },
      heavy: { type: 'load', flow: 'browse', profile: { vus: 2, duration: '1s' } },
      'echo-check': {
        type: 'smoke',
        calls: ['guarded.echo'],
        expect: { body: { '$.auth': { eq: 'nope' } } },
      },
      'contract-ok': { type: 'contract', target: ['api.products', 'contracts.file'] },
      'contract-bad': { type: 'contract', target: 'contracts.bad' },
      'contract-type': { type: 'contract', target: 'contracts.wrongtype' },
      'contract-none': { type: 'contract', target: 'api.health' },
      'contract-broken': { type: 'contract', target: 'contracts.missing' },
      'smoke-schema': {
        type: 'smoke',
        calls: ['api.products'],
        expect: { status: 200, schema: 'endpoint' },
      },
      change: { type: 'smoke', calls: ['api.create'], expect: { status: 201 } },
      retry: { type: 'smoke', calls: ['api.flaky'], retries: 1 },
    },
  });
  const graph = buildGraph(manifest);
  const engine = new CallEngine({
    manifest,
    graph,
    manifestDir: dir,
    projectRoot: dir,
    trusted: true,
    allowFiles: [],
    redactor: new Redactor(),
    ledger: new TotpLedger(),
    processEnv: { API_TOKEN: TOKEN },
    onEvent: (type, data) => events.push({ type, data }),
  });
  const events: { type: string; data: unknown }[] = [];
  const files = { projectRoot: dir, manifestDir: dir };
  return { tests: new TestRunner(engine, manifest, graph, files), graph, manifest, events };
}

/** An engine that answers at once with set times and statuses, so the numbers are exact. */
function scripted(answers: readonly { ms: number; status?: number }[]) {
  let calls = 0;
  const engine = {
    step: async (_request: unknown, options: { id: string }) => {
      const answer = answers[calls++ % answers.length] ?? { ms: 0 };
      const status = answer.status ?? 200;
      return {
        step: {
          id: options.id,
          label: options.id,
          status: status < 400 ? 'passed' : 'failed',
          request: { method: 'GET', url: 'http://127.0.0.1/', headers: {} },
        },
        response: { status, timings: { total: answer.ms } },
      };
    },
    startRun: () => {},
    stepFinished: () => {},
    finishRun: async (run: RunRecord) => run,
  };
  const { manifest, graph } = runner();
  return new TestRunner(engine as unknown as CallEngine, manifest, graph, {
    projectRoot: dir,
    manifestDir: dir,
  });
}

const times = (...ms: number[]) => ms.map((value) => ({ ms: value }));
const failing = (count: number) =>
  Array.from({ length: 20 }, (_, i) => ({ ms: 10, status: i < count ? 500 : 200 }));

describe('health tests', () => {
  it('checks every node that has a probe, saying what each answered', async () => {
    const run = await runner().tests.run('up', { env: 'local' });
    expect(run).toMatchObject({ kind: 'test', status: 'passed', label: 'up' });
    expect(run.steps.map((s) => [s.node, s.status, s.probe?.kind])).toEqual([
      ['api', 'passed', 'http'],
      ['cache', 'passed', 'redis'],
      ['db', 'passed', 'postgres'],
    ]);
    expect(run.steps[1]?.probe).toMatchObject({ detail: 'PONG', version: '7' });
    expect(run.steps[2]?.probe?.note).toContain('TCP connection');
  });

  it('checks only the targets when given', async () => {
    const run = await runner().tests.run('api-up', { env: 'local' });
    expect(run.steps.map((s) => s.label)).toEqual(['api is up']);
  });
});

describe('smoke tests', () => {
  it('calls every GET that needs no parameters, failing on errors', async () => {
    const run = await runner().tests.run('smoke', { env: 'local' });
    expect(run.label).toBe('API smoke');
    expect(run.status).toBe('failed');
    expect(run.steps.map((s) => [s.id, s.status])).toEqual([
      ['api.health', 'passed'],
      ['api.products', 'passed'],
      ['api.broken', 'failed'],
      ['api.flaky', expect.any(String)],
    ]);
    expect(run.steps[2]?.error).toBe('status: expected "2xx", got 500');
  });

  it('checks what the answers hold', async () => {
    const { tests } = runner();
    expect((await tests.run('smoke-ok', { env: 'local' })).status).toBe('passed');
    const bad = await tests.run('smoke-bad', { env: 'local' });
    expect(bad.status).toBe('failed');
    expect(bad.steps[0]?.error).toBe('$.items: should have length 5, got 2');
    expect(bad.steps[0]?.checks?.map((c) => c.ok)).toEqual([false]);
  });

  it('retries a failed call when the test allows it', async () => {
    flaky = 0;
    expect((await runner().tests.run('retry', { env: 'local' })).status).toBe('passed');
  });

  it('blocks calls that change data unless the run was confirmed', async () => {
    const { tests } = runner();
    const blocked = await tests.run('change', { env: 'shared' });
    expect(blocked.status).toBe('blocked');
    expect(blocked.steps[0]?.error).toBe('POST /orders can change data in shared. Send it?');
    expect((await tests.run('change', { env: 'shared', confirmed: true })).status).toBe('passed');
  });
});

describe('latency tests', () => {
  it('warms up, then times the samples with calls in parallel', async () => {
    hits = 0;
    const run = await runner().tests.run('counted', { env: 'local' });
    expect(run.status).toBe('passed');
    expect(hits).toBe(10);
    expect(run.steps).toHaveLength(1);
    expect(run.steps[0]).toMatchObject({
      id: 'latency:timed.count',
      label: 'GET /count × 7',
      node: 'timed',
      endpoint: 'timed.count',
      latency: { count: 7, errors: 0, limits: { p95: 100 }, strict: false },
    });
  });

  it("falls back to the budget for the node's kind", async () => {
    const run = await runner().tests.run('speed', { env: 'local' });
    expect(run.status).toBe('passed');
    expect(run.steps[0]?.latency).toMatchObject({
      count: 20,
      limits: { p95: 300 },
      verdicts: { p95: 'ok' },
    });
  });

  it('fails an endpoint that is well over its budget', async () => {
    const run = await runner().tests.run('slow-budget', { env: 'local' });
    expect(run.status).toBe('failed');
    expect(run.steps[0]?.error).toMatch(/^p95 was \d+ms, over the 10ms budget\.$/);
    expect(run.steps[0]?.latency?.verdicts.p95).toBe('over');
  });

  it('reports the percentiles of the samples', async () => {
    const run = await scripted(times(...Array.from({ length: 20 }, (_, i) => i + 1))).run(
      'count-budget',
      { env: 'local' },
    );
    expect(run.steps[0]?.latency).toMatchObject({
      count: 20,
      min: 1,
      max: 20,
      mean: 10.5,
      p50: 10,
      p95: 19,
      p99: 20,
    });
  });

  it('lets up to 25% over a budget pass as a warning, but holds thresholds exactly', async () => {
    const warned = await scripted(times(110)).run('count-budget', { env: 'local' });
    expect(warned.status).toBe('passed');
    expect(warned.steps[0]?.latency?.verdicts.p95).toBe('warn');
    const over = await scripted(times(130)).run('count-budget', { env: 'local' });
    expect(over.steps[0]?.error).toBe('p95 was 130ms, over the 100ms budget.');
    const strict = await scripted(times(110)).run('count-strict', { env: 'local' });
    expect(strict.status).toBe('failed');
    expect(strict.steps[0]?.error).toBe('p95 was 110ms; the limit is 100ms.');
    expect(strict.steps[0]?.latency?.strict).toBe(true);
  });

  it('counts failed calls against the error rate', async () => {
    const within = await scripted(failing(1)).run('count-errors', { env: 'local' });
    expect(within.status).toBe('passed');
    expect(within.steps[0]?.latency).toMatchObject({
      count: 19,
      errors: 1,
      limits: { errorRate: 0.1 },
      verdicts: { errorRate: 'ok' },
    });
    const over = await scripted(failing(3)).run('count-errors', { env: 'local' });
    expect(over.steps[0]?.error).toBe('3 of 20 calls failed (15%); the limit is 10%.');
  });

  it('fails on any failed call when no error rate is set', async () => {
    const run = await scripted(failing(1)).run('count-budget', { env: 'local' });
    expect(run.status).toBe('failed');
    expect(run.steps[0]?.error).toBe('1 of 20 calls failed: one answered 500');
  });

  it('stops at once when the call is blocked, instead of failing every sample', async () => {
    const run = await runner().tests.run('change-speed', { env: 'shared' });
    expect(run.status).toBe('blocked');
    expect(run.steps).toHaveLength(1);
    expect(run.steps[0]).toMatchObject({
      label: 'POST /orders × 5',
      error: 'POST /orders can change data in shared. Send it?',
    });
    expect(run.steps[0]?.latency).toBeUndefined();
  });
});

describe('contract tests', () => {
  it('checks answers against inline and OpenAPI schemas', async () => {
    const run = await runner().tests.run('contract-ok', { env: 'local' });
    expect(run.status).toBe('passed');
    expect(run.steps.map((s) => [s.id, s.status, s.node])).toEqual([
      ['api.products', 'passed', 'api'],
      ['contracts.file', 'passed', 'contracts'],
    ]);
    expect(run.steps[0]?.checks?.map((c) => c.what)).toEqual([
      'status',
      'header content-type',
      'schema',
    ]);
  });

  it('fails an answer that breaks its contract, saying where', async () => {
    const run = await runner().tests.run('contract-bad', { env: 'local' });
    expect(run.status).toBe('failed');
    expect(run.steps[0]?.error).toBe('schema: $.items should be array, got string');
  });

  it('checks the declared content type', async () => {
    const run = await runner().tests.run('contract-type', { env: 'local' });
    expect(run.status).toBe('failed');
    expect(run.steps[0]?.error).toBe(
      'header content-type: should contain "text/csv", got "application/json"',
    );
  });

  it('skips endpoints without a schema, and errors on schemas it cannot load', async () => {
    const { tests } = runner();
    expect(await tests.run('contract-none', { env: 'local' })).toMatchObject({
      status: 'skipped',
      steps: [{ status: 'skipped', error: 'It declares no response schema to check against.' }],
    });
    const broken = await tests.run('contract-broken', { env: 'local' });
    expect(broken.status).toBe('error');
    expect(broken.steps[0]?.error).toBe('schema: missing.yaml does not exist.');
  });

  it('lets smoke tests check the endpoint schema too', async () => {
    expect((await runner().tests.run('smoke-schema', { env: 'local' })).status).toBe('passed');
  });
});

describe('skipped tests', () => {
  it('says when a load test names a flow the manifest does not have', async () => {
    expect(await runner().tests.run('heavy', { env: 'local' })).toMatchObject({
      status: 'error',
      steps: [{ error: 'There is no flow browse.' }],
    });
  });

  it('says why a test did not run', async () => {
    const { tests } = runner();
    expect(await tests.run('local-only', { env: 'shared' })).toMatchObject({
      status: 'skipped',
      error: 'Runs only in local.',
    });
    expect(await tests.run('later', { env: 'local' })).toMatchObject({
      status: 'skipped',
      error: 'waiting for data',
    });
    expect(await tests.run('nope', { env: 'local' })).toMatchObject({
      status: 'error',
      error: 'There is no test nope.',
    });
  });
});

describe('streaming and secrets', () => {
  it('streams each step as it finishes, between the run starting and finishing', async () => {
    const { tests, events } = runner();
    const run = await tests.run('up', { env: 'local' });
    expect(events.map((e) => e.type)).toEqual([
      'run.started',
      'step.finished',
      'step.finished',
      'step.finished',
      'run.finished',
    ]);
    expect(events[1]?.data).toMatchObject({
      runId: run.id,
      step: { node: 'api', status: 'passed' },
    });
  });

  it('never lets a secret an answer echoed reach a check, a stored run or the stream', async () => {
    const { tests, events } = runner();
    const run = await tests.run('echo-check', { env: 'local' });
    expect(run.status).toBe('failed');
    expect(run.steps[0]?.checks?.[0]?.problems).toEqual([
      'expected "nope", got "Bearer [redacted]"',
    ]);
    expect(JSON.stringify(run)).not.toContain(TOKEN);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });
});

describe('selection and helpers', () => {
  it('runs the tests tagged smoke as the smoke preset, or makes them up when none are', () => {
    const { tests } = runner();
    expect(tests.smokeSuite()).toEqual([
      ['health', { type: 'health', label: 'Every part answers' }],
      ['smoke', { type: 'smoke', label: 'Every plain GET answers' }],
    ]);
  });

  it('knows which endpoints a test calls before it runs', () => {
    const { tests, manifest } = runner();
    const of = (id: string) => {
      const test = manifest.tests?.[id];
      if (!test) throw new Error(`no test ${id}`);
      return tests.callsOf(test);
    };
    expect(of('smoke')).toEqual(['api.health', 'api.products', 'api.broken', 'api.flaky']);
    expect(of('change')).toEqual(['api.create']);
    expect(of('contract-ok')).toEqual(['api.products', 'contracts.file']);
    expect(of('speed')).toEqual(['api.products']);
    expect(of('up')).toEqual([]);
  });

  it('selects tests by id, type and tag', () => {
    const { tests } = runner();
    expect(tests.select({ types: ['health'] }).map(([id]) => id)).toEqual(['up', 'api-up']);
    expect(tests.select({ ids: ['smoke'] }).map(([id]) => id)).toEqual(['smoke']);
  });

  it('finds the GETs smoke tests call by default', () => {
    expect(smokeCalls(runner().graph)).toEqual([
      'api.health',
      'api.products',
      'api.broken',
      'api.flaky',
      'timed.slow',
      'timed.count',
      'guarded.echo',
      'contracts.file',
      'contracts.bad',
      'contracts.missing',
      'contracts.wrongtype',
    ]);
  });

  it('works out a run status from its steps', () => {
    const step = (status: 'passed' | 'failed' | 'skipped' | 'error' | 'blocked') => ({
      id: 'x',
      label: 'x',
      status,
    });
    expect(overallStatus([step('passed'), step('skipped')])).toBe('passed');
    expect(overallStatus([step('passed'), step('failed'), step('error')])).toBe('failed');
    expect(overallStatus([step('passed'), step('error')])).toBe('error');
    expect(overallStatus([step('skipped')])).toBe('skipped');
    expect(overallStatus([])).toBe('skipped');
  });
});
