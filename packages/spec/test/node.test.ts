import { describe, expect, it } from 'vitest';
import { defaultProbe, NODE_KINDS, Node, nodeLayer } from '../src/schema/node.ts';

describe('Node', () => {
  it('accepts a service with endpoints and edges', () => {
    const result = Node.safeParse({
      kind: 'service',
      label: 'Orders API',
      group: 'core',
      tech: ['typescript', 'express'],
      code: 'services/orders',
      otel: { serviceName: 'orders-api' },
      health: { path: '/health', budget: { p95: '50ms' } },
      limits: { requests: 300, window: '60s' },
      endpoints: {
        'orders.get': { method: 'GET', path: '/orders/{id}' },
        'orders.create': { method: 'POST', path: '/orders', touches: ['db'] },
      },
      uses: [{ to: 'db', protocol: 'sql' }],
      envs: ['local', 'staging'],
      evidence: 'docker-compose.yml:4',
      confidence: 'confirmed',
    });
    expect(result.success).toBe(true);
  });

  it('accepts an external service with hosts', () => {
    expect(
      Node.safeParse({ kind: 'external', tech: ['stripe'], hosts: ['api.stripe.com'] }).success,
    ).toBe(true);
  });

  it('reports the path of a bad nested endpoint', () => {
    const result = Node.safeParse({ kind: 'service', endpoints: { 'x.get': { method: 'GET' } } });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['endpoints', 'x.get']);
  });

  it('rejects unknown kinds and keys', () => {
    expect(Node.safeParse({ kind: 'microservice' }).success).toBe(false);
    expect(Node.safeParse({ kind: 'service', port: 3000 }).success).toBe(false);
  });
});

describe('nodeLayer', () => {
  it('maps every kind to a layer', () => {
    for (const kind of NODE_KINDS) expect(nodeLayer(kind)).toBeTruthy();
    expect(nodeLayer('frontend')).toBe('client');
    expect(nodeLayer('database')).toBe('data');
    expect(nodeLayer('external')).toBe('external');
  });
});

describe('defaultProbe', () => {
  it.each([
    [{ kind: 'database', tech: ['postgresql'] }, 'postgres'],
    [{ kind: 'database', tech: ['MariaDB'] }, 'mysql'],
    [{ kind: 'cache', tech: ['valkey'] }, 'redis'],
    [{ kind: 'queue', tech: ['bullmq'] }, 'redis'],
    [{ kind: 'service', tech: ['go', 'grpc'] }, 'grpc'],
    [{ kind: 'service', tech: ['grpc'], health: { path: '/healthz' } }, 'http'],
    [{ kind: 'queue', tech: ['rabbitmq'] }, 'tcp'],
    [{ kind: 'service', tech: ['go'] }, 'http'],
    [{ kind: 'external' }, undefined],
    [{ kind: 'service', health: { probe: 'tcp' } }, 'tcp'],
    [{ kind: 'worker', health: { path: '/healthz' } }, 'http'],
    [{ kind: 'service', health: { skip: true } }, undefined],
  ] as const)('%j -> %s', (node, probe) => {
    expect(defaultProbe(node)).toBe(probe);
  });
});
