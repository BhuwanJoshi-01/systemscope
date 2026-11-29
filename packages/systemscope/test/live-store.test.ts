import type { LiveSpan } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { LIVE_LIMITS, LiveStore } from '../src/live/store.ts';

let clock = 0;
const now = () => clock;

const span = (traceId: string, spanId: string, extra: Partial<LiveSpan> = {}): LiveSpan => ({
  traceId,
  spanId,
  name: `span ${spanId}`,
  kind: 'internal',
  service: 'shop-api',
  start: 1000,
  durationMs: 10,
  status: 'unset',
  attributes: {},
  ...extra,
});

describe('the live store', () => {
  it('keeps spans by trace, earliest first, and a span sent again only once', () => {
    clock = 0;
    const store = new LiveStore(LIVE_LIMITS, now);
    store.add([span('t1', 'b', { start: 1005 }), span('t1', 'a', { start: 1000 })]);
    store.add([span('t1', 'b', { start: 1005, name: 'again' })]);
    expect(store.trace('t1')?.map((each) => `${each.spanId}:${each.name}`)).toEqual([
      'a:span a',
      'b:again',
    ]);
    expect(store.counts).toEqual({ spans: 2, traces: 1 });
    expect(store.trace('nope')).toBeUndefined();
  });

  it('lets the quietest traces go first when there are too many', () => {
    clock = 0;
    const store = new LiveStore({ spans: 100, traces: 2, retentionMs: 60_000 }, now);
    store.add([span('t1', 'a')]);
    store.add([span('t2', 'a')]);
    // t1 hears again, so t2 is now the quietest.
    store.add([span('t1', 'b')]);
    store.add([span('t3', 'a')]);
    expect(store.summaries().map((each) => each.traceId)).toEqual(['t3', 't1']);
    expect(store.counts).toEqual({ spans: 3, traces: 2 });
  });

  it('keeps no more spans than its limit, dropping whole traces', () => {
    clock = 0;
    const store = new LiveStore({ spans: 3, traces: 10, retentionMs: 60_000 }, now);
    store.add([span('t1', 'a'), span('t1', 'b')]);
    store.add([span('t2', 'a'), span('t2', 'b')]);
    expect(store.counts).toEqual({ spans: 2, traces: 1 });
    expect(store.trace('t1')).toBeUndefined();
  });

  it('forgets traces quiet for longer than it keeps them', () => {
    clock = 0;
    const store = new LiveStore({ spans: 100, traces: 10, retentionMs: 1000 }, now);
    store.add([span('t1', 'a')]);
    clock = 600;
    store.add([span('t2', 'a')]);
    clock = 1200;
    expect(store.summaries().map((each) => each.traceId)).toEqual(['t2']);
    clock = 1700;
    expect(store.counts).toEqual({ spans: 0, traces: 0 });
    expect(store.lastAt).toBe(600);
  });

  it('sums a trace up from its root, with its errors', () => {
    clock = 0;
    const store = new LiveStore(LIVE_LIMITS, now);
    store.add([
      // The browser's span never arrived: the server span is the root of what is here.
      span('t1', 's', {
        parentSpanId: 'browser',
        name: 'GET /products',
        start: 1000,
        durationMs: 30,
      }),
      span('t1', 'd', {
        parentSpanId: 's',
        name: 'SELECT',
        start: 1005,
        durationMs: 50,
        status: 'error',
      }),
    ]);
    expect(store.summaries()).toEqual([
      {
        traceId: 't1',
        name: 'GET /products',
        service: 'shop-api',
        start: 1000,
        durationMs: 55,
        spans: 2,
        errors: 1,
      },
    ]);
    store.clear();
    expect(store.counts).toEqual({ spans: 0, traces: 0 });
  });
});
