import { Manifest, type RunSummary } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { describeTest, latestByTest, newer } from './describe.ts';

const tests = Manifest.parse({
  version: 1,
  name: 'x',
  nodes: {},
  tests: {
    up: { type: 'health' },
    api: { type: 'health', target: ['api', 'db'] },
    gets: { type: 'smoke' },
    'api-gets': { type: 'smoke', target: 'api' },
    calls: { type: 'smoke', calls: ['api.health', 'api.me'] },
    shape: { type: 'contract', target: ['api.products'] },
    fast: { type: 'latency', target: 'api.products', samples: 50, thresholds: { p95: '80ms' } },
    plain: { type: 'latency', target: 'api.products' },
    checkout: { type: 'flow', flow: 'checkout' },
    busy: { type: 'load', target: 'api.products', profile: { rps: 50, duration: '15s' } },
    crowd: { type: 'load', flow: 'checkout', profile: { vus: 10, duration: '1m' } },
  },
}).tests;

describe('describeTest', () => {
  it.each([
    ['up', 'every part that can be checked'],
    ['api', 'api, db'],
    ['gets', 'every plain GET'],
    ['api-gets', 'every plain GET of api'],
    ['calls', 'api.health, api.me'],
    ['shape', 'api.products'],
    ['fast', 'api.products, 50 calls, p95 within 80ms'],
    ['plain', 'api.products, 20 calls'],
    ['checkout', 'the checkout flow'],
    ['busy', 'api.products, 50 calls a second for 15s'],
    ['crowd', 'the checkout flow, 10 users for 1m'],
  ])('%s: %s', (id, text) => {
    const test = tests?.[id];
    if (!test) throw new Error(`no test ${id}`);
    expect(describeTest(test)).toBe(text);
  });
});

const summary = (
  test: string,
  env: string,
  startedAt: string,
  kind: RunSummary['kind'] = 'test',
): RunSummary => ({
  id: `${test}-${startedAt}`,
  kind,
  status: 'passed',
  env,
  label: test,
  test,
  startedAt,
  steps: 1,
});

describe('latest runs', () => {
  it('keeps the newest run of each test in the environment', () => {
    const runs = [
      summary('up', 'local', '2026-11-29T10:02:00Z'),
      summary('up', 'local', '2026-11-29T10:01:00Z'),
      summary('up', 'staging', '2026-11-29T10:03:00Z'),
      summary('x', 'local', '2026-11-29T10:04:00Z', 'request'),
    ];
    expect(Object.keys(latestByTest(runs, 'local'))).toEqual(['up']);
    expect(latestByTest(runs, 'local').up?.startedAt).toBe('2026-11-29T10:02:00Z');
  });

  it('picks the run that started last', () => {
    const a = summary('up', 'local', '2026-11-29T10:00:00Z');
    const b = summary('up', 'local', '2026-11-29T10:05:00Z');
    expect(newer(a, b)).toBe(b);
    expect(newer(b, a)).toBe(b);
    expect(newer(undefined, a)).toBe(a);
    expect(newer(a, undefined)).toBe(a);
  });
});
