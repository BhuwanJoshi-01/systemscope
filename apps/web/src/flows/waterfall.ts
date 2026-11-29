import type { StepRecord } from '@systemscope/spec';

/** One row of a flow's waterfall: where its bar starts and how wide it is, as shares of the run. */
export interface WaterfallRow {
  step: StepRecord;
  /** From 0 (the run's start) to 1 (its end). */
  start: number;
  width: number;
  /** A hop has no length: it is a mark between calls. */
  mark: boolean;
}

/** Lays a flow run's steps out in time, from the offsets and durations each step recorded. */
export function waterfall(steps: readonly StepRecord[]): { totalMs: number; rows: WaterfallRow[] } {
  const totalMs = Math.max(
    1,
    ...steps.map((step) => (step.offsetMs ?? 0) + (step.durationMs ?? 0)),
  );
  return {
    totalMs,
    rows: steps.map((step) => ({
      step,
      start: Math.min(1, (step.offsetMs ?? 0) / totalMs),
      width: Math.min(1, (step.durationMs ?? 0) / totalMs),
      mark: step.hop !== undefined,
    })),
  };
}
