import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type EndpointFilter, filterEndpoints } from './EndpointsPage.tsx';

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
const all: EndpointFilter = { text: '', method: '', node: '', mutatingOnly: false };
const refs = (filter: Partial<EndpointFilter>) =>
  filterEndpoints(graph, { ...all, ...filter }).map((e) => e.ref);

describe('filterEndpoints', () => {
  it('lists every endpoint sorted by service and path', () => {
    const list = refs({});
    expect(list).toHaveLength(10);
    expect(list[0]).toBe('api.auth.login');
  });

  it('filters by method, text and changes-data', () => {
    expect(refs({ method: 'POST' })).toEqual([
      'api.auth.login',
      'api.cart.add',
      'api.orders.create',
    ]);
    expect(refs({ text: 'catalogue' })).toEqual(['api.products.list']);
    // Login is a POST but marked safe, so it does not count as changing data.
    expect(refs({ mutatingOnly: true })).toEqual(['api.cart.add', 'api.orders.create']);
  });

  it('matches service names and returns nothing for unknown text', () => {
    expect(refs({ text: 'shop api' })).toHaveLength(10);
    expect(refs({ text: 'nothing-like-this' })).toEqual([]);
  });
});
