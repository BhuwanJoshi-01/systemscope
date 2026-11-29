import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph, Manifest } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CallEngine } from '../src/engine/call-engine.ts';
import { TestRunner } from '../src/engine/tests.ts';
import { Redactor } from '../src/secrets/redact.ts';
import { TotpLedger } from '../src/secrets/totp-ledger.ts';

/** A shop whose orders are paid a moment after they are placed, like a queue worker would. */
let server: Server;
let base = '';
let dir = '';
const orders = new Map<string, { id: string; status: string; total: number }>();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ss-flows-'));
  server = createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'POST' && req.url === '/orders') {
      const order = { id: `o-${orders.size + 1}`, status: 'pending', total: 12 };
      orders.set(order.id, order);
      setTimeout(() => {
        order.status = 'paid';
      }, 200).unref();
      return reply(201, order);
    }
    const match = /^\/orders\/([\w-]+)$/.exec(req.url ?? '');
    if (req.method === 'GET' && match) {
      const order = orders.get(match[1] ?? '');
      return order ? reply(200, order) : reply(404, { error: 'no such order' });
    }
    return reply(500, { error: 'broken' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(() => resolve(null)));
  await rm(dir, { recursive: true, force: true });
});

function runner() {
  const manifest = Manifest.parse({
    version: 1,
    name: 'flows',
    nodes: {
      api: {
        kind: 'service',
        health: { skip: true },
        endpoints: {
          create: { method: 'POST', path: '/orders' },
          order: { method: 'GET', path: '/orders/{id}' },
          broken: { method: 'GET', path: '/broken' },
        },
        uses: [{ to: 'jobs', protocol: 'redis', mode: 'publish' }],
      },
      jobs: { kind: 'queue' },
    },
    flows: {
      checkout: {
        steps: [
          {
            id: 'order',
            call: 'api.create',
            expect: { status: 201 },
            extract: { orderId: '$.id' },
          },
          { hop: 'api -> jobs' },
          { wait: '20ms' },
          {
            call: 'api.order',
            params: { id: '${steps.order.orderId}' },
            until: { body: { '$.status': 'paid' }, timeout: '3s', interval: '50ms' },
            expect: { status: 200, body: { '$.total': { gt: 0 } } },
          },
        ],
      },
      broken: {
        steps: [
          { call: 'api.broken' },
          { call: 'api.order', params: { id: 'x' } },
          { hop: 'api -> jobs' },
        ],
      },
      impatient: {
        steps: [
          { id: 'order', call: 'api.create', extract: { orderId: '$.id' } },
          {
            call: 'api.order',
            params: { id: '${steps.order.orderId}' },
            until: { body: { '$.status': 'refunded' }, timeout: '200ms', interval: '50ms' },
          },
        ],
      },
      missing: { steps: [{ call: 'api.create', extract: { token: '$.token' } }] },
    },
    environments: { local: { kind: 'local', urls: { api: base } } },
    tests: {
      checkout: { type: 'flow', flow: 'checkout' },
      broken: { type: 'flow', flow: 'broken' },
      impatient: { type: 'flow', flow: 'impatient' },
      missing: { type: 'flow', flow: 'missing' },
      nowhere: { type: 'flow', flow: 'nope' },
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
    onEvent: () => {},
  });
  return new TestRunner(engine, manifest, graph, { projectRoot: dir, manifestDir: dir });
}

const local = { env: 'local' };

describe('flow tests', () => {
  it('runs every step, passing saved values on, and waits for a result that comes later', async () => {
    const run = await runner().run('checkout', local);
    expect(run.status).toBe('passed');
    expect(run.steps.map((s) => [s.id, s.status, s.hop ?? null])).toEqual([
      ['order', 'passed', null],
      ['step-2', 'skipped', 'api -> jobs'],
      ['step-3', 'passed', null],
      ['step-4', 'passed', null],
    ]);
    const orderId = run.steps[0]?.extracted?.orderId;
    expect(orderId).toMatch(/^o-\d+$/);
    expect(run.steps[3]?.request?.url).toBe(`${base}/orders/${orderId}`);
    // The order is paid after 200 ms, and the step asks every 50 ms.
    expect(run.steps[3]?.attempts).toBeGreaterThan(1);
    expect(run.flow).toBe('checkout');
    // Each step says when it started and how long it took, waiting included, for a waterfall.
    const [created, hop, wait, paid] = run.steps;
    expect(created?.offsetMs).toBe(0);
    expect(hop?.durationMs).toBeLessThan(5);
    expect(wait?.durationMs).toBeGreaterThanOrEqual(19);
    expect(paid?.offsetMs).toBeGreaterThanOrEqual((wait?.offsetMs ?? 0) + (wait?.durationMs ?? 0));
    expect(paid?.durationMs).toBeGreaterThanOrEqual(100);
  });

  it('skips the rest once a step fails, and says why', async () => {
    const run = await runner().run('broken', local);
    expect(run.status).toBe('failed');
    const reason = 'Step 1 (GET /broken) did not pass, so this step did not run.';
    expect(run.steps.map((s) => [s.status, s.error ?? null, s.hop ?? null])).toEqual([
      ['failed', 'It answered 500.', null],
      ['skipped', reason, null],
      ['skipped', reason, 'api -> jobs'],
    ]);
  });

  it('gives up on a result that does not come in time', async () => {
    const run = await runner().run('impatient', local);
    expect(run.status).toBe('failed');
    expect(run.steps[1]?.error).toMatch(
      /^It did not answer as expected within 200ms, after \d+ tries\.$/,
    );
  });

  it('fails a step whose answer lacks what it should save, and errs on a flow that is not there', async () => {
    const missing = await runner().run('missing', local);
    expect(missing.steps[0]).toMatchObject({ status: 'failed' });
    expect(missing.steps[0]?.error).toMatch(/^token: /);
    const nowhere = await runner().run('nowhere', local);
    expect(nowhere.status).toBe('error');
    expect(nowhere.steps[0]?.error).toBe('There is no flow nope.');
  });

  it('knows which endpoints a flow calls, so changes can be confirmed first', () => {
    const tests = runner();
    expect(tests.callsOf({ type: 'flow', flow: 'checkout' })).toEqual(['api.create', 'api.order']);
  });
});
