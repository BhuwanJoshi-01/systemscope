import type { Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { fieldEdit } from './EditableText.tsx';
import { draftOf } from './store.ts';

const manifest = {
  version: 1,
  name: 'Shop',
  nodes: { api: { kind: 'service', label: 'API' } },
} as unknown as Manifest;

describe('the draft while editing', () => {
  it('is the manifest with the unsaved edits applied', () => {
    expect(draftOf(manifest, [])).toBe(manifest);
    const draft = draftOf(manifest, [
      { op: 'set', path: ['nodes', 'api', 'label'], value: 'Shop API' },
      // No longer fits, after someone removed the part: left out, not thrown.
      { op: 'set', path: ['nodes', 'gone', 'label'], value: 'x' },
      { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } },
    ]);
    expect(draft?.nodes).toEqual({
      api: { kind: 'service', label: 'Shop API' },
      db: { kind: 'database' },
    });
    expect(manifest.nodes.api?.label).toBe('API');
  });
});

describe('what a field change edits', () => {
  const path = ['nodes', 'api', 'label'];
  it('sets new text, trimmed', () => {
    expect(fieldEdit(path, '  Shop API ', 'API')).toEqual({ op: 'set', path, value: 'Shop API' });
  });
  it('does nothing when the text is the same', () => {
    expect(fieldEdit(path, 'API ', 'API')).toBeUndefined();
    expect(fieldEdit(path, '', undefined)).toBeUndefined();
  });
  it('removes the key when cleared, or when it says what the field means anyway', () => {
    expect(fieldEdit(path, '', 'API')).toEqual({ op: 'remove', path });
    expect(fieldEdit(path, 'api', 'API', 'api')).toEqual({ op: 'remove', path });
    expect(fieldEdit(path, 'api', undefined, 'api')).toBeUndefined();
  });
});
