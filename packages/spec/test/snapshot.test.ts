import { describe, expect, it } from 'vitest';
import { SNAPSHOT_FORMAT, SnapshotSchema } from '../src/snapshot.ts';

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
