import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { callPayload, type Draft, draftFromEndpoint, EMPTY_DRAFT, pathParams } from './draft.ts';

const graph = buildGraph(
  Manifest.parse(
    parse(
      readFileSync(
        new URL('../../../../examples/demo-shop/systemscope.yaml', import.meta.url),
        'utf8',
      ),
    ),
  ),
);

describe('draftFromEndpoint', () => {
  it('fills the form from the endpoint and its examples', () => {
    expect(draftFromEndpoint(graph, 'api.auth.login')).toEqual({
      ...EMPTY_DRAFT,
      endpoint: 'api.auth.login',
      node: 'api',
      method: 'POST',
      path: '/auth/login',
      // Placeholders stay as written: the runner fills them in.
      body: '{\n  "email": "shopper@example.com",\n  "password": "${env:DEMO_PASSWORD}"\n}',
    });
  });

  it('adds a row for every path parameter', () => {
    expect(draftFromEndpoint(graph, 'api.orders.get')?.params).toEqual([{ key: 'id', value: '1' }]);
    expect(draftFromEndpoint(graph, 'api.products.list')?.query).toEqual([
      { key: 'page', value: '1' },
    ]);
  });

  it('knows nothing about unknown endpoints', () => {
    expect(draftFromEndpoint(graph, 'api.nope')).toBeUndefined();
  });
});

describe('pathParams', () => {
  it('lists named parameters in order', () => {
    expect(pathParams('/orders/{id}/items/{item}')).toEqual(['id', 'item']);
    expect(pathParams('/health')).toEqual([]);
  });
});

describe('callPayload', () => {
  const draft = (overrides: Partial<Draft>): Draft => ({ ...EMPTY_DRAFT, ...overrides });

  it('sends exactly what the form holds, without examples', () => {
    expect(
      callPayload(
        draft({
          endpoint: 'api.cart.add',
          params: [{ key: ' ', value: 'ignored' }],
          headers: [{ key: 'x-demo', value: 'yes' }],
          body: '{ "productId": 1, "qty": 2 }',
          auth: 'shopper',
        }),
        'shared',
      ),
    ).toEqual({
      payload: {
        env: 'shared',
        examples: false,
        endpoint: 'api.cart.add',
        params: {},
        query: {},
        headers: { 'x-demo': 'yes' },
        body: { productId: 1, qty: 2 },
        auth: 'shopper',
      },
    });
  });

  it('sends free-form calls by node, method and path', () => {
    const result = callPayload(draft({ node: 'api', method: 'DELETE', path: '/cache' }), 'local');
    expect(result).toMatchObject({ payload: { node: 'api', method: 'DELETE', path: '/cache' } });
  });

  it('sends text bodies when the content type is not JSON', () => {
    const result = callPayload(
      draft({
        endpoint: 'x',
        headers: [{ key: 'Content-Type', value: 'text/plain' }],
        body: 'hello',
      }),
      'local',
    );
    expect(result).toMatchObject({ payload: { body: 'hello' } });
  });

  it('explains what is wrong', () => {
    expect(callPayload(draft({ endpoint: 'x', body: '{ nope' }), 'local')).toMatchObject({
      problem: expect.stringMatching(/^The body is not valid JSON/),
    });
    expect(callPayload(draft({}), 'local')).toEqual({
      problem: 'Choose an endpoint, or a service for a free-form call.',
    });
    expect(callPayload(draft({ node: 'api', path: 'x' }), 'local')).toEqual({
      problem: 'The path must start with "/".',
    });
  });
});
