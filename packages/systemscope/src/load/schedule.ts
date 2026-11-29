import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

/** Virtual users working back to back (closed), or work started at a rate (open). */
export type LoadModel = { vus: number } | { rps: number; maxVus: number };

export interface LoadOptions {
  model: LoadModel;
  durationMs: number;
  /** Time to grow from nothing to the full rate, or to start every virtual user. */
  rampUpMs?: number;
  /** Per call. */
  timeoutMs?: number;
  /** After a cancel, how long work still in flight may finish before it is cut off. */
  drainMs?: number;
}

/** What happened in one second of a load test. For a flow, its counts are of whole runs. */
export interface LoadSecond {
  /** Seconds since the start: 0 for the first. */
  second: number;
  sent: number;
  /** Calls answered in this second, whatever the status; for a flow, runs that ended. */
  done: number;
  /** Answers of 400 or more, and calls without an answer; for a flow, runs that failed. */
  errors: number;
  /** Calls that were due but could not start because every slot was busy. */
  dropped: number;
  /** Milliseconds each answered call took, from when it was meant to start. */
  latencies: number[];
  /**
   * Answers by status, plus `network`, `timeout` and `cancelled`; for a flow, runs that
   * `passed`, `failed` or were `cancelled`.
   */
  statuses: Record<string, number>;
  /** The generator's own event loop fell behind in this second: its numbers are less sure. */
  saturated: boolean;
  /** For a flow: the calls of each step, by step id. */
  steps?: Record<string, StepSecond>;
  /** For a flow: why runs failed, as "step: what went wrong", with how many failed so. */
  failures?: Record<string, number>;
}

/** What one step's calls did in one second of a flow load. */
export interface StepSecond {
  done: number;
  errors: number;
  /** Milliseconds each call took, from when it went out. */
  latencies: number[];
  /** Answers by status, plus `network`, `timeout` and `cancelled`. */
  statuses: Record<string, number>;
}

export interface LoadResult {
  seconds: LoadSecond[];
  cancelled: boolean;
  durationMs: number;
}

/** An event loop this late (ms) means the generator, not the service, set the pace. */
const SATURATED_MS = 50;

/**
 * The seconds of a load: each one counted as its work happens, and reported once it is over,
 * with whether the generator itself kept up in it.
 */
export class Tally {
  readonly started = performance.now();
  readonly #buckets = new Map<number, LoadSecond>();
  readonly #onSecond: (second: LoadSecond) => void;
  readonly #lag = monitorEventLoopDelay({ resolution: 10 });
  readonly #ticker: ReturnType<typeof setInterval>;
  #reported = 0;

