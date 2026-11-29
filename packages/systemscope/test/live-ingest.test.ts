import { readFileSync } from 'node:fs';
import { buildGraph, type LiveHop, type LiveHopsEvent, Manifest } from '@systemscope/spec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveFeed } from '../src/live/feed.ts';
import { LiveIngest } from '../src/live/ingest.ts';
import { LiveMap } from '../src/live/map.ts';
import { decodeProtobuf } from '../src/live/otlp.ts';
import { LiveStore } from '../src/live/store.ts';
import { Redactor } from '../src/secrets/redact.ts';

// The map of the system in fixtures/otlp: no environment URLs, so a call is placed only by
// the server span it caused, its database, its topic or an external host.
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
      endpoints: { 'products.get': { method: 'GET', path: '/products/{id}' } },
      uses: [
        { to: 'db', protocol: 'sql' },
        { to: 'orders', protocol: 'kafka', mode: 'publish' },
      ],
    },
    db: { kind: 'database', tech: ['postgresql'] },
    orders: { kind: 'queue', tech: ['kafka'], topics: ['orders'] },
    stripe: { kind: 'external', hosts: ['api.stripe.com'] },
  },
});
const map = new LiveMap(manifest, buildGraph(manifest));
const trace = decodeProtobuf(readFileSync(new URL('./fixtures/otlp/node.pb', import.meta.url)));

function setup() {
  const store = new LiveStore();
  const hops: LiveHop[] = [];
  const ingest = new LiveIngest({ store, map: () => map, onHop: (hop) => hops.push(hop) });
  return { store, hops, ingest };
}

const route = (hop: LiveHop) => `${hop.from}->${hop.to}${hop.edge ? '' : ' (undeclared)'}`;

describe('taking in spans', () => {
  it('places a whole trace and passes on each call between two parts', () => {
    const { store, hops, ingest } = setup();
    expect(ingest.accept(trace)).toBe(6);
    expect(hops.map(route)).toEqual([
      'web->api',
      'api->db',
      'api->stripe (undeclared)',
      'api->orders',
    ]);
    expect(hops[2]).toMatchObject({ error: true, durationMs: 8, start: 1_700_000_000_010 });
    const spans = store.trace('5b8efff798038103d269b633813fc60c') ?? [];
    expect(spans.map((span) => span.node)).toEqual(['web', 'api', 'api', 'api', 'api', 'api']);
    expect(spans.find((span) => span.kind === 'server')?.endpoint).toBe('api.products.get');
  });

  it('places a call when its server span comes in a later batch', () => {
    const { store, hops, ingest } = setup();
    const fetch = trace.spans.filter((span) => span.resource['service.name'] === 'web-shop');
    const api = trace.spans.filter((span) => span.resource['service.name'] === 'shop-api');
    ingest.accept({ spans: fetch, rejected: 0 });
    // No URL on the map says where 127.0.0.1:4401 is: the call waits for its server span.
    expect(hops).toEqual([]);
    ingest.accept({ spans: api, rejected: 0 });
    expect(hops.map(route)).toEqual([
      'api->db',
      'api->stripe (undeclared)',
      'api->orders',
      'web->api',
    ]);
    const kept = store
      .trace('5b8efff798038103d269b633813fc60c')
      ?.find((span) => span.service === 'web-shop');
    expect(kept).toMatchObject({ node: 'web', target: 'api', edge: 'web->api' });
  });

  it('keeps only safe attributes, and knows no part without a map', () => {
    const store = new LiveStore();
    const redactor = new Redactor();
    const ingest = new LiveIngest({ store, map: () => undefined, redactor });
    ingest.accept(trace);
    const spans = store.trace('5b8efff798038103d269b633813fc60c') ?? [];
    const text = JSON.stringify(spans);
    for (const hidden of ['SELECT * FROM products', 'sk_test_fixture', 'session=abc', 'test.int']) {
      expect(text).not.toContain(hidden);
    }
    expect(spans.find((span) => span.name === 'POST')?.attributes).toEqual({
      'http.method': 'POST',
      'net.peer.name': 'api.stripe.com',
      'http.status_code': 402,
      'url.path': '/v1/charges',
      'server.address': 'api.stripe.com',
    });
    expect(spans.some((span) => span.node !== undefined)).toBe(false);
  });
});

describe('the feed of calls', () => {
  afterEach(() => vi.useRealTimers());

  const hop = (n: number, from = 'api', to = 'db', error = false): LiveHop => ({
    traceId: 't',
    spanId: String(n),
    from,
    to,
    start: n,
    durationMs: 1,
    error,
  });

  it('sends calls a quarter second at a time, and nothing while none arrive', () => {
    vi.useFakeTimers();
    const sent: LiveHopsEvent[] = [];
    const feed = new LiveFeed((event) => sent.push(event));
    feed.push(hop(1));
    feed.push(hop(2));
    vi.advanceTimersByTime(249);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ hops: [hop(1), hop(2)] }]);
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(1);
    feed.close();
  });

  it('counts calls past the first 200 per pair of parts', () => {
    vi.useFakeTimers();
    const sent: LiveHopsEvent[] = [];
    const feed = new LiveFeed((event) => sent.push(event), { max: 2 });
    for (const each of [hop(1), hop(2), hop(3), hop(4, 'api', 'db', true), hop(5, 'web', 'api')]) {
      feed.push(each);
    }
    feed.flush();
    expect(sent).toEqual([
      {
        hops: [hop(1), hop(2)],
        more: [
          { from: 'api', to: 'db', count: 2, errors: 1 },
          { from: 'web', to: 'api', count: 1, errors: 0 },
        ],
      },
    ]);
  });
});

describe('a span that carries megabytes', () => {
  it('keeps its name, service and status message cut short, with known secrets hidden', () => {
    const store = new LiveStore();
    const redactor = new Redactor();
    // Built at run time, so the secret scanner never sees a literal.
    const secret = ['tok', 'live', '9f1c2e'].join('-');
    redactor.track(secret);
    const ingest = new LiveIngest({ store, map: () => undefined, redactor });
    const huge = 'y'.repeat(1_000_000);
    const [source] = trace.spans;
    if (!source) throw new Error('no span in the golden trace');
    ingest.accept({
      spans: [
        {
          ...source,
          name: `${secret} ${huge}`,
          status: 'error',
          statusMessage: huge,
          resource: { 'service.name': huge },
        },
      ],
      rejected: 0,
    });
    const [kept] = store.trace(source.traceId) ?? [];
    expect(kept?.name.startsWith('[redacted]')).toBe(true);
    expect(kept?.name.length).toBeLessThanOrEqual(257);
    expect(kept?.service.length).toBeLessThanOrEqual(257);
    expect(kept?.statusMessage?.length).toBeLessThanOrEqual(257);
  });
});
