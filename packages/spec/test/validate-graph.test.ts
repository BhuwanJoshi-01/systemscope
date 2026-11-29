import { describe, expect, it } from 'vitest';
import { Manifest } from '../src/index.ts';
import { staysInside, validateManifest } from '../src/validate.ts';

function check(input: Record<string, unknown>) {
  const manifest = Manifest.parse({ version: 1, name: 'shop', ...input });
  return validateManifest(manifest);
}

const codes = (input: Record<string, unknown>) => check(input).map((d) => d.code);

describe('validateManifest: graph references', () => {
  it('accepts a consistent manifest', () => {
    expect(
      check({
        groups: { core: { label: 'Core' } },
        environments: { local: { default: true, urls: { api: 'http://127.0.0.1:4001' } } },
        auth: { user: { type: 'bearer', token: '${env:TOKEN}' } },
        nodes: {
          web: { kind: 'frontend', uses: [{ to: 'api', protocol: 'http', calls: ['orders.get'] }] },
          api: {
            kind: 'service',
            group: 'core',
            envs: ['local'],
            endpoints: {
              'orders.get': { method: 'GET', path: '/orders/{id}', auth: 'user', touches: ['db'] },
            },
            uses: [{ to: 'db', protocol: 'sql' }],
          },
          db: { kind: 'database' },
        },
      }),
    ).toEqual([]);
  });

  it('reports unknown edge targets with a suggestion', () => {
    const [d] = check({
      nodes: {
        api: { kind: 'service', uses: [{ to: 'dbb', protocol: 'sql' }] },
        db: { kind: 'database' },
      },
    });
    expect(d).toMatchObject({
      code: 'SS200',
      path: ['nodes', 'api', 'uses', 0, 'to'],
      hint: 'Did you mean "db"?',
    });
  });

  it('reports unknown groups, environments, endpoints and auth', () => {
    expect(
      codes({
        nodes: {
          web: {
            kind: 'frontend',
            group: 'clients',
            envs: ['prod'],
            uses: [{ to: 'api', protocol: 'http', calls: ['nope'] }],
          },
          api: {
            kind: 'service',
            endpoints: { x: { method: 'GET', path: '/x', auth: 'admin', touches: ['ghost'] } },
          },
        },
      }).sort(),
    ).toEqual(['SS200', 'SS201', 'SS202', 'SS203', 'SS204']);
  });

  it('allows auth "none" without a profile', () => {
    expect(
      codes({
        nodes: {
          api: { kind: 'service', endpoints: { x: { method: 'GET', path: '/x', auth: 'none' } } },
        },
      }),
    ).toEqual([]);
  });

  it('reports duplicate edges but allows named ones', () => {
    const dup = { to: 'b', protocol: 'http' };
    expect(
      codes({ nodes: { a: { kind: 'service', uses: [dup, dup] }, b: { kind: 'service' } } }),
    ).toEqual(['SS207']);
    expect(
      codes({
        nodes: {
          a: {
            kind: 'service',
            uses: [
              { ...dup, name: 'one' },
              { ...dup, name: 'two' },
            ],
          },
          b: { kind: 'service' },
        },
      }),
    ).toEqual([]);
  });

  it('warns about self edges, duplicate routes and odd endpoint kinds', () => {
    const list = check({
      nodes: {
        api: {
          kind: 'service',
          uses: [{ to: 'api', protocol: 'http' }],
          endpoints: {
            a: { method: 'GET', path: '/x/{id}' },
            b: { method: 'GET', path: '/x/{other}' },
          },
        },
        db: { kind: 'database', endpoints: { q: { method: 'GET', path: '/q' } } },
      },
    });
    expect(list.map((d) => [d.code, d.severity])).toEqual([
      ['SS208', 'warning'],
      ['SS212', 'warning'],
      ['SS215', 'warning'],
    ]);
  });

  it('reports group cycles and unknown parents', () => {
    expect(
      codes({
        groups: {
          a: { label: 'A', parent: 'b' },
          b: { label: 'B', parent: 'a' },
          c: { label: 'C', parent: 'zzz' },
        },
        nodes: { x: { kind: 'service' } },
      }).sort(),
    ).toEqual(['SS201', 'SS209', 'SS209']);
  });

  it('checks environment addresses and defaults', () => {
    expect(
      codes({
        environments: {
          one: { default: true, urls: { apii: 'http://x' } },
          two: { default: true, connections: { db: 'postgres://x' } },
        },
        nodes: { api: { kind: 'service' }, db: { kind: 'database' } },
      }),
    ).toEqual(['SS200', 'SS213']);
  });
});

describe('validateManifest: the drift baseline', () => {
  const codes = (baseline: string) =>
    validateManifest(
      Manifest.parse({ version: 1, name: 'shop', nodes: {}, drift: { baseline } }),
    ).map((d) => d.code);

  it('stays beside the manifest', () => {
    for (const fine of ['systemscope.baseline.json', './drift/known.json', 'a/../b.json']) {
      expect(codes(fine), fine).toEqual([]);
    }
    for (const outside of [
      '/home/me/.gitconfig',
      '../../.gitconfig',
      'a/../../x',
      'C:\\x.json',
      '..\\x',
    ]) {
      expect(codes(outside), outside).toEqual(['SS115']);
    }
  });

  it('works out whether a path climbs out, on either kind of slash', () => {
    expect(staysInside('a/b/../c')).toBe(true);
    expect(staysInside('a\\..\\..\\b')).toBe(false);
    expect(staysInside('')).toBe(true);
  });
});