  constructor(onSecond: (second: LoadSecond) => void) {
    this.#onSecond = onSecond;
    this.#lag.enable();
    this.#ticker = setInterval(
      () => this.#report(Math.floor((performance.now() - this.started) / 1000)),
      250,
    );
  }

  /** A second by its number. Never worked out from a time: float sums would land a hair short. */
  second(number: number): LoadSecond {
    let found = this.#buckets.get(number);
    if (!found) {
      found = {
        second: number,
        sent: 0,
        done: 0,
        errors: 0,
        dropped: 0,
        latencies: [],
        statuses: {},
        saturated: false,
      };
      this.#buckets.set(number, found);
    }
    return found;
  }

  /** The second a moment (from `performance.now()`) falls in. */
  at(time: number): LoadSecond {
    return this.second(Math.max(0, Math.floor((time - this.started) / 1000)));
  }

  #report(upTo: number): void {
    for (; this.#reported < upTo; this.#reported++) {
      const second = this.second(this.#reported);
      second.saturated = this.#lag.max / 1e6 > SATURATED_MS;
      this.#lag.reset();
      this.#onSecond(second);
    }
  }

  /** Reports every second not reported yet and stops counting: the seconds, in order. */
  finish(): LoadSecond[] {
    clearInterval(this.#ticker);
    this.#report(Math.max(...this.#buckets.keys(), -1) + 1);
    this.#lag.disable();
    return [...this.#buckets.values()].sort((a, b) => a.second - b.second);
  }
}

/** What a load repeats each time it is due: one call, or one run of a flow. */
export interface LoadUnit {
  /** Does the work once. Its time counts from `due`, when it was meant to start. */
  run(due: number): Promise<void>;
  /** How many are in flight now. */
  readonly busy: number;
  /** After a cancel's drain time: cuts off what is still in flight, which then settles. */
  cut(): void;
}

/**
 * Repeats a unit of work for the whole duration.
 *
 * At a rate, work is released on a schedule worked out from the rate and the ramp-up, and each
 * one's time counts from when it was due, not when it went out: a service that slows the
 * generator down cannot hide its slowness that way ("coordinated omission"). Work that is due
 * while every slot is busy is dropped and counted. Virtual users work one after another, each
 * waiting for the last to finish.
 */
export async function runSchedule(
  unit: LoadUnit,
  tally: Tally,
  options: LoadOptions,
  signal?: AbortSignal,
): Promise<{ cancelled: boolean; durationMs: number }> {
  const started = tally.started;
  const end = started + options.durationMs;
  const rampUp = Math.min(options.rampUpMs ?? 0, options.durationMs);
  const pending = new Set<Promise<void>>();

  let stopped = false;
  let cancelled = false;
  let wake: (() => void) | undefined;
  let aborted: () => void = () => {};
  const abortion = new Promise<void>((resolve) => {
    aborted = resolve;
  });
  const onAbort = () => {
    stopped = true;
    cancelled = true;
    wake?.();
    aborted();
  };
  if (signal?.aborted) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, Math.max(0, ms));
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });
  const start = (due: number) => {
    const promise = unit.run(due);
    pending.add(promise);
    void promise.then(() => pending.delete(promise));
    return promise;
  };

  if ('rps' in options.model) {
    const { rps, maxVus } = options.model;
    const ramp = rampUp / 1000;
    // Work due by `seconds` after the start, and when unit `k` is due: the area under a rate
    // that grows in a straight line during the ramp-up, then stays flat.
    const dueBy = (seconds: number) =>
      seconds <= 0
        ? 0
        : seconds < ramp
          ? (rps * seconds * seconds) / (2 * ramp)
          : rps * (ramp / 2 + (seconds - ramp));
    const dueAt = (k: number) =>
      k < (rps * ramp) / 2 ? Math.sqrt((2 * ramp * k) / rps) : ramp + (k - (rps * ramp) / 2) / rps;
    let next = 0;
    while (!stopped) {
      const now = performance.now();
      if (now >= end) break;
      const due = Math.floor(dueBy((now - started) / 1000)) + 1;
      for (; next < due && !stopped; next++) {
        const when = started + dueAt(next) * 1000;
        if (when >= end) break;
        if (unit.busy >= maxVus) tally.at(now).dropped++;
        else void start(when);
      }
      const nextDue = started + dueAt(next) * 1000;
      await sleep(Math.min(nextDue, end) - performance.now());
    }
  }
  const vus = 'vus' in options.model ? options.model.vus : 0;
  const users = Promise.all(
    Array.from({ length: vus }, async (_, user) => {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, started + (rampUp * user) / vus - performance.now())),
      );
      while (!stopped && performance.now() < end) await start(performance.now());
    }),
  );
  // Virtual users stop when the time is up, or as soon as the test is cancelled.
  await Promise.race([users, abortion]);

  // Let work in flight finish: all of it at the end, a short while after a cancel.
  if (cancelled) {
    const drain = new Promise((resolve) => setTimeout(resolve, options.drainMs ?? 2000));
    await Promise.race([Promise.all([...pending]), drain]);
    unit.cut();
  }
  await Promise.all([...pending]);
  await users;
  signal?.removeEventListener('abort', onAbort);
  return { cancelled, durationMs: performance.now() - started };
}
