import { describe, expect, it } from 'vitest';
import { normalizeRoute } from '../src/routes.ts';

const paths = (raw: string, dialect: 'express5' | 'rails') =>
  normalizeRoute(raw, dialect).map((r) => r.path);

describe('express5 dialect', () => {
  it.each([
    ['/users/:id', ['/users/{}']],
    ['/users{/:id}', ['/users', '/users/{}']],
    ['/files{.:ext}', ['/files', '/files.{}']],
    ['/files/*path', ['/files/{*}']],
    ['/a{/:b{/:c}}', ['/a', '/a/{}', '/a/{}/{}']],
    ['/:lang{/:region}/docs', ['/{}/docs', '/{}/{}/docs']],
    ['/price\\{literal\\}', ['/price%7Bliteral%7D']],
  ])('%s', (input, expected) => {
    expect(paths(input, 'express5')).toEqual(expected);
  });

  it('is detected from a group that contains a parameter', () => {
    expect(normalizeRoute('/users{/:id}').map((r) => r.path)).toEqual(['/users', '/users/{}']);
  });
});

describe('rails dialect', () => {
  it.each([
    ['/users/:id(.:format)', ['/users/{}', '/users/{}.{}']],
    ['/photos/*path', ['/photos/{*}']],
    ['/books(/:page)', ['/books', '/books/{}']],
    ['/posts/:post_id/comments/:id', ['/posts/{}/comments/{}']],
  ])('%s', (input, expected) => {
    expect(paths(input, 'rails')).toEqual(expected);
  });
});
