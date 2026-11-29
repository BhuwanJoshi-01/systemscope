import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { forPlacing, LiveMap, PLACING_ATTRIBUTES, traceSpanOf } from '../src/live/map.ts';
import { decodeProtobuf, type ReceivedSpan } from '../src/live/otlp.ts';

const manifest = Manifest.parse({
  version: 1,
  name: 'shop',
  nodes: {
    web: {
      kind: 'frontend',
      otel: { serviceName: 'web-shop' },
      uses: [{ to: 'api', protocol: 'http' }],
    },
    api: {
      kind: 'service',
      otel: { serviceName: 'shop-api' },
      endpoints: {
        'products.get': { method: 'GET', path: '/products/{id}' },
        'products.list': { method: 'GET', path: '/products' },
      },
      uses: [
        { to: 'db', protocol: 'sql' },
        { to: 'orders', protocol: 'kafka', mode: 'publish' },
      ],
    },
    worker: { kind: 'worker', uses: [{ to: 'orders', protocol: 'kafka', mode: 'subscribe' }] },
    db: { kind: 'database', tech: ['postgresql'] },
    cache: { kind: 'cache', tech: ['redis'] },
    orders: { kind: 'queue', tech: ['kafka'], topics: ['orders'] },
    stripe: { kind: 'external', hosts: ['api.stripe.com'] },
  },
  environments: {
    local: {
      kind: 'local',
      urls: { api: 'http://127.0.0.1:4401', web: 'http://localhost:5173' },
      connections: {
        cache: 'redis://127.0.0.1:6380',
        db: 'postgres://shop:${env:DB_PASSWORD}@db.internal:5432/shop',
        orders: '${env:KAFKA_URL}',
      },
    },
  },
});
const live = new LiveMap(manifest, buildGraph(manifest));

const trace = decodeProtobuf(
  readFileSync(new URL('./fixtures/otlp/node.pb', import.meta.url)),
).spans;
const byId = (id: string) => trace.find((span) => span.spanId === id) as ReceivedSpan;

/** A span with just the parts a test sets. */
const span = (overrides: Partial<ReceivedSpan>): ReceivedSpan => ({
  traceId: '5b8efff798038103d269b633813fc60c',
  spanId: '9999999999999999',
  name: 'call',
  kind: 'client',
  startNs: 0n,
  endNs: 1n,
  attributes: {},
  status: 'unset',
  resource: { 'service.name': 'shop-api' },
  ...overrides,
});

