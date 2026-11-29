import { describe, expect, it } from 'vitest';
import { addressOf, locate, pageFor } from './router.ts';

const place = (pathname: string, search = '', hash = '') => ({ pathname, search, hash });

describe('where a page lives', () => {
  it('in the path, when a runner serves every page', () => {
    expect(locate('path', place('/console', '?endpoint=api.health', '#x'))).toEqual({
      pathname: '/console',
      search: '?endpoint=api.health',
    });
    expect(addressOf('path', '/tests?run=1')).toBe('/tests?run=1');
  });

  it('after the hash, in a static export hosted at any path', () => {
    const at = (hash: string) => locate('hash', place('/maps/shop/', '?utm=1', hash));
    expect(at('#/console?endpoint=api.health')).toEqual({
      pathname: '/console',
      search: '?endpoint=api.health',
    });
    expect(at('#/endpoints')).toEqual({ pathname: '/endpoints', search: '' });
    // No hash yet: the map, whatever the host's own path and query are.
    expect(at('')).toEqual({ pathname: '/', search: '' });
    expect(pageFor(at('').pathname)).toBe('map');
    expect(addressOf('hash', '/tests?run=1')).toBe('#/tests?run=1');
  });

  it('round-trips every page through its address', () => {
    for (const path of ['/', '/endpoints', '/flows?flow=checkout', '/load?test=a%20b']) {
      const hash = addressOf('hash', path);
      const found = locate('hash', place('/x/', '', hash));
      expect(`${found.pathname}${found.search}`).toBe(path);
    }
  });
});
