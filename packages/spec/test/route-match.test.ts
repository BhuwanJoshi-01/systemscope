import { describe, expect, it } from 'vitest';
import {
  bestMatch,
  matchConcrete,
  patternsOverlap,
  specificity,
  suffixMatch,
} from '../src/route-match.ts';

describe('matchConcrete', () => {
  it.each([
    ['/orders/{}', '/orders/42', true],
    ['/orders/{}', '/orders/42/', true],
    ['/orders/{}', '/orders/42?expand=items', true],
    ['/orders/{}', '/orders', false],
    ['/orders/{}', '/orders/42/items', false],
    ['/files/{*}', '/files/a/b/c.txt', true],
    ['/files/{*}', '/files', false],
    ['/reports/{}-{}', '/reports/2026-11', true],
    ['/reports/{}-{}', '/reports/2026', false],
    ['/', '/', true],
    ['/health', '/health', true],
    ['/health', '/healthz', false],
    ['/users/{}', '/users/john%20doe', true],
  ])('%s vs %s -> %s', (pattern, path, expected) => {
    expect(matchConcrete(pattern, path)).toBe(expected);
  });
});

describe('patternsOverlap', () => {
  it.each([
    ['/orders/{}', '/orders/{}', true],
    ['/orders/{}', '/orders/me', true],
    ['/orders/{}', '/orders/{}/items', false],
    ['/files/{*}', '/files/{}/{}', true],
    ['/files/{*}', '/other/{}', false],
    ['/a/b', '/a/c', false],
  ])('%s ~ %s -> %s', (a, b, expected) => {
    expect(patternsOverlap(a, b)).toBe(expected);
    expect(patternsOverlap(b, a)).toBe(expected);
  });
});

describe('suffixMatch', () => {
  it('finds the prefix hidden in a base URL', () => {
    expect(suffixMatch('/orders/{}', '/v1/orders/{}')).toBe('/v1');
    expect(suffixMatch('/orders/{}', '/api/v2/orders/{}')).toBe('/api/v2');
  });
  it('returns an empty prefix for an exact match', () => {
    expect(suffixMatch('/orders/{}', '/orders/{}')).toBe('');
  });
  it('returns undefined when the route does not end like the call', () => {
    expect(suffixMatch('/orders/{}', '/v1/users/{}')).toBeUndefined();
    expect(suffixMatch('/a/b/c', '/b/c')).toBeUndefined();
  });
});

describe('specificity and bestMatch', () => {
  it('ranks static above parameter above catch-all', () => {
    expect(specificity('/users/me')).toBeGreaterThan(specificity('/users/{}'));
    expect(specificity('/users/{}')).toBeGreaterThan(specificity('/users/{*}'));
  });
  it('picks the most specific matching route', () => {
    const routes = ['/users/{}', '/users/me', '/users/{*}', '/orders/{}'];
    expect(bestMatch(routes, '/users/me')).toBe('/users/me');
    expect(bestMatch(routes, '/users/42')).toBe('/users/{}');
    expect(bestMatch(routes, '/users/42/avatar')).toBe('/users/{*}');
    expect(bestMatch(routes, '/products/1')).toBeUndefined();
  });
});