describe('placing spans on the map', () => {
  it('finds every hop of a real trace: who sent it, what it answered, where it went', () => {
    const context = trace.map(traceSpanOf);
    const placed = Object.fromEntries(
      trace.map((each) => [each.spanId.slice(0, 1), live.place(each, context)]),
    );
    expect(placed).toEqual({
      // The browser's fetch: shop-api answered it, as its server span says.
      '1': {
        node: 'web',
        target: 'api',
        foundBy: 'child span',
        edge: 'web->api',
        from: 'web',
        to: 'api',
      },
      '2': { node: 'api', endpoint: 'api.products.get' },
      // New attribute names: db.system.name and server.address, and "db" is the part's name.
      '3': {
        node: 'api',
        target: 'db',
        foundBy: 'database',
        edge: 'api->db',
        from: 'api',
        to: 'db',
      },
      // Old attribute names: net.peer.name; Stripe is not declared as used, so no edge.
      '4': { node: 'api', target: 'stripe', foundBy: 'address', from: 'api', to: 'stripe' },
      '5': {
        node: 'api',
        target: 'orders',
        foundBy: 'messaging',
        edge: 'api->orders',
        from: 'api',
        to: 'orders',
      },
      '6': { node: 'api' },
    });
  });

  it('knows parts by their otel service name, then by their id, in any case', () => {
    expect(live.nodeOf('shop-api')).toBe('api');
    expect(live.nodeOf('SHOP-API')).toBe('api');
    expect(live.nodeOf('worker')).toBe('worker');
    expect(live.nodeOf('nobody')).toBeUndefined();
    expect(live.nodeOf(undefined)).toBeUndefined();
  });

  it('matches a server span by its route, else by its concrete path', () => {
    const server = (attributes: ReceivedSpan['attributes']) =>
      live.place(span({ kind: 'server', attributes })).endpoint;
    expect(server({ 'http.method': 'GET', 'http.route': '/products/:id' })).toBe(
      'api.products.get',
    );
    expect(server({ 'http.request.method': 'get', 'url.path': '/products' })).toBe(
      'api.products.list',
    );
    expect(server({ 'http.method': 'GET', 'http.target': '/products/7?full=1' })).toBe(
      'api.products.get',
    );
    expect(server({ 'http.method': 'DELETE', 'url.path': '/products/7' })).toBeUndefined();
    expect(server({ 'url.path': '/products' })).toBeUndefined();
  });

  it('finds a call by its address: environment URLs, connections, loopback in any spelling', () => {
    const target = (attributes: ReceivedSpan['attributes'], service = 'web-shop') =>
      live.place(span({ attributes, resource: { 'service.name': service } })).target;
    expect(target({ 'url.full': 'http://localhost:4401/products' })).toBe('api');
    expect(target({ 'server.address': '::1', 'server.port': 4401 })).toBe('api');
    expect(target({ 'http.host': '127.0.0.1:4401' })).toBe('api');
    // A Redis call with no address goes to the only Redis on the map; one with an address, there.
    expect(target({ 'db.system': 'redis' }, 'shop-api')).toBe('cache');
    expect(
      target(
        { 'db.system': 'redis', 'net.peer.name': 'localhost', 'net.peer.port': '6380' },
        'shop-api',
      ),
    ).toBe('cache');
    // A placeholder that hides a password leaves the host known; one that is the whole address
    // leaves nothing to match.
    expect(target({ 'server.address': 'db.internal', 'server.port': 5432 })).toBe('db');
    expect(target({ 'server.address': 'placeholder', 'server.port': 80 })).toBeUndefined();
    expect(target({ 'server.address': 'example.org', 'server.port': 5432 })).toBeUndefined();
  });

  it('trusts peer.service first, and never sends a call to the part that made it', () => {
    expect(
      live.place(span({ attributes: { 'peer.service': 'stripe', 'server.address': 'db' } })),
    ).toMatchObject({
      target: 'stripe',
      foundBy: 'peer.service',
    });
    expect(live.place(span({ attributes: { 'peer.service': 'shop-api' } })).target).toBeUndefined();
  });

  it('draws a message received from the queue to the part that took it', () => {
    const received = live.place(
      span({
        kind: 'consumer',
        resource: { 'service.name': 'worker' },
        attributes: { 'messaging.system': 'kafka', 'messaging.destination.name': 'orders' },
      }),
    );
    // The worker declares "uses orders, subscribe"; data flows from the queue to the worker.
    expect(received).toEqual({
      node: 'worker',
      target: 'orders',
      foundBy: 'messaging',
      edge: 'worker->orders',
      from: 'orders',
      to: 'worker',
    });
  });

  it('places what it can of a span from a service the map does not have', () => {
    expect(
      live.place(
        span({
          resource: { 'service.name': 'mystery' },
          attributes: { 'url.full': 'http://127.0.0.1:4401/' },
        }),
      ),
    ).toEqual({
      target: 'api',
      foundBy: 'address',
    });
    expect(live.place(byId('6666666666666666'))).toEqual({ node: 'api' });
  });
});

describe('a span cut down for placing', () => {
  it('places every golden span just as the whole span does', () => {
    for (const file of ['node.pb', 'python.pb', 'go.pb']) {
      const spans = decodeProtobuf(
        readFileSync(new URL(`./fixtures/otlp/${file}`, import.meta.url)),
      ).spans;
      const context = spans.map(traceSpanOf);
      for (const each of spans) {
        expect(live.place(forPlacing(each), context), `${file} ${each.name}`).toEqual(
          live.place(each, context),
        );
      }
    }
  });

  it('keeps only what placing reads, its text cut short', () => {
    const huge = 'x'.repeat(1_000_000);
    const slim = forPlacing(
      span({
        name: huge,
        statusMessage: huge,
        attributes: { 'server.address': huge, 'db.statement': huge, 'http.request.method': 'GET' },
        resource: { 'service.name': huge, 'host.name': 'box' },
      }),
    );
    expect(slim.name.length).toBe(512);
    expect(slim.statusMessage).toBeUndefined();
    expect(Object.keys(slim.attributes).sort()).toEqual(['http.request.method', 'server.address']);
    expect((slim.attributes['server.address'] as string).length).toBe(512);
    expect(Object.keys(slim.resource)).toEqual(['service.name']);
    expect([...PLACING_ATTRIBUTES].every((key) => key.includes('.'))).toBe(true);
  });
});
