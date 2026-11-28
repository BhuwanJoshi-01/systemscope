import { describe, expect, it } from 'vitest';
import {
  Budget,
  Duration,
  EndpointId,
  Evidence,
  Id,
  Limits,
  Percent,
} from '../src/schema/primitives.ts';
import { formatMs, toMs, toShare } from '../src/units.ts';

describe('Id', () => {
  it.each(['api', 'orders-db', 'payment_worker', 'a', 'x1'])('accepts %s', (id) => {
    expect(Id.safeParse(id).success).toBe(true);
  });
  it.each(['', 'Api', '1api', 'my api', 'api.v1', '-api', 'a'.repeat(64)])('rejects %j', (id) => {
    expect(Id.safeParse(id).success).toBe(false);
  });
});

describe('EndpointId', () => {
  it('allows dots that plain ids do not', () => {
    expect(EndpointId.safeParse('auth.login').success).toBe(true);
    expect(Id.safeParse('auth.login').success).toBe(false);
  });
});

describe('Duration and toMs', () => {
  it.each([
    [250, 250],
    ['250ms', 250],
    ['1.5s', 1500],
    ['2m', 120_000],
    ['1h', 3_600_000],
    [0, 0],
  ] as const)('%j is %d ms', (input, ms) => {
    expect(Duration.safeParse(input).success).toBe(true);
    expect(toMs(input)).toBe(ms);
  });

  it.each(['250', '2 s', '-1s', '1d', 'fast', -5])('rejects %j', (input) => {
    expect(Duration.safeParse(input).success).toBe(false);
    expect(() => toMs(input)).toThrow(RangeError);
  });
});

describe('Percent and toShare', () => {
  it('reads strings as percentages and numbers as shares', () => {
    expect(toShare('1%')).toBeCloseTo(0.01);
    expect(toShare('0.5%')).toBeCloseTo(0.005);
    expect(toShare(0.25)).toBe(0.25);
  });
  it('rejects shares above 1 and malformed strings', () => {
    expect(Percent.safeParse(2).success).toBe(false);
    expect(() => toShare('150%')).toThrow(RangeError);
    expect(() => toShare('1 %')).toThrow(RangeError);
  });
});

describe('Budget, Limits and Evidence', () => {
  it('accepts a budget and rejects unknown keys', () => {
    expect(Budget.safeParse({ p95: '200ms', errorRate: '1%' }).success).toBe(true);
    expect(Budget.safeParse({ p90: '200ms' }).success).toBe(false);
  });
  it('requires both parts of a limit', () => {
    expect(Limits.safeParse({ requests: 20, window: '60s' }).success).toBe(true);
    expect(Limits.safeParse({ requests: 20 }).success).toBe(false);
    expect(Limits.safeParse({ requests: 0, window: '60s' }).success).toBe(false);
  });
  it('rejects empty evidence', () => {
    expect(Evidence.safeParse('').success).toBe(false);
  });
});

describe('formatMs', () => {
  it.each([
    [0.42, '0.42ms'],
    [0.1, '0.1ms'],
    [12.4, '12ms'],
    [1250, '1.25s'],
    [15_000, '15.0s'],
    [125_000, '2m 5s'],
    [120_000, '2m'],
  ])('%d ms prints as %s', (ms, text) => {
    expect(formatMs(ms)).toBe(text);
  });
});
