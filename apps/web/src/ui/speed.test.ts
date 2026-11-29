import type { SpeedStat } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { describeSpeed, measuredBy } from './speed.tsx';

const stat = (extra: Partial<SpeedStat>): SpeedStat => ({
  count: 8,
  p50: 4,
  p95: 12,
  source: 'health checks',
  at: '2026-11-29T10:00:00Z',
  ...extra,
});

describe('speed in words', () => {
  it('says where the numbers come from', () => {
    expect(measuredBy(stat({}))).toBe('the last 8 health checks');
    expect(measuredBy(stat({ count: 1 }))).toBe('the last health check');
    expect(measuredBy(stat({ source: 'calls', count: 3 }))).toBe('the last 3 calls');
    expect(measuredBy(stat({ source: 'calls', count: 1 }))).toBe('the last call');
    expect(measuredBy(stat({ source: 'latency test', count: 50 }))).toBe(
      'a latency test of 50 calls',
    );
  });

  it('compares the p95 with the budget when there is one', () => {
    expect(describeSpeed(stat({ budget: 50, verdict: 'ok' }))).toBe(
      'p95 12ms from the last 8 health checks; the budget is 50ms (within budget)',
    );
    expect(describeSpeed(stat({ p95: 70, budget: 50, verdict: 'over' }))).toBe(
      'p95 70ms from the last 8 health checks; the budget is 50ms (over budget)',
    );
    expect(describeSpeed(stat({}))).toBe('p95 12ms from the last 8 health checks');
  });
});
