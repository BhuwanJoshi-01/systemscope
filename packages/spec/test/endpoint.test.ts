import { describe, expect, it } from 'vitest';
import { Endpoint, isMutating } from '../src/schema/endpoint.ts';

describe('Endpoint', () => {
  it('accepts an HTTP endpoint with examples', () => {
    const result = Endpoint.safeParse({
      method: 'POST',
      path: '/auth/login',
      summary: 'Sign in',
      auth: 'none',
      safe: true,
      touches: ['db', 'cache'],
      limits: { requests: 20, window: '60s' },
      budget: { p95: '250ms' },
      body: { email: 'a@example.com', password: '${env:PASSWORD}' },
      response: { status: 200, schema: 'openapi:openapi.yaml#/components/schemas/Session' },
      handler: 'src/routes/auth.ts:42',
      evidence: 'src/routes/auth.ts:42',
      confidence: 'confirmed',
    });
    expect(result.success).toBe(true);
  });

  it('accepts GraphQL operations and channels', () => {
    expect(Endpoint.safeParse({ operation: 'GetOrders' }).success).toBe(true);
    expect(Endpoint.safeParse({ channel: '/ws/orders' }).success).toBe(true);
  });

  it.each([
    [{}, 'nothing'],
    [{ method: 'GET' }, 'a method without a path'],
    [{ path: '/x' }, 'a path without a method'],
    [{ method: 'GET', path: '/x', operation: 'Q' }, 'two shapes at once'],
    [{ operation: 'Q', channel: '/c' }, 'operation and channel'],
  ])('rejects %j (%s)', (input, _reason) => {
    const result = Endpoint.safeParse(input);
    expect(result.success).toBe(false);
  });

  it('rejects lowercase methods, relative paths and unknown keys', () => {
    expect(Endpoint.safeParse({ method: 'get', path: '/x' }).success).toBe(false);
    expect(Endpoint.safeParse({ method: 'GET', path: 'x' }).success).toBe(false);
    expect(Endpoint.safeParse({ method: 'GET', path: '/x', url: '/x' }).success).toBe(false);
  });
});

describe('isMutating', () => {
  it.each([
    [{ method: 'GET' }, false],
    [{ method: 'HEAD' }, false],
    [{ method: 'POST' }, true],
    [{ method: 'DELETE' }, true],
    [{ method: 'POST', safe: true }, false],
    [{ method: 'GET', mutating: true }, true],
    [{ operation: 'GetOrders' }, false],
  ] as const)('%j -> %s', (endpoint, expected) => {
    expect(isMutating(endpoint)).toBe(expected);
  });
});
