import { describe, expect, it } from 'vitest';
import { defaultMode, Edge, isAsync, PROTOCOLS, protocolName } from '../src/schema/edge.ts';

describe('Edge', () => {
  it('accepts a minimal and a full edge', () => {
    expect(Edge.safeParse({ to: 'db', protocol: 'sql' }).success).toBe(true);
    expect(
      Edge.safeParse({
        to: 'queue',
        protocol: 'amqp',
        mode: 'publish',
        name: 'events',
        label: 'order events',
        topic: 'order.created',
        budget: { p95: '20ms' },
        evidence: 'src/orders.ts:88',
        confidence: 'confirmed',
      }).success,
    ).toBe(true);
  });

  it('lists the endpoints a caller uses', () => {
    expect(Edge.safeParse({ to: 'api', protocol: 'http', calls: ['auth.login'] }).success).toBe(
      true,
    );
  });

  it('rejects unknown protocols, modes and keys', () => {
    expect(Edge.safeParse({ to: 'db', protocol: 'postgres' }).success).toBe(false);
    expect(Edge.safeParse({ to: 'db', protocol: 'sql', mode: 'query' }).success).toBe(false);
    expect(Edge.safeParse({ to: 'db', protocol: 'sql', from: 'api' }).success).toBe(false);
    expect(Edge.safeParse({ protocol: 'sql' }).success).toBe(false);
  });
});

describe('defaultMode and isAsync', () => {
  it('has a default mode for every protocol', () => {
    for (const protocol of PROTOCOLS) expect(defaultMode(protocol)).toBeTruthy();
  });
  it('treats publish and subscribe as async', () => {
    expect(isAsync({ protocol: 'amqp' })).toBe(true);
    expect(isAsync({ protocol: 'http' })).toBe(false);
    expect(isAsync({ protocol: 'redis', mode: 'subscribe' })).toBe(true);
    expect(isAsync({ protocol: 'kafka', mode: 'read' })).toBe(false);
  });
});

describe('protocolName', () => {
  it('writes each protocol as people do', () => {
    expect(
      ['http', 'grpc', 'websocket', 'redis', 'sqs'].map((p) => protocolName(p as never)),
    ).toEqual(['HTTP', 'gRPC', 'WebSocket', 'Redis', 'SQS']);
    for (const protocol of PROTOCOLS) expect(protocolName(protocol)).toMatch(/\S/);
  });
});
