import { describe, expect, it } from 'vitest';
import { rowState } from './replay.ts';

describe('a row during a replay', () => {
  it('is idle without a replay, then waits, runs and is done as the playhead passes', () => {
    expect(rowState(0.2, 0.3, undefined)).toBe('idle');
    expect(rowState(0.2, 0.3, 0.1)).toBe('waiting');
    expect(rowState(0.2, 0.3, 0.3)).toBe('running');
    expect(rowState(0.2, 0.3, 0.5)).toBe('done');
    // A hop has no length: it is done the moment the playhead reaches it.
    expect(rowState(0.4, 0, 0.4)).toBe('done');
  });
});
