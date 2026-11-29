import { describe, expect, it } from 'vitest';
import { createLoadProgress, KEPT_RUNS } from './progress.ts';

const second = (runId: string, n: number) => ({
  runId,
  second: n,
  sent: 10,
  done: 10,
  errors: 0,
  dropped: 0,
  saturated: false,
});

describe('live load seconds', () => {
  it('keeps each run’s seconds in order, each once, even when the stream replays', () => {
    const store = createLoadProgress();
    const { add } = store.getState();
    add(second('a', 1));
    add(second('a', 0));
    add(second('a', 1));
    expect(store.getState().seconds.a?.map((s) => s.second)).toEqual([0, 1]);
    expect(store.getState().seconds.a?.[0]).not.toHaveProperty('runId');
  });

  it('forgets the oldest runs, so the page never holds more than a few', () => {
    const store = createLoadProgress();
    const ids = Array.from({ length: KEPT_RUNS + 2 }, (_, n) => `run-${n}`);
    for (const id of ids) store.getState().add(second(id, 0));
    // A run still reporting keeps its place.
    store.getState().add(second('run-2', 1));
    expect(Object.keys(store.getState().seconds)).toEqual(ids.slice(2));
  });
});
