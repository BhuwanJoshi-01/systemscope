import { describe, expect, it } from 'vitest';
import { hasExpress5Syntax, namedPath } from '../src/scan/js-ast.ts';

describe('Express 5 paths', () => {
  it('are known by a named wildcard or an optional part, not by a Hono pattern', () => {
    for (const path of ['/files/*splat', '/users{/:id}', '/docs/{*rest}', '/a{-:b}']) {
      expect(hasExpress5Syntax(path), path).toBe(true);
    }
    for (const path of [
      '/files/*',
      '/users/:id',
      '/users/:id?',
      '/posts/:id{[0-9]+}',
      '/x/:a{\\d+}/y',
    ]) {
      expect(hasExpress5Syntax(path), path).toBe(false);
    }
  });

  it('name each normalised route after its parameters', () => {
    expect(namedPath({ path: '/users/{}/files/{*}', params: ['id', 'path'], catchAll: true })).toBe(
      '/users/{id}/files/{*path}',
    );
    expect(namedPath({ path: '/files/{*}', params: ['*'], catchAll: true })).toBe('/files/{*rest}');
    expect(namedPath({ path: '/health', params: [], catchAll: false })).toBe('/health');
  });
});
