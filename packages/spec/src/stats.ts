/** Timings of many calls, in milliseconds. */
export interface LatencySummary {
  /** Calls that got an answer and were timed. */
  count: number;
  /** Calls that failed: no answer, or a status of 400 or more. */
  errors: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
}

/** The value at quantile `q` (0 to 1) of sorted numbers, by the nearest-rank method. */
export function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(Math.max(Math.ceil(q * sorted.length), 1), sorted.length);
  return sorted[rank - 1] as number;
}

/** Count, extremes, mean and the usual percentiles of a set of timings. */
export function summarize(samples: readonly number[], errors = 0): LatencySummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    count: sorted.length,
    errors,
    min: sorted[0] ?? 0,
    max: sorted.at(-1) ?? 0,
    mean: sorted.length ? total / sorted.length : 0,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
  };
}

/** How a number compares with its budget: within it, up to 25% over, or further over. */
export type Verdict = 'ok' | 'warn' | 'over';

export function verdict(value: number, limit: number): Verdict {
  if (value <= limit) return 'ok';
  return value <= limit * 1.25 ? 'warn' : 'over';
}
