import { describe, expect, it } from 'vitest';
import { normalizeRoute } from '../src/routes.ts';

const paths = (raw: string, dialect: 'flask' | 'django') =>
  normalizeRoute(raw, dialect).map((r) => r.path);

describe('flask dialect', () => {
  it.each([
    ['/users/<id>', '/users/{}'],
    ['/users/<int:user_id>', '/users/{}'],
    ['/users/<uuid:id>/orders/<int:order_id>', '/users/{}/orders/{}'],
    ['/files/<path:filename>', '/files/{*}'],
    ['/reports/<string:year>-<string:month>', '/reports/{}-{}'],
    ['/', '/'],
  ])('%s -> %s', (input, expected) => {
    expect(paths(input, 'flask')).toEqual([expected]);
  });
});

describe('django dialect', () => {
  it.each([
    ['users/<int:pk>/', '/users/{}'],
    ['articles/<slug:slug>/comments/', '/articles/{}/comments'],
    ['media/<path:file>', '/media/{*}'],
    ['^users/(?P<pk>\\d+)/$', '/users/{}'],
    ['^archive/(?P<year>[0-9]{4})/(?P<month>[0-9]{2})/$', '/archive/{}/{}'],
    ['^legacy/(\\d+)/edit/$', '/legacy/{}/edit'],
    ['^api/v1\\.0/status$', '/api/v1.0/status'],
    ['', '/'],
  ])('%j -> %s', (input, expected) => {
    expect(paths(input, 'django')).toEqual([expected]);
  });

  it('keeps names from named regex groups', () => {
    expect(normalizeRoute('^users/(?P<pk>\\d+)/$', 'django')[0]?.params).toEqual(['pk']);
  });
});
