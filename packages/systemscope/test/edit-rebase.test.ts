import { describe, expect, it } from 'vitest';
import { conflictsBetween } from '../src/edit/rebase.ts';

const base = { nodes: { api: { kind: 'service', label: 'API' }, web: { kind: 'frontend' } } };

describe('edits made against an older version', () => {
  it('conflict only where the other side changed the same path', () => {
    const current = {
      nodes: {
        api: { kind: 'service', label: 'Their API' },
        web: { kind: 'frontend', label: 'Web' },
      },
    };
    expect(
      conflictsBetween(base, current, [
        { op: 'set', path: ['nodes', 'api', 'label'], value: 'Mine' },
        { op: 'set', path: ['nodes', 'api', 'label'], value: 'Mine again' },
        { op: 'set', path: ['nodes', 'web', 'kind'], value: 'mobile' },
      ]),
    ).toEqual([['nodes', 'api', 'label']]);
  });

  it('take an entry both sides added, or one the other side removed, for a conflict', () => {
    const current = { nodes: { web: { kind: 'frontend' }, db: { kind: 'database' } } };
    expect(
      conflictsBetween(base, current, [
        { op: 'set', path: ['nodes', 'db'], value: { kind: 'cache' } },
        { op: 'set', path: ['nodes', 'api', 'label'], value: 'Mine' },
        { op: 'set', path: ['nodes', 'cdn'], value: { kind: 'external' } },
      ]),
    ).toEqual([
      ['nodes', 'db'],
      ['nodes', 'api', 'label'],
    ]);
  });
});
