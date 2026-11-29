import type { StoredLoad } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { loadSentence } from './LoadNumbers.tsx';

const base: StoredLoad = {
  target: 'api.list',
  vus: 2,
  durationMs: 10_000,
  sent: 500,
  done: 498,
  errors: 2,
  dropped: 0,
  throughput: 49.8,
  saturatedSeconds: 0,
  strict: false,
  seconds: [],
};

describe('what a load sent, in a sentence', () => {
  it('counts calls for an endpoint', () => {
    expect(loadSentence(base)).toBe(
      '500 sent, 498 answered, 2 failed. 50 answered a second on average over 10.0s.',
    );
  });

  it('counts whole runs for a flow, and the calls they made', () => {
    const { target: _target, ...rest } = base;
    expect(loadSentence({ ...rest, flow: 'browse', calls: 1494, dropped: 3 })).toBe(
      '500 runs started, 498 finished, 2 failed, 3 dropped while every slot was busy. 50 runs a second on average over 10.0s, making 1,494 calls in all.',
    );
  });
});
