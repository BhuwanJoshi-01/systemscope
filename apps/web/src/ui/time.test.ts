import { describe, expect, it } from 'vitest';
import { timeAgo } from './time.ts';

const now = new Date('2026-11-29T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

describe('timeAgo', () => {
  it.each([
    [10_000, 'just now'],
    [4 * 60_000, '4 min ago'],
    [3 * 3_600_000, '3 h ago'],
    [30 * 3_600_000, 'yesterday'],
    [5 * 86_400_000, '2026-11-24'],
  ])('%i ms ago reads %s', (ms, words) => {
    expect(timeAgo(ago(ms), now)).toBe(words);
  });

  it('says nothing for a bad date', () => {
    expect(timeAgo('not a date', now)).toBe('');
  });
});
