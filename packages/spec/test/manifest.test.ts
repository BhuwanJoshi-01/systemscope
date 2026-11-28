import { describe, expect, it } from 'vitest';
import { Manifest, ManifestFragment } from '../src/index.ts';

const shop = {
  version: 1,
  name: 'demo-shop',
  project: { root: '.' },
  groups: { core: { label: 'Core' }, data: { label: 'Data', color: 'cyan' } },
  nodes: {
    web: {
      kind: 'frontend',
      tech: ['typescript', 'react'],
      uses: [{ to: 'api', protocol: 'http' }],
    },
    api: {
      kind: 'service',
      group: 'core',
      health: { path: '/health' },
      endpoints: { 'orders.get': { method: 'GET', path: '/orders/{id}' } },
      uses: [{ to: 'db', protocol: 'sql' }],
    },
    db: { kind: 'database', tech: ['postgresql'], group: 'data' },
  },
  environments: { local: { kind: 'local', default: true, urls: { api: 'http://127.0.0.1:4001' } } },
  auth: { token: { type: 'bearer', token: '${env:API_TOKEN}' } },
  flows: { view: { steps: [{ call: 'api.orders.get', params: { id: '1' } }] } },
  tests: { up: { type: 'health' } },
  issues: { spof: { title: 'Single database', severity: 'medium', nodes: ['db'] } },
  drift: { ignore: ['api:GET /internal/*'] },
  redact: { keys: ['x-session'] },
  live: { persist: false },
};

describe('Manifest', () => {
  it('accepts a complete manifest', () => {
    const result = Manifest.safeParse(shop);
    expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
  });

  it('requires version 1, a name and nodes', () => {
    expect(Manifest.safeParse({ ...shop, version: 2 }).success).toBe(false);
    const { name: _name, ...noName } = shop;
    expect(Manifest.safeParse(noName).success).toBe(false);
    const { nodes: _nodes, ...noNodes } = shop;
    expect(Manifest.safeParse(noNodes).success).toBe(false);
  });

  it('points at the misspelled key', () => {
    const result = Manifest.safeParse({ ...shop, enviroments: {} });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      code: 'unrecognized_keys',
      keys: ['enviroments'],
    });
  });

  it('reports deep paths for nested errors', () => {
    const bad = JSON.parse(JSON.stringify(shop));
    bad.nodes.api.uses[0].protocol = 'postgres';
    const result = Manifest.safeParse(bad);
    expect(result.error?.issues[0]?.path).toEqual(['nodes', 'api', 'uses', 0, 'protocol']);
  });
});

describe('ManifestFragment', () => {
  it('allows a file with only some sections', () => {
    expect(ManifestFragment.safeParse({ nodes: { worker: { kind: 'worker' } } }).success).toBe(
      true,
    );
    expect(ManifestFragment.safeParse({ tests: { up: { type: 'health' } } }).success).toBe(true);
  });
  it('is still strict about unknown keys', () => {
    expect(ManifestFragment.safeParse({ servcies: {} }).success).toBe(false);
  });
});
