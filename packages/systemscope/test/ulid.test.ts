import { describe, expect, it } from 'vitest';
import { ulid, ulidFactory, ulidTime } from '../src/runs/ulid.ts';

describe('ulid', () => {
  it('is 26 Crockford base32 characters', () => {
    expect(ulid()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('encodes the time it was made', () => {
    const make = ulidFactory(() => 1_469_918_176_385);
    const id = make();
    // The time part of the ULID specification's example.
    expect(id.slice(0, 10)).toBe('01ARYZ6S41');
    expect(ulidTime(id)).toBe(1_469_918_176_385);
  });

  it('sorts by time, and by order within one millisecond', () => {
    let now = 1_000;
    const make = ulidFactory(() => now);
    const ids = [make(), make(), make()];
    now = 1_001;
    ids.push(make());
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(4);
  });

  it('carries when the random part counts up past Z', () => {
    const ids: string[] = [];
    const make = ulidFactory(() => 5);
    for (let i = 0; i < 2_000; i++) ids.push(make());
    expect([...ids].sort()).toEqual(ids);
  });

  it('refuses times it cannot encode', () => {
    expect(() => ulidFactory(() => -1)()).toThrow(RangeError);
    expect(() => ulidFactory(() => 2 ** 48)()).toThrow(RangeError);
  });

  it('reads back only real ULIDs', () => {
    expect(ulidTime('not-a-ulid')).toBeUndefined();
    expect(ulidTime('01ARYZ6S41TSV4RRFFQ69G5FAI')).toBeUndefined();
  });
});
