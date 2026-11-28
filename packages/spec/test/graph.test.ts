import { describe, expect, it } from 'vitest';
import { buildGraph, findEdge, neighbours, resolveEndpointRef } from '../src/graph.ts';
import { Manifest } from '../src/index.ts';

const manifest = Manifest.parse({
  version: 1,
  name: 'shop',
  groups: { backend: { label: 'Backend' }, data: { label: 'Data', parent: 'backend' } },
  nodes: {
    web: { kind: 'frontend', uses: [{ to: 'api', protocol: 'http', calls: ['orders.get'] }] },
    api: {
      kind: 'service',
      label: 'Orders API',
      group: 'backend',
      endpoints: {
        'orders.get': { method: 'GET', path: '/orders/{orderId}' },
        'orders.create': { method: 'POST', path: '/orders' },
        live: { channel: '/ws/orders' },
      },
      uses: [
        { to: 'db', protocol: 'sql' },
        { to: 'queue', protocol: 'amqp', name: 'events' },
        { to: 'queue', protocol: 'amqp', name: 'audit' },
      ],
    },
    worker: { kind: 'worker', uses: [{ to: 'queue', protocol: 'amqp', mode: 'subscribe' }] },
    db: { kind: 'database', tech: ['postgresql'], group: 'data' },
    queue: { kind: 'queue', group: 'data' },
  },
});

describe('buildGraph', () => {
  const graph = buildGraph(manifest);

  it('builds nodes with labels, layers and groups', () => {
    expect(graph.nodes.get('api')).toMatchObject({
      label: 'Orders API',
      layer: 'compute',
      group: 'backend',
    });
    expect(graph.nodes.get('web')?.label).toBe('web');
    expect(graph.nodes.get('db')?.layer).toBe('data');
  });

  it('nests groups', () => {
    expect(graph.groups.get('backend')).toMatchObject({ nodes: ['api'], groups: ['data'] });
    expect(graph.groups.get('data')?.nodes).toEqual(['db', 'queue']);
  });

  it('gives edges canonical ids and default modes', () => {
    expect(graph.edges.map((e) => e.id)).toEqual([
      'web->api',
      'api->db',
      'api->queue#events',
      'api->queue#audit',
      'worker->queue',
    ]);
    expect(graph.edgesById.get('api->db')).toMatchObject({
      mode: 'readwrite',
      async: false,
      index: 0,
    });
  });

  it('draws subscribe edges from the queue to the consumer', () => {
    expect(graph.edgesById.get('worker->queue')).toMatchObject({
      async: true,
      flowFrom: 'queue',
      flowTo: 'worker',
    });
  });

  it('indexes endpoints by id and by canonical route', () => {
    expect(graph.endpoints.get('api.orders.get')?.routeKey).toBe('GET /orders/{}');
    expect(graph.routes.get('api:POST /orders')?.id).toBe('orders.create');
    expect(graph.endpoints.get('api.live')?.routeKey).toBeUndefined();
  });

  it('resolves endpoint references either way', () => {
    expect(resolveEndpointRef(graph, 'api.orders.get')?.id).toBe('orders.get');
    expect(resolveEndpointRef(graph, 'api:GET /orders/{id}')?.id).toBe('orders.get');
    expect(resolveEndpointRef(graph, 'api.nope')).toBeUndefined();
    expect(resolveEndpointRef(graph, 'garbage')).toBeUndefined();
  });

  it('finds edges and neighbours', () => {
    expect(findEdge(graph, 'api', 'queue', 'audit')?.id).toBe('api->queue#audit');
    expect(findEdge(graph, 'api', 'queue')).toBeUndefined();
    const queue = neighbours(graph, 'queue');
    expect(queue.incoming.map((e) => e.id)).toEqual(['api->queue#events', 'api->queue#audit']);
    expect(queue.outgoing.map((e) => e.id)).toEqual(['worker->queue']);
  });

  it('keeps duplicate edges usable with unique ids', () => {
    const dup = buildGraph(
      Manifest.parse({
        version: 1,
        name: 'dup',
        nodes: {
          a: {
            kind: 'service',
            uses: [
              { to: 'b', protocol: 'http' },
              { to: 'b', protocol: 'http' },
            ],
          },
          b: { kind: 'service' },
        },
      }),
    );
    expect(dup.edges.map((e) => e.id)).toEqual(['a->b', 'a->b~2']);
  });
});
