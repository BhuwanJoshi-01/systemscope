import { describe, expect, it } from 'vitest';
import { normalizeRoute } from '../src/routes.ts';

const paths = (raw: string, dialect: 'openapi' | 'laravel' = 'openapi') =>
  normalizeRoute(raw, dialect).map((r) => r.path);

describe('openapi-style dialects', () => {
  it.each([
    // OpenAPI, FastAPI, Spring, chi
    ['/users/{id}', ['/users/{}']],
    ['/users/{userId}/orders/{orderId}', ['/users/{}/orders/{}']],
    ['/reports/{year}-{month}', ['/reports/{}-{}']],
    // constraints: ASP.NET, Spring regex, gorilla/mux, FastAPI converters
    ['/users/{id:int}', ['/users/{}']],
    ['/users/{id:[0-9]+}', ['/users/{}']],
    ['/codes/{code:[A-Z]{3}}', ['/codes/{}']],
    ['/items/{item_id:int}', ['/items/{}']],
    // catch-alls: axum 0.8, ASP.NET, Spring, Go 1.22, FastAPI path converter
    ['/files/{*rest}', ['/files/{*}']],
    ['/files/{**slug}', ['/files/{*}']],
    ['/files/{path...}', ['/files/{*}']],
    ['/files/{file_path:path}', ['/files/{*}']],
    ['/static/**', ['/static/{*}']],
    ['/docs/*/edit', ['/docs/{}/edit']],
    // Go 1.22 exact-match marker
    ['/posts/{$}', ['/posts']],
    // optional parameters: ASP.NET, Laravel
    ['/users/{id?}', ['/users', '/users/{}']],
    ['/archive/{year:int?}', ['/archive', '/archive/{}']],
  ])('%s', (input, expected) => {
    expect(paths(input)).toEqual(expected);
  });

  it('treats laravel routes the same way', () => {
    expect(paths('/posts/{post}/comments/{comment?}', 'laravel')).toEqual([
      '/posts/{}/comments',
      '/posts/{}/comments/{}',
    ]);
  });

  it('keeps names, including catch-all names', () => {
    expect(normalizeRoute('/users/{id:int}/files/{*path}', 'openapi')[0]).toEqual({
      path: '/users/{}/files/{*}',
      params: ['id', 'path'],
      catchAll: true,
    });
  });

  it('is picked automatically for brace syntax', () => {
    expect(normalizeRoute('/users/{id}').map((r) => r.path)).toEqual(['/users/{}']);
  });
});
