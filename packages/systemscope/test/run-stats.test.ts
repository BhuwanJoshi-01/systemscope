import { buildGraph, Manifest, type RunRecord, type StepRecord } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { LATENCY_TEST_FRESH_MS, STAT_SAMPLES, StatsBook } from '../src/runs/stats.ts';

const graph = buildGraph(
  Manifest.parse({
    version: 1,
    name: 'stats',
    nodes: {
      api: {
        kind: 'service',
        health: { path: '/health', budget: { p95: '50ms' } },
        endpoints: {
          list: { method: 'GET', path: '/products', budget: { p95: '80ms' } },
          one: { method: 'GET', path: '/products/{id}' },
        },
      },
      cache: { kind: 'cache', tech: ['redis'] },
      db: { kind: 'database', budget: { p95: '20ms' } },
    },
  }),
);

const NOW = new Date('2026-11-29T12:00:00Z');

function run(steps: StepRecord[], env = 'local', finishedAt = '2026-11-29T11:59:00Z'): RunRecord {
  return {
    id: 'r',
    kind: 'test',
    status: 'passed',
    env,
    label: 'x',
    startedAt: finishedAt,
    finishedAt,
    steps,
  };
}

const probe = (node: string, ms: number, status: StepRecord['status'] = 'passed'): StepRecord => ({
  id: `health:${node}`,
  label: `${node} is up`,
  status,
  node,
  probe: { kind: 'http', target: 'x:1', ms, timings: {} },
});

const call = (
  endpoint: string,
  ms: number,
  status: StepRecord['status'] = 'passed',
): StepRecord => ({
  id: endpoint,
  label: endpoint,
  status,
  node: 'api',
  endpoint,
  response: {
    status: 200,
    statusText: 'OK',
    headers: {},
    size: 0,
    bodyTruncated: false,
    timings: { total: ms },
  },
});

describe('StatsBook', () => {
  it('times parts by their health checks, against their health or node budget', () => {
    const book = new StatsBook();
    book.record(run([probe('api', 10), probe('cache', 2), probe('db', 30), probe('api', 70)]));
    const { nodes } = book.payload('local', graph, NOW);
    expect(nodes.api).toEqual({
      count: 2,
      p50: 10,
      p95: 70,
      source: 'health checks',
      budget: 50,
      verdict: 'over',
      at: '2026-11-29T11:59:00Z',
    });
    // The cache has no budget of its own: the default for caches applies.
    expect(nodes.cache).toMatchObject({ p95: 2, budget: 5, verdict: 'ok' });
    expect(nodes.db).toMatchObject({ p95: 30, budget: 20, verdict: 'over' });
  });

  it('times endpoints by their calls, and leaves failures out', () => {
    const book = new StatsBook();
    book.record(run([call('api.list', 60), call('api.list', 90), call('api.list', 900, 'failed')]));
    expect(book.payload('local', graph, NOW).endpoints['api.list']).toMatchObject({
      count: 2,
      p95: 90,
      source: 'calls',
      budget: 80,
      verdict: 'warn',
    });
    book.record(run([probe('api', 5, 'failed')]));
    expect(book.payload('local', graph, NOW).nodes.api).toBeUndefined();
  });

  it('prefers a recent latency test, which timed many calls, over single calls', () => {
    const book = new StatsBook();
    book.record(run([call('api.list', 200)]));
    const latency: StepRecord = {
      id: 'latency:api.list',
      label: 'GET /products × 50',
      status: 'failed',
      node: 'api',
      endpoint: 'api.list',
      latency: {
        count: 50,
        errors: 0,
        min: 5,
        max: 120,
        mean: 20,
        p50: 15,
        p95: 100,
        p99: 120,
        limits: { p95: 80 },
        verdicts: { p95: 'warn' },
        strict: false,
      },
    };
    book.record(run([latency]));
    expect(book.payload('local', graph, NOW).endpoints['api.list']).toMatchObject({
      count: 50,
      p50: 15,
      p95: 100,
      source: 'latency test',
      verdict: 'warn',
    });
    const later = new Date(NOW.getTime() + LATENCY_TEST_FRESH_MS);
    expect(book.payload('local', graph, later).endpoints['api.list']).toMatchObject({
      source: 'calls',
      p95: 200,
    });
  });

  it('keeps environments apart, and only the most recent timings', () => {
    const book = new StatsBook();
    book.record(run([probe('api', 1)], 'local'));
    book.record(run([probe('api', 99)], 'staging'));
    expect(book.payload('local', graph, NOW).nodes.api?.p95).toBe(1);
    expect(book.payload('staging', graph, NOW).nodes.api?.p95).toBe(99);
    for (let i = 0; i < STAT_SAMPLES; i++) book.record(run([probe('api', 3)], 'local'));
    expect(book.payload('local', graph, NOW).nodes.api).toMatchObject({
      count: STAT_SAMPLES,
      p95: 3,
    });
  });

  it('leaves out endpoints and parts the manifest no longer has, and those without timings', () => {
    const book = new StatsBook();
    book.record(run([probe('gone', 4), call('api.gone', 4)]));
    expect(book.payload('local', graph, NOW)).toEqual({ env: 'local', nodes: {}, endpoints: {} });
  });
});

describe('stored runs that are not as they should be', () => {
  it('records a call whose answer has no timings without failing', () => {
    const book = new StatsBook();
    const odd = {
      id: 'odd',
      endpoint: 'api.list',
      status: 'passed',
      response: {},
    } as unknown as StepRecord;
    expect(() => book.record(run([odd]))).not.toThrow();
  });
});
