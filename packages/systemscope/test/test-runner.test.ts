import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph, Manifest } from '@systemscope/spec';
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
          products: { method: 'GET', path: '/products' },
          broken: { method: 'GET', path: '/broken' },
          flaky: { method: 'GET', path: '/flaky' },
          order: { method: 'GET', path: '/orders/{id}' },
          create: { method: 'POST', path: '/orders' },
        },
      },
      cache: { kind: 'cache', tech: ['redis'] },
      db: { kind: 'database', tech: ['postgresql'] },
      pay: { kind: 'external' },
    },
    environments: {
      local: {
        kind: 'local',
        urls: { api: base },
        connections: { cache: `redis://127.0.0.1:${redisPort}`, db: `tcp://127.0.0.1:${dbPort}` },
      },
      shared: { kind: 'staging', urls: { api: base } },
    },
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
    processEnv: {},
  });
  return { tests: new TestRunner(engine, manifest, graph), graph };
}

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

describe('skipped tests', () => {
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
    expect(await tests.run('speed', { env: 'local' })).toMatchObject({
      status: 'skipped',
      error: 'Latency tests are not available yet.',
    });
    expect(await tests.run('nope', { env: 'local' })).toMatchObject({
      status: 'error',
      error: 'There is no test nope.',
    });
  });
});

describe('selection and helpers', () => {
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
