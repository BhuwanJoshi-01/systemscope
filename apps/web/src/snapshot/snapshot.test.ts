import { readFileSync } from 'node:fs';
import { Manifest, SNAPSHOT_FORMAT } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { readSnapshot, snapshotWorkspace } from './snapshot.ts';

const demo = Manifest.parse(
  parse(
    readFileSync(
      new URL('../../../../examples/demo-shop/systemscope.yaml', import.meta.url),
      'utf8',
    ),
  ),
);

const snapshot = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: SNAPSHOT_FORMAT,
    files: ['systemscope.yaml'],
    version: 'v1',
    manifest: demo,
    layout: { api: { x: 40, y: 80 } },
    omitted: ['addresses'],
    ...extra,
  });

describe('readSnapshot', () => {
  it('reads a whole map, and shapes it like a runner workspace', () => {
    const reading = readSnapshot(snapshot());
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.snapshot.layout).toEqual({ api: { x: 40, y: 80 } });
    const workspace = snapshotWorkspace(reading.snapshot);
    expect(workspace).toMatchObject({
      path: 'systemscope.yaml',
      files: ['systemscope.yaml'],
      version: 'v1',
      stale: false,
      diagnostics: [],
    });
    expect(Object.keys(workspace.manifest?.nodes ?? {})).toHaveLength(12);
  });

  it('reads text the export escaped for the page', () => {
    // The export writes "<" as <, so no text in the map can close the script element.
    const text = snapshot({
      manifest: { ...demo, description: 'Ends with </script><b>' },
    }).replaceAll('<', '\\u003c');
    expect(text).not.toContain('<');
    const reading = readSnapshot(text);
    expect(reading.ok && reading.snapshot.manifest.description).toBe('Ends with </script><b>');
  });

  it('says why a map cannot be read', () => {
    expect(readSnapshot('{ not json')).toEqual({ ok: false, problem: 'It is not valid JSON.' });
    expect(readSnapshot(snapshot({ format: 7 }))).toEqual({
      ok: false,
      problem: 'It was written by a newer SystemScope, in format 7; this page reads format 1.',
    });
    const broken = readSnapshot(snapshot({ manifest: { ...demo, name: '' } }));
    expect(broken.ok).toBe(false);
    expect(!broken.ok && broken.problem).toMatch(/^manifest\.name: /);
    expect(readSnapshot('null')).toMatchObject({ ok: false });
  });
});
