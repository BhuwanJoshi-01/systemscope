import { describe, expect, it } from 'vitest';
import { LoadProfile, Test } from '../src/schema/test.ts';

describe('Test', () => {
  it.each([
    { type: 'health' },
    { type: 'health', target: ['api', 'db'], tags: ['ci'] },
    { type: 'smoke', target: 'api' },
    { type: 'smoke', calls: ['api.orders.list', 'api:GET /health'], expect: { status: '2xx' } },
    { type: 'contract', target: ['api.orders.get'], params: { id: '1' } },
    {
      type: 'latency',
      target: 'api.orders.list',
      samples: 50,
      warmup: 3,
      concurrency: 4,
      thresholds: { p95: '120ms' },
      env: ['local'],
    },
    { type: 'flow', flow: 'checkout', thresholds: { total: '5s' }, retries: 1 },
    {
      type: 'load',
      target: 'api.orders.get',
      params: { id: '1' },
      profile: { rps: 50, duration: '20s', rampUp: '5s' },
      thresholds: { p95: '150ms', errorRate: '1%' },
    },
    { type: 'load', flow: 'checkout', profile: { vus: 10, duration: '1m' } },
    { type: 'health', skip: 'flaky on CI' },
  ])('accepts %j', (test) => {
    expect(Test.safeParse(test).success).toBe(true);
  });

  it.each([
    [{ type: 'unit' }, 'an unknown type'],
    [{ type: 'flow' }, 'a flow test without a flow'],
    [{ type: 'latency', target: 'api.x', samples: 0 }, 'zero samples'],
    [{ type: 'load', profile: { rps: 5, duration: '1s' } }, 'a load test without a target'],
    [
      { type: 'load', target: 'api.x', flow: 'checkout', profile: { rps: 5, duration: '1s' } },
      'a load test with both target and flow',
    ],
    [{ type: 'health', retries: 9 }, 'too many retries'],
    [{ type: 'smoke', samples: 5 }, 'a key from another test type'],
  ])('rejects %j (%s)', (test, _reason) => {
    expect(Test.safeParse(test).success).toBe(false);
  });
});

describe('LoadProfile', () => {
  it('needs exactly one of vus and rps', () => {
    expect(LoadProfile.safeParse({ vus: 5, duration: '10s' }).success).toBe(true);
    expect(LoadProfile.safeParse({ rps: 5, duration: '10s' }).success).toBe(true);
    expect(LoadProfile.safeParse({ duration: '10s' }).success).toBe(false);
    expect(LoadProfile.safeParse({ vus: 5, rps: 5, duration: '10s' }).success).toBe(false);
  });
});
