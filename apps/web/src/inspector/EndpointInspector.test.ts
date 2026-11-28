import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { usagesOf } from './EndpointInspector.tsx';

const manifest = Manifest.parse(
  parse(
    readFileSync(
      new URL('../../../../examples/demo-shop/systemscope.yaml', import.meta.url),
      'utf8',
    ),
  ),
);
const graph = buildGraph(manifest);

describe('usagesOf', () => {
  it('finds flows that call an endpoint by id or by route', () => {
    expect(usagesOf(manifest, graph, 'api.orders.get').flows).toEqual([
      'A customer places an order',
    ]);
    // The browse flow calls this one as "api:GET /products/{id}".
    expect(usagesOf(manifest, graph, 'api.products.get').flows).toEqual([
      'A visitor browses the catalogue',
    ]);
  });

  it('finds tests that target an endpoint', () => {
    expect(usagesOf(manifest, graph, 'api.products.list').tests).toEqual([
      'product-contract',
      'catalogue-fast',
      'catalogue-load',
    ]);
  });

  it('returns nothing for unused endpoints', () => {
    expect(usagesOf(manifest, graph, 'api.auth.me')).toEqual({ flows: [], tests: [] });
  });
});
