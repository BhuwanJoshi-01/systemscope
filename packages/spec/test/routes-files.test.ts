import { describe, expect, it } from 'vitest';
import { normalizeRoute } from '../src/routes.ts';

const paths = (raw: string, dialect: 'nextjs' | 'sveltekit' | 'remix') =>
  normalizeRoute(raw, dialect).map((r) => r.path);

describe('nextjs dialect', () => {
  it.each([
    ['/blog/[slug]', ['/blog/{}']],
    ['/shop/[category]/[item]', ['/shop/{}/{}']],
    ['/docs/[...path]', ['/docs/{*}']],
    ['/docs/[[...path]]', ['/docs', '/docs/{*}']],
    ['/(marketing)/about', ['/about']],
    ['/dashboard/@analytics/stats', ['/dashboard/stats']],
    ['/api/users/[id]/orders', ['/api/users/{}/orders']],
    ['/', ['/']],
  ])('%s', (input, expected) => {
    expect(paths(input, 'nextjs')).toEqual(expected);
  });
});

describe('sveltekit dialect', () => {
  it.each([
    ['/blog/[slug]', ['/blog/{}']],
    ['/items/[id=integer]', ['/items/{}']],
    ['/[[lang]]/about', ['/about', '/{}/about']],
    ['/files/[...rest]', ['/files/{*}']],
    ['/(app)/settings', ['/settings']],
  ])('%s', (input, expected) => {
    expect(paths(input, 'sveltekit')).toEqual(expected);
  });
});

describe('remix dialect', () => {
  it.each([
    ['/users/$userId', ['/users/{}']],
    ['/files/$', ['/files/{*}']],
    ['/($lang)/pricing', ['/pricing', '/{}/pricing']],
    ['/_auth/login', ['/login']],
    ['/users/_index', ['/users']],
    ['/users_/$id/edit', ['/users/{}/edit']],
    ['/(beta)/features', ['/features', '/beta/features']],
  ])('%s', (input, expected) => {
    expect(paths(input, 'remix')).toEqual(expected);
  });
});

describe('auto-detection for file routes', () => {
  it('picks bracket syntax and dollar syntax', () => {
    expect(normalizeRoute('/blog/[slug]').map((r) => r.path)).toEqual(['/blog/{}']);
    expect(normalizeRoute('/users/$id').map((r) => r.path)).toEqual(['/users/{}']);
  });
});
