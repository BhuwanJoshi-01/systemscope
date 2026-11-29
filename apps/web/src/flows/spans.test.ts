import { buildGraph, type LiveSpan, Manifest, type StepRecord } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { spanSource, stepSpans } from './spans.ts';

const T0 = Date.parse('2026-11-29T10:00:00.000Z');

const span = (
  spanId: string,
  parentSpanId: string,
  start: number,
  durationMs: number,
  extra: Partial<LiveSpan> = {},
): LiveSpan => ({
  traceId: 't',
  spanId,
  parentSpanId,
  name: spanId,
  kind: 'internal',
  service: 'shop-api',
  start: T0 + start,
  durationMs,
  status: 'unset',
  attributes: {},
  ...extra,
});

const steps: StepRecord[] = [
  {
    id: 'order',
    label: 'POST /orders',
    status: 'passed',
    offsetMs: 0,
    durationMs: 100,
    trace: { traceId: 't', spanId: 'step1' },
  },
  { id: 'hop', label: 'api -> jobs', status: 'skipped', hop: 'api -> jobs' },
  {
    id: 'paid',
    label: 'GET /orders/1',
    status: 'passed',
    offsetMs: 120,
    durationMs: 80,
    trace: { traceId: 't', spanId: 'step2' },
  },
];
const run = { startedAt: new Date(T0).toISOString(), steps };

describe("the spans of a flow's steps", () => {
  it('puts what each step caused under it, depth first and in time order', () => {
    const { rows } = stepSpans(
      run,
      [
        span('server', 'step1', 2, 90),
        span('insert', 'server', 10, 30),
        span('publish', 'server', 45, 2),
        span('job', 'publish', 60, 30, { service: 'shop-worker', kind: 'consumer' }),
        span('select', 'server', 5, 3),
        span('other', 'step2', 125, 60),
        span('stranger', 'nobody', 0, 5),
      ],
      200,
    );
    expect(rows.get(0)?.map(({ span: each, depth }) => `${depth} ${each.spanId}`)).toEqual([
      '1 server',
      '2 select',
      '2 insert',
      '2 publish',
      '3 job',
    ]);
    expect(rows.get(1)).toBeUndefined();
    expect(rows.get(2)?.map(({ span: each }) => each.spanId)).toEqual(['other']);
  });

  it('lays spans out on the run timeline, which grows to fit spans that end later', () => {
    const late = stepSpans(
      run,
      [span('server', 'step1', 0, 50), span('job', 'server', 250, 50)],
      200,
    );
    // The worker finished 300 ms in, after the last step: the timeline is 300 ms now.
    expect(late.totalMs).toBe(300);
    expect(late.scale).toBeCloseTo(200 / 300);
    const [server, job] = late.rows.get(0) ?? [];
    expect(server).toMatchObject({ start: 0, width: 50 / 300 });
    expect(job?.start).toBeCloseTo(250 / 300);
    expect(job?.width).toBeCloseTo(50 / 300);
    const fits = stepSpans(run, [span('server', 'step1', 10, 20)], 200);
    expect(fits).toMatchObject({ totalMs: 200, scale: 1 });
  });

  it('survives a trace that loops back on itself, and runs with no trace at all', () => {
    const { rows } = stepSpans(
      run,
      [span('a', 'step1', 0, 5), span('b', 'a', 1, 1), span('a', 'b', 2, 1)],
      200,
    );
    expect(rows.get(0)?.map(({ span: each }) => each.spanId)).toEqual(['a', 'b']);
    expect(
      stepSpans({ ...run, steps: [{ id: 'x', label: 'x', status: 'passed' }] }, [], 50).rows.size,
    ).toBe(0);
  });
});

describe("who did a span's work", () => {
  const graph = buildGraph(
    Manifest.parse({
      version: 1,
      name: 'shop',
      nodes: {
        api: { kind: 'service', label: 'Shop API', otel: { serviceName: 'shop-api' } },
        cache: { kind: 'cache' },
      },
    }),
  );
  const base = span('a', 'p', 0, 1);

  it("says the part's name, and keeps the service's own name when they differ", () => {
    expect(spanSource({ ...base, node: 'api' }, graph)).toEqual({
      name: 'Shop API',
      service: 'shop-api',
    });
    expect(spanSource({ ...base, node: 'cache', service: 'cache' }, graph)).toEqual({
      name: 'cache',
    });
  });

  it('falls back to the service name for spans the map has no part for', () => {
    expect(spanSource({ ...base, service: 'billing' }, graph)).toEqual({ name: 'billing' });
    expect(spanSource({ ...base, node: 'gone', service: 'billing' }, graph)).toEqual({
      name: 'billing',
    });
  });
});
