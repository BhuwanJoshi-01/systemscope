import { describe, expect, it } from 'vitest';
import { percentile, summarize, verdict } from '../src/stats.ts';

describe('percentile', () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1);

  it('uses the nearest rank', () => {
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile(values, 0.95)).toBe(95);
    expect(percentile(values, 0.99)).toBe(99);
    expect(percentile(values, 1)).toBe(100);
    expect(percentile([7], 0.95)).toBe(7);
  });

  it('copes with tiny and empty sets', () => {
    expect(percentile([1, 2], 0.5)).toBe(1);
    expect(percentile([1, 2], 0.51)).toBe(2);
    expect(percentile([], 0.5)).toBe(0);
    expect(percentile([3, 9], 0)).toBe(3);
  });
});

describe('summarize', () => {
  it('sorts and summarises timings', () => {
    expect(summarize([30, 10, 20, 40], 1)).toEqual({
      count: 4,
      errors: 1,
      min: 10,
      max: 40,
      mean: 25,
      p50: 20,
      p95: 40,
      p99: 40,
    });
  });

  it('is all zeros without timings', () => {
    expect(summarize([], 3)).toMatchObject({ count: 0, errors: 3, mean: 0, p95: 0 });
  });
});

describe('verdict', () => {
  it.each([
    [80, 80, 'ok'],
    [100, 80, 'warn'],
    [101, 80, 'over'],
  ] as const)('%i against a budget of %i is %s', (value, limit, expected) => {
    expect(verdict(value, limit)).toBe(expected);
  });
});
