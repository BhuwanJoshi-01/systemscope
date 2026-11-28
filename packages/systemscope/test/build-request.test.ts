import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { assembleRequest, CallError, planCall } from '../src/engine/build-request.ts';
import { VERSION } from '../src/version.ts';

const manifest = Manifest.parse(
  parse(
    readFileSync(new URL('../../../examples/demo-shop/systemscope.yaml', import.meta.url), 'utf8'),
  ),
);
const graph = buildGraph(manifest);

function error(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof CallError) return e.message;
    throw e;
  }
  throw new Error('expected a CallError');
}

describe('planCall', () => {
  it('plans a call to a known endpoint with its examples and auth', () => {
    const plan = planCall(graph, manifest, 'local', {
      endpoint: 'api.orders.get',
      params: { id: 'ord-7' },
    });
    expect(plan).toMatchObject({
      node: 'api',
      endpoint: 'api.orders.get',
      method: 'GET',
      label: 'GET /orders/{id}',
      mutating: false,
      auth: 'shopper',
      parts: { base: 'http://127.0.0.1:4401', path: '/orders/{id}', params: { id: 'ord-7' } },
    });
  });

  it('marks calls that change data, and lets a call skip auth', () => {
    const plan = planCall(graph, manifest, 'local', { endpoint: 'api:POST /orders', auth: 'none' });
    expect(plan.mutating).toBe(true);
    expect(plan.auth).toBeUndefined();
  });

  it('plans free-form calls to a node', () => {
    expect(
      planCall(graph, manifest, 'local', { node: 'api', method: 'delete', path: '/cache' }),
    ).toMatchObject({
      method: 'DELETE',
      label: 'DELETE /cache',
      mutating: true,
      parts: { path: '/cache' },
    });
  });

  it('explains what is wrong, with suggestions', () => {
    expect(error(() => planCall(graph, manifest, 'locl', { endpoint: 'api.orders.get' }))).toBe(
      'There is no environment locl. Did you mean local?',
    );
    expect(error(() => planCall(graph, manifest, 'local', { endpoint: 'api.orders.gett' }))).toBe(
      'There is no endpoint api.orders.gett. Did you mean api.orders.get?',
    );
    expect(error(() => planCall(graph, manifest, 'local', { node: 'db', path: '/x' }))).toBe(
      'db has no URL in local. Add one under environments.local.urls.',
    );
    expect(error(() => planCall(graph, manifest, 'local', { node: 'api', path: 'x' }))).toBe(
      'The path must start with "/": x',
    );
    expect(error(() => planCall(graph, manifest, 'local', {}))).toBe(
      'Say which endpoint to call, or which node.',
    );
  });
});

describe('assembleRequest', () => {
  const parts = {
    base: 'http://127.0.0.1:4401/',
    path: '/orders/{id}/items/{item}',
    params: { id: 'a/b c', item: 3 },
    query: { tag: ['x', 'y'], page: 2, skip: null, filter: { status: 'paid' } },
    headers: { 'X-Demo': 'yes' },
    body: { sku: 'DEMO-1' },
  };

  it('encodes path parameters, adds the query and sends objects as JSON', () => {
    expect(assembleRequest('POST', parts)).toEqual({
      method: 'POST',
      url: 'http://127.0.0.1:4401/orders/a%2Fb%20c/items/3?tag=x&tag=y&page=2&filter=%7B%22status%22%3A%22paid%22%7D',
      headers: {
        accept: 'application/json',
        'user-agent': `SystemScope/${VERSION}`,
        'x-demo': 'yes',
        'content-type': 'application/json',
      },
      body: '{"sku":"DEMO-1"}',
    });
  });

  it('keeps a string body and a chosen content type as they are', () => {
    const request = assembleRequest('POST', {
      ...parts,
      headers: { 'Content-Type': 'text/plain' },
      body: 'hello',
    });
    expect(request.body).toBe('hello');
    expect(request.headers?.['content-type']).toBe('text/plain');
  });

  it('names missing path parameters', () => {
    expect(error(() => assembleRequest('GET', { ...parts, params: { item: '' } }))).toBe(
      'The path /orders/{id}/items/{item} needs id and item.',
    );
  });
});
