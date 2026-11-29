import { describe, expect, it } from 'vitest';
import { diffLines, hunks } from './diff.ts';

const text = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('diffing manifest files', () => {
  it('marks kept, removed and added lines, numbered in both texts', () => {
    const before = text('a', 'b', 'c', 'd');
    const after = text('a', 'B', 'c', 'd', 'e');
    expect(diffLines(before, after).filter((line) => line.kind !== 'same')).toEqual([
      { kind: 'removed', text: 'b', old: 2 },
      { kind: 'added', text: 'B', new: 2 },
      { kind: 'added', text: 'e', new: 5 },
    ]);
  });

  it('finds the shortest diff, not one big block', () => {
    const before = text('one', 'two', 'three', 'four', 'five');
    const after = text('one', 'three', 'four', 'five', 'six');
    expect(diffLines(before, after).map((line) => `${line.kind[0]}${line.text}`)).toEqual([
      'sone',
      'rtwo',
      'sthree',
      'sfour',
      'sfive',
      'asix',
      's',
    ]);
  });

  it('shows changes with a little of what is around them', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const after = [...lines];
    after[2] = 'changed 3';
    after[25] = 'changed 26';
    const shown = hunks(diffLines(text(...lines), text(...after)), 1);
    expect(shown.map((hunk) => hunk.map((line) => line.text))).toEqual([
      ['line 2', 'line 3', 'changed 3', 'line 4'],
      ['line 25', 'line 26', 'changed 26', 'line 27'],
    ]);
  });
});
