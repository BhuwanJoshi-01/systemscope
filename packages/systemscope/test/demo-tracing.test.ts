import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildGraph, Manifest } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createDemoApi, DEMO_SHOPPER, listenOn } from '../src/demo/mock-api.ts';
import { DemoTracer, traceparentOf } from '../src/demo/tracing.ts';
import { startDemoTraffic } from '../src/demo/traffic.ts';
import { LiveMap, traceSpanOf } from '../src/live/map.ts';
import { decodeJson, type ReceivedSpan } from '../src/live/otlp.ts';

const demo = Manifest.parse(
  parse(
    readFileSync(new URL('../../../examples/demo-shop/systemscope.yaml', import.meta.url), 'utf8'),
  ),
);
const map = new LiveMap(demo, buildGraph(demo));
const credentials = { password: 'pw-test', adminToken: 'admin-test' };

let collector: Server;
let endpoint = '';
/** Every span exported to the collector, decoded as the runner decodes it. */
const received: ReceivedSpan[] = [];

beforeAll(async () => {
  collector = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      received.push(...decodeJson(body).spans);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/v1/traces`;
});
afterAll(async () => {
  collector.closeAllConnections();
  await new Promise((resolve) => collector.close(() => resolve(null)));
});

async function api(tracer: DemoTracer, paidAfterMs = 50) {
  const server = createDemoApi(credentials, paidAfterMs, tracer);
  const port = await listenOn(server, 0);
  return {
    base: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The hops a trace's spans make on the demo map, as "from->to (found by)". */
const hops = (spans: ReceivedSpan[]) => {
  const context = spans.map(traceSpanOf);
  return spans
    .map((span) => map.place(span, context))
    .filter((placed) => placed.from && placed.to)
    .map((placed) => `${placed.from}->${placed.to}${placed.edge ? '' : ' (undeclared)'}`)
    .sort();
};

describe("the demo's own traces", () => {
  it('traces a call under its traceparent, and every part it calls lands on the demo map', async () => {
    received.length = 0;
    const tracer = new DemoTracer();
    tracer.start(endpoint);
    const shop = await api(tracer);
    const caller = { traceId: '5b8efff798038103d269b633813fc60c', spanId: '1111111111111111' };
    for (const path of ['/products', '/products/2', '/products/search?q=lamp']) {
      await fetch(`${shop.base}${path}`, { headers: { traceparent: traceparentOf(caller) } });
    }
    await tracer.flush();
    const servers = received.filter((span) => span.kind === 'server');
    expect(servers.map((span) => span.name).sort()).toEqual([
      'GET /products',
      'GET /products/:id',
      'GET /products/search',
    ]);
    // Each server span hangs under the caller's span, as a traceparent says.
    expect(new Set(servers.map((span) => span.parentSpanId))).toEqual(new Set([caller.spanId]));
    expect(new Set(received.map((span) => span.traceId))).toEqual(new Set([caller.traceId]));
    expect(servers.map((span) => map.place(span).endpoint).sort()).toEqual([
      'api.products.get',
      'api.products.list',
      'api.products.search',
    ]);
    expect(hops(received)).toEqual([
      'api->cache',
      'api->db',
      'api->db',
      'api->images',
      'api->search',
    ]);
    await tracer.stop();
    await shop.close();
  });

  it('follows an order to the worker: the queue, Stripe, the database and the receipt', async () => {
    received.length = 0;
    const tracer = new DemoTracer();
    tracer.start(endpoint);
    const shop = await api(tracer, 50);
    const signIn = await fetch(`${shop.base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: DEMO_SHOPPER, password: credentials.password }),
    });
    const { token } = (await signIn.json()) as { token: string };
    const placed = await fetch(`${shop.base}/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(placed.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 120));
    await tracer.flush();
    const order = received.filter(
      (span) => span.traceId === received.find((s) => s.name === 'POST /orders')?.traceId,
    );
    expect(
      order.map((span) => `${span.resource['service.name']} ${span.kind} ${span.name}`).sort(),
    ).toEqual([
      'shop-api client INSERT shop.orders',
      'shop-api producer order.created publish',
      'shop-api server POST /orders',
      'shop-worker client POST',
      'shop-worker client UPDATE shop.orders',
      'shop-worker client send receipt',
      'shop-worker consumer order.created process',
    ]);
    // The worker's job is a child of the publish, as a queue's trace context carries it.
    const publish = order.find((span) => span.kind === 'producer');
    expect(order.find((span) => span.kind === 'consumer')?.parentSpanId).toBe(publish?.spanId);
    expect(hops(order)).toEqual([
      'api->db',
      'api->jobs',
      'jobs->worker',
      'worker->db',
      'worker->mail',
      'worker->stripe',
    ]);
    await tracer.stop();
    await shop.close();
  });

  it('records nothing until it knows where the runner is', async () => {
    received.length = 0;
    const tracer = new DemoTracer();
    const shop = await api(tracer);
    await fetch(`${shop.base}/products`);
    tracer.start(endpoint);
    await tracer.flush();
    expect(received).toEqual([]);
    await tracer.stop();
    await shop.close();
  });

  it('sends shoppers from the web shop, the admin app and the mobile app', async () => {
    received.length = 0;
    const tracer = new DemoTracer();
    tracer.start(endpoint);
    const shop = await api(tracer);
    // A random number that walks through every action in turn.
    let n = 0;
    const steps = [0.1, 0.45, 0.6, 0.72, 0.84, 0.95];
    const traffic = startDemoTraffic({
      tracer,
      api: shop.base,
      credentials,
      pace: [1, 2],
      random: () => steps[n++ % steps.length] ?? 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    traffic.stop();
    await new Promise((resolve) => setTimeout(resolve, 120));
    await tracer.flush();
    const services = new Set(received.map((span) => String(span.resource['service.name'])));
    for (const service of ['web', 'admin', 'mobile', 'shop-api', 'shop-worker']) {
      expect(services, service).toContain(service);
    }
    const all = hops(received);
    for (const hop of ['web->api', 'admin->api', 'mobile->api', 'api->jobs', 'jobs->worker']) {
      expect(all, hop).toContain(hop);
    }
    expect(all.filter((hop) => hop.includes('undeclared'))).toEqual([]);
    await tracer.stop();
    await shop.close();
  });
});
