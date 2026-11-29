import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { matchScore, pageForSelection, paletteEntries, searchPalette } from './search.ts';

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
const entries = paletteEntries(graph, 'dark');
const titles = (query: string) => searchPalette(entries, query).map((e) => e.title);

describe('matchScore', () => {
  it('ranks exact, prefix, word start, substring, then letters in order', () => {
    const scores = ['product images', 'prod', 'ima', 'duct', 'pim'].map((w) =>
      matchScore('Product images', w),
    );
    expect(scores).toEqual([100, 80, 60, 38.5, 10]);
    expect(matchScore('Postgres', 'postgres')).toBe(100);
    expect(matchScore('Postgres', 'xyz')).toBe(0);
  });

  it('treats path separators as word breaks', () => {
    expect(matchScore('GET /orders/{id}', 'orders')).toBe(60);
  });
});

describe('paletteEntries', () => {
  it('lists pages and actions first, then nodes, endpoints, connections and groups', () => {
    expect(entries[0]?.title).toBe('Map');
    expect(entries.map((e) => e.key.split(':')[0])).toContain('group');
    expect(entries.filter((e) => e.key.startsWith('endpoint:'))).toHaveLength(10);
    expect(entries.find((e) => e.key === 'action:theme')?.title).toBe('Switch to the light theme');
  });

  it('works without a manifest', () => {
    expect(paletteEntries(undefined, 'light').map((e) => e.hint)).not.toContain('database');
  });

  it('offers to copy the map as Mermaid when there is a map', () => {
    expect(titles('mermaid')[0]).toBe('Copy the map as Mermaid');
    expect(titles('readme')).toContain('Copy the map as Mermaid');
    expect(paletteEntries(undefined, 'dark').map((e) => e.key)).not.toContain('action:mermaid');
  });
});

describe('searchPalette', () => {
  it('needs every word to match and puts the best first', () => {
    expect(titles('post ord')[0]).toBe('POST /orders');
    expect(titles('postgres')[0]).toBe('Postgres');
    expect(titles('nothing like this')).toEqual([]);
  });

  it('finds connections by either end and endpoints by their service', () => {
    expect(titles('api postgres')).toContain('Shop API → Postgres');
    expect(titles('shop api login')).toContain('POST /auth/login');
  });

  it('keeps the original order when nothing is typed', () => {
    expect(searchPalette(entries, '  ', 3).map((e) => e.title)).toEqual([
      'Map',
      'Endpoints',
      'Console',
    ]);
  });
});

describe('pageForSelection', () => {
  it('keeps endpoints on the endpoints page and sends the rest to the map', () => {
    expect(pageForSelection({ kind: 'endpoint', id: 'api.x' }, 'endpoints')).toBe('endpoints');
    expect(pageForSelection({ kind: 'node', id: 'api' }, 'endpoints')).toBe('map');
    expect(pageForSelection({ kind: 'node', id: 'api' }, 'stack')).toBe('map');
    expect(pageForSelection({ kind: 'edge', id: 'a->b' }, 'map')).toBe('map');
  });
});
