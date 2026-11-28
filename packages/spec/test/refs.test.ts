import { describe, expect, it } from 'vitest';
import { edgeId, formatEndpointRef, parseEdgeRef, parseEndpointRef } from '../src/refs.ts';

describe('parseEndpointRef', () => {
  it('splits node and endpoint id at the first dot', () => {
    expect(parseEndpointRef('api.auth.login')).toEqual({
      kind: 'id',
      node: 'api',
      endpoint: 'auth.login',
    });
  });
  it('parses method and path references', () => {
    expect(parseEndpointRef('api:GET /orders/{id}')).toEqual({
      kind: 'route',
      node: 'api',
      method: 'GET',
      path: '/orders/{id}',
    });
  });
  it('keeps dots inside a route path', () => {
    expect(parseEndpointRef('cdn:GET /assets/app.v2.js')).toMatchObject({
      kind: 'route',
      path: '/assets/app.v2.js',
    });
  });
  it.each(['api', 'api:FETCH /x', 'API.login', 'api:GET', ''])('rejects %j', (ref) => {
    expect(parseEndpointRef(ref)).toBeUndefined();
  });
  it('round-trips through formatEndpointRef', () => {
    for (const ref of ['api.auth.login', 'api:DELETE /orders/{id}']) {
      const parsed = parseEndpointRef(ref);
      expect(parsed && formatEndpointRef(parsed)).toBe(ref);
    }
  });
});

describe('parseEdgeRef and edgeId', () => {
  it('parses plain and named edges, with or without spaces', () => {
    expect(parseEdgeRef('api -> db')).toEqual({ from: 'api', to: 'db' });
    expect(parseEdgeRef('api->queue#events')).toEqual({ from: 'api', to: 'queue', name: 'events' });
  });
  it('rejects malformed edges', () => {
    expect(parseEdgeRef('api => db')).toBeUndefined();
    expect(parseEdgeRef('api ->')).toBeUndefined();
  });
  it('builds canonical edge ids', () => {
    expect(edgeId('api', 'db')).toBe('api->db');
    expect(edgeId('api', 'queue', 'events')).toBe('api->queue#events');
  });
});
