import { describe, expect, it } from 'vitest';
import { holdsSnapshot, SNAPSHOT_ELEMENT_ID } from './element.ts';

describe('a page that holds its own map', () => {
  it('is one with the snapshot element', () => {
    const page = (ids: string[]) => ({
      getElementById: (id: string) => (ids.includes(id) ? ({} as HTMLElement) : null),
    });
    expect(holdsSnapshot(page([SNAPSHOT_ELEMENT_ID]))).toBe(true);
    expect(holdsSnapshot(page(['root']))).toBe(false);
    expect(holdsSnapshot(undefined)).toBe(false);
  });
});
