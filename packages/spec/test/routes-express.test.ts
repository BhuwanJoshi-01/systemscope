import { describe, expect, it } from 'vitest';
import {
  canonicalize,
  canonicalPath,
  detectDialect,
  joinRoute,
  normalizeRoute,
  routeKey,
} from '../src/routes.ts';

const paths = (raw: string) => normalizeRoute(raw, 'express').map((r) => r.path);

describe('canonicalPath', () => {
  it.each([
    ['', '/'],
    ['/', '/'],
    ['users', '/users'],
    ['/users/', '/users'],
    ['//users//orders/', '/users/orders'],
    ['/users?active=1', '/users'],
    ['/users#top', '/users'],
    ['/users/{id}', '/users/{}'],
    ['/files/{*rest}', '/files/{*}'],
    ['/users/{}', '/users/{}'],
    ['/files/{*}', '/files/{*}'],
  ])('%j -> %s', (input, expected) => {
    expect(canonicalPath(input).path).toBe(expected);
  });

  it('collects parameter names and flags catch-alls', () => {
    expect(canonicalPath('/users/{userId}/files/{*path}')).toEqual({
      path: '/users/{}/files/{*}',
      params: ['userId', 'path'],
      catchAll: true,
    });
  });
});

describe('express dialect', () => {
  it.each([
    ['/users/:id', ['/users/{}']],
    ['/users/:userId/orders/:orderId', ['/users/{}/orders/{}']],
    ['/users/:id(\\d+)', ['/users/{}']],
    ['/files/:path(.*)', ['/files/{}']],
    ['/files/*', ['/files/{*}']],
    ['/files/(.*)', ['/files/{*}']],
    ['/assets/:path*', ['/assets/{*}']],
    ['/assets/:path+', ['/assets/{*}']],
    ['/users/:id?', ['/users', '/users/{}']],
    ['/:lang?/docs', ['/docs', '/{}/docs']],
    ['/flights/:from-:to', ['/flights/{}-{}']],
    ['/v1/organizations/:org/reports/live', ['/v1/organizations/{}/reports/live']],
    ['/health', ['/health']],
    ['/', ['/']],
  ])('%s', (input, expected) => {
    expect(paths(input)).toEqual(expected);
  });

  it('expands two optional segments into four routes', () => {
    expect(paths('/a/:b?/:c?')).toEqual(['/a', '/a/{}', '/a/{}/{}']);
  });

  it('keeps parameter names', () => {
    expect(normalizeRoute('/users/:userId/orders/:orderId', 'express')[0]?.params).toEqual([
      'userId',
      'orderId',
    ]);
  });
});

describe('detectDialect and canonicalize', () => {
  it.each([
    ['/users/:id', 'express'],
    ['/users/{id}', 'openapi'],
    ['/users/<int:id>', 'flask'],
    ['/users/[id]', 'nextjs'],
    ['/users/$id', 'remix'],
    ['/users{/:id}', 'express5'],
    ['/plain/path', 'express'],
  ])('%s looks like %s', (input, dialect) => {
    expect(detectDialect(input)).toBe(dialect);
  });

  it('returns the most complete form', () => {
    expect(canonicalize('/users/:id?')).toBe('/users/{}');
  });
});

describe('joinRoute and routeKey', () => {
  it.each([
    [['/v1', '/auth'], '/v1/auth'],
    [['/v1/', 'auth/login'], '/v1/auth/login'],
    [['/', '/x'], '/x'],
    [['', ''], '/'],
    [['/api', '/', '/users'], '/api/users'],
  ])('%j -> %s', (parts, expected) => {
    expect(joinRoute(...parts)).toBe(expected);
  });

  it('builds method keys', () => {
    expect(routeKey('get', '/users/{}')).toBe('GET /users/{}');
  });
});
