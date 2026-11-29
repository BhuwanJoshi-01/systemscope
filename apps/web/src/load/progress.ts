import type { LoadProgress, LoadSecondSummary } from '@systemscope/spec';
import { create } from 'zustand';

/** How many runs' live seconds are kept: enough for the page, never a heap that grows. */
export const KEPT_RUNS = 5;

export interface LoadProgressState {
  /** The seconds of load runs reported so far, by run id, in order. */
  seconds: Readonly<Record<string, readonly LoadSecondSummary[]>>;
  add(progress: LoadProgress): void;
}

/** Builds the store; one per app, and a fresh one per test. */
export function createLoadProgress() {
  return create<LoadProgressState>((set) => ({
    seconds: {},
    add({ runId, ...second }) {
      set(({ seconds }) => {
        const before = seconds[runId] ?? [];
        // After a reconnect the stream replays what was missed: each second counts once.
        if (before.some((each) => each.second === second.second)) return { seconds };
        const next = {
          ...seconds,
          [runId]: [...before, second].sort((a, b) => a.second - b.second),
        };
        // Runs keep the order they first reported in: the oldest go first.
        const ids = Object.keys(next);
        for (const id of ids.slice(0, Math.max(0, ids.length - KEPT_RUNS))) delete next[id];
        return { seconds: next };
      });
    },
  }));
}

/** Each second of the load tests running now, as the runner reports it. */
export const useLoadProgress = createLoadProgress();
