import { readFileSync } from 'node:fs';
import { additionEdit, applyOps, buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { LiveFindings, manifestPath, protocolOf } from '../src/live/findings.ts';
import { LiveIngest } from '../src/live/ingest.ts';
import { LiveMap } from '../src/live/map.ts';
import { decodeProtobuf, type ReceivedSpan } from '../src/live/otlp.ts';
import { LiveStore } from '../src/live/store.ts';

const trace = decodeProtobuf(readFileSync(new URL('./fixtures/otlp/node.pb', import.meta.url)));

/** Takes the fixture trace in with this map, and lists what it lacks. */
function findingsFor(input: unknown, spans: ReceivedSpan[] = trace.spans, now = () => 1_000) {
  const manifest = Manifest.parse(input);
  const graph = buildGraph(manifest);
  const findings = new LiveFindings({ manifestFile: () => 'systemscope.yaml', now });
  const ingest = new LiveIngest({
    store: new LiveStore(),
    map: () => new LiveMap(manifest, graph),
    onPlaced: (span, placed) => findings.record(span, placed, graph),
  });
  ingest.accept({ spans, rejected: 0 });
  return { findings, manifest };
}

// The fixture's system, with pieces missing: the browser's service, the API's endpoints, and
// the API's arrows to Stripe and to the queue.
const lacking = {
  version: 1,
  name: 'shop',
  nodes: {
    api: {
      kind: 'service',
      otel: { serviceName: 'shop-api' },
      uses: [{ to: 'db', protocol: 'sql' }],
    },
    db: { kind: 'database', tech: ['postgresql'] },
    orders: { kind: 'queue', tech: ['kafka'], topics: ['orders'] },
    stripe: { kind: 'external', hosts: ['api.stripe.com'] },
  },
};

describe('what live traffic shows the map lacks', () => {
  it('finds a service, an endpoint and two arrows, each with the line to add', () => {
    const { findings } = findingsFor(lacking);
    expect(
      findings.list().map(({ key, label, suggestion }) => ({
        key,
        label,
        yaml: suggestion?.yaml,
        under: suggestion?.under,
      })),
    ).toEqual([
      {
        key: 'edge:api->orders',
        label: 'api → orders',
        under: 'nodes.api.uses',
        yaml: '- { to: orders, protocol: kafka, mode: publish }',
      },
      {
        key: 'edge:api->stripe',
        label: 'api → stripe',
        under: 'nodes.api.uses',
        yaml: '- { to: stripe, protocol: http }',
      },
      {
        key: 'endpoint:api:GET /products/{id}',
        label: 'GET /products/{id}',
        under: 'nodes.api.endpoints',
        yaml: 'products.get: { method: GET, path: "/products/{id}" }',
      },
      {
        key: 'service:web-shop',
        label: 'web-shop',
        under: 'nodes',
        yaml: 'web-shop: { kind: service, otel: { serviceName: web-shop } }',
      },
    ]);
  });

  it('suggests additions the map can make, until it lacks nothing', () => {
    /** Adds every suggestion, as the tray's Add does, and finds again on the grown map. */
    const grow = (input: unknown) => {
      const { findings, manifest } = findingsFor(input);
      let next = manifest;
      for (const finding of findings.list()) {
        const add = finding.suggestion?.add;
        if (add) next = applyOps(next, [additionEdit(next, add)]);
      }
      expect(Manifest.safeParse(next).success).toBe(true);
      return { keys: findings.list().map((finding) => finding.key), next };
    };
    const first = grow(lacking);
    expect(first.keys).toHaveLength(4);
    // With web-shop on the map, its call to the API shows: one more arrow, then nothing.
    const second = grow(first.next);
    expect(second.keys).toEqual(['edge:web-shop->api']);
    expect(grow(second.next).keys).toEqual([]);
  });

  it('suggests an outside part for a host no part has', () => {
    const { stripe: _, ...nodes } = lacking.nodes;
    const { findings } = findingsFor({ ...lacking, nodes });
    expect(findings.list().find((finding) => finding.kind === 'host')).toMatchObject({
      key: 'host:api.stripe.com',
      node: 'api',
      suggestion: {
        yaml: 'stripe: { kind: external, hosts: [api.stripe.com] }',
        add: { path: ['nodes', 'stripe'] },
      },
    });
  });

  it("draws a message taken from a queue as the taker's arrow, subscribing", () => {
    const consumer: ReceivedSpan = {
      traceId: '5b8efff798038103d269b633813fc60c',
      spanId: '7777777777777777',
      name: 'orders process',
      kind: 'consumer',
      startNs: 0n,
      endNs: 1n,
      attributes: { 'messaging.system': 'kafka', 'messaging.destination.name': 'orders' },
      status: 'unset',
      resource: { 'service.name': 'worker' },
    };
    const { findings } = findingsFor(
      { ...lacking, nodes: { ...lacking.nodes, worker: { kind: 'worker' } } },
      [consumer],
    );
    expect(findings.list()).toMatchObject([
      {
        key: 'edge:worker->orders',
        label: 'orders → worker',
        suggestion: {
          under: 'nodes.worker.uses',
          yaml: '- { to: orders, protocol: kafka, mode: subscribe }',
        },
      },
    ]);
  });

  it('counts a finding seen again, and forgets one not seen for 15 minutes', () => {
    let now = 1_000;
    const manifest = Manifest.parse(lacking);
    const graph = buildGraph(manifest);
    const findings = new LiveFindings({ manifestFile: () => 'systemscope.yaml', now: () => now });
    const map = new LiveMap(manifest, graph);
    const stripe = trace.spans.find((span) => span.name === 'POST') as ReceivedSpan;
    findings.record(stripe, map.place(stripe), graph);
    findings.record(stripe, map.place(stripe), graph);
    expect(findings.list()).toMatchObject([{ key: 'edge:api->stripe', count: 2 }]);
    now += 15 * 60_000 + 1;
    expect(findings.list()).toEqual([]);
  });
});

describe('how a finding is written', () => {
  it('writes routes as the manifest does', () => {
    expect(manifestPath('/products/:id')).toBe('/products/{id}');
    expect(manifestPath('/files/:name?')).toBe('/files/{name}');
    expect(manifestPath('/users/<int:id>/posts/<slug>')).toBe('/users/{id}/posts/{slug}');
    expect(manifestPath('/blog/[slug]/[...rest]')).toBe('/blog/{slug}/{rest}');
    expect(manifestPath('/orders/{id}')).toBe('/orders/{id}');
  });

  it('names the protocol from what the span says', () => {
    const span = (attributes: ReceivedSpan['attributes']) =>
      ({ ...trace.spans[0], attributes }) as ReceivedSpan;
    expect(protocolOf(span({ 'db.system': 'postgresql' }))).toBe('sql');
    expect(protocolOf(span({ 'db.system.name': 'valkey' }))).toBe('redis');
    expect(protocolOf(span({ 'db.system': 'mongodb' }))).toBe('mongodb');
    expect(protocolOf(span({ 'messaging.system': 'rabbitmq' }))).toBe('amqp');
    expect(protocolOf(span({ 'messaging.system': 'aws_sqs' }))).toBe('sqs');
    expect(protocolOf(span({ 'messaging.system': 'bullmq' }))).toBe('event');
    expect(protocolOf(span({ 'rpc.system': 'grpc' }))).toBe('grpc');
    expect(protocolOf(span({ 'rpc.service': 'S3' }))).toBe('s3');
    expect(protocolOf(span({ 'network.protocol.name': 'smtp' }))).toBe('smtp');
    expect(protocolOf(span({ 'http.request.method': 'GET' }))).toBe('http');
  });
});
