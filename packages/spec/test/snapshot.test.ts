import { describe, expect, it } from 'vitest';
import { Manifest } from '../src/schema/manifest.ts';
import { SNAPSHOT_FORMAT, SnapshotSchema, snapshotOf } from '../src/snapshot.ts';

const minimal = {
  format: SNAPSHOT_FORMAT,
  files: ['systemscope.yaml'],
  version: 'abc123',
  manifest: { version: 1, name: 'Shop', nodes: { api: { kind: 'service' } } },
  omitted: ['addresses', 'issues'],
};

describe('SnapshotSchema', () => {
  it('takes a map, its files and what it left out', () => {
    expect(SnapshotSchema.parse(minimal).manifest.name).toBe('Shop');
    expect(
      SnapshotSchema.parse({ ...minimal, layout: { api: { x: 10, y: -20 } }, omitted: [] }).layout,
    ).toEqual({ api: { x: 10, y: -20 } });
  });

  it('holds nothing but what it names', () => {
    // Stored runs or anything else a newer writer might add are not a snapshot's.
    expect(SnapshotSchema.safeParse({ ...minimal, runs: [] }).success).toBe(false);
    expect(SnapshotSchema.safeParse({ ...minimal, omitted: ['secrets'] }).success).toBe(false);
  });

  it('reads only its own format', () => {
    expect(SnapshotSchema.safeParse({ ...minimal, format: 2 }).success).toBe(false);
    expect(SnapshotSchema.safeParse({ ...minimal, files: [] }).success).toBe(false);
  });

  it('checks the manifest and the layout as the runner would', () => {
    expect(SnapshotSchema.safeParse({ ...minimal, manifest: { version: 1 } }).success).toBe(false);
    expect(
      SnapshotSchema.safeParse({ ...minimal, layout: { 'Not An Id': { x: 0, y: 0 } } }).success,
    ).toBe(false);
  });
});

describe('snapshotOf', () => {
  const manifest = Manifest.parse({
    version: 1,
    name: 'Shop',
    description: 'A shop',
    project: { root: '/home/someone/code/shop' },
    include: ['parts/*.yaml'],
    vars: { tenant: 'acme-internal' },
    groups: { core: { label: 'Core' } },
    nodes: {
      api: { kind: 'service', group: 'core', health: { path: '/health' } },
      db: { kind: 'database' },
    },
    environments: {
      local: {
        kind: 'local',
        default: true,
        urls: { api: 'http://127.0.0.1:4001' },
        connections: { db: '${env:DATABASE_URL}' },
        dotenv: ['.env.local'],
        vars: { region: 'eu-west-1' },
        tls: { ca: '/etc/ssl/private/ca.pem' },
        hosts: ['cdn.internal.example'],
        readOnly: false,
      },
    },
    auth: { shopper: { type: 'bearer', token: '${env:SHOP_TOKEN}' } },
    flows: { browse: { steps: [{ call: 'api.health' }] } },
    tests: { smoke: { type: 'smoke' } },
    issues: { slow: { title: 'Slow login', nodes: ['api'], severity: 'medium' } },
    redact: { keys: ['x-session'] },
  });
  const options = { files: ['systemscope.yaml'], version: 'v9' };

  it('keeps what draws the map, and nothing that says where it runs', () => {
    const snapshot = snapshotOf(manifest, options);
    expect(SnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(Object.keys(snapshot.manifest).sort()).toEqual(
      [
        'description',
        'environments',
        'flows',
        'groups',
        'name',
        'nodes',
        'tests',
        'version',
      ].sort(),
    );
    expect(snapshot.manifest.environments?.local).toEqual({
      kind: 'local',
      default: true,
      readOnly: false,
    });
    expect(snapshot.omitted).toEqual(['addresses', 'issues']);
    const text = JSON.stringify(snapshot);
    for (const secretish of [
      '/home/someone',
      'DATABASE_URL',
      '.env.local',
      'eu-west-1',
      'acme',
      'SHOP_TOKEN',
      'x-session',
      '127.0.0.1',
      'cdn.internal',
    ]) {
      expect(text, secretish).not.toContain(secretish);
    }
  });

  it('keeps environment addresses and issues only when asked', () => {
    const snapshot = snapshotOf(manifest, { ...options, addresses: true, issues: true });
    expect(snapshot.manifest.environments?.local?.urls).toEqual({ api: 'http://127.0.0.1:4001' });
    expect(snapshot.manifest.environments?.local?.hosts).toEqual(['cdn.internal.example']);
    expect(snapshot.manifest.environments?.local?.connections).toBeUndefined();
    expect(snapshot.manifest.issues?.slow?.title).toBe('Slow login');
    expect(snapshot.omitted).toEqual([]);
  });

  it('keeps the positions of parts and frames the map still has', () => {
    const snapshot = snapshotOf(manifest, {
      ...options,
      layout: { api: { x: 1, y: 2 }, core: { x: 3, y: 4 }, gone: { x: 5, y: 6 } },
    });
    expect(snapshot.layout).toEqual({ api: { x: 1, y: 2 }, core: { x: 3, y: 4 } });
    expect(snapshotOf(manifest, { ...options, layout: { gone: { x: 0, y: 0 } } }).layout).toBe(
      undefined,
    );
  });
});
