import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { refuseHostHeader, serverNameOf } from '../http/client.ts';

/** The call a load test repeats, prepared once: every placeholder filled in, every guard passed. */
export interface LoadRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  tls?: { insecure?: boolean; ca?: string };
  /** The only addresses the load may connect to, found and checked before it started. */
  addresses?: { address: string; family: number }[];
}

/** Virtual users calling back to back (closed), or calls started at a rate (open). */
export type LoadModel = { vus: number } | { rps: number; maxVus: number };

export interface LoadOptions {
  model: LoadModel;
  durationMs: number;
  /** Time to grow from nothing to the full rate, or to start every virtual user. */
  rampUpMs?: number;
  /** Per call. */
  timeoutMs?: number;
  /** After a cancel, how long calls still in flight may finish before they are cut off. */
  drainMs?: number;
}

/** What happened in one second of a load test. */
export interface LoadSecond {
  /** Seconds since the start: 0 for the first. */
  second: number;
  sent: number;
  /** Calls answered in this second, whatever the status. */
  done: number;
  /** Answers of 400 or more, and calls without an answer. */
  errors: number;
  /** Calls that were due but could not start because every slot was busy. */
  dropped: number;
  /** Milliseconds each answered call took, from when it was meant to start. */
  latencies: number[];
  /** Answers by status, plus `network`, `timeout` and `cancelled`. */
  statuses: Record<string, number>;
  /** The generator's own event loop fell behind in this second: its numbers are less sure. */
  saturated: boolean;
}

export interface LoadResult {
  seconds: LoadSecond[];
  cancelled: boolean;
  durationMs: number;
}

/** An event loop this late (ms) means the generator, not the service, set the pace. */
const SATURATED_MS = 50;

/**
 * Calls the planned call to schedule, for the whole duration, and reports every second.
 *
 * At a rate, calls are released on a schedule worked out from the rate and the ramp-up, and each
 * call's time counts from when it was due, not when it went out: a service that slows the
 * generator down cannot hide its slowness that way ("coordinated omission"). A call that is due
 * while every slot is busy is dropped and counted. Virtual users call one after another, each
 * waiting for its answer.
 */
export async function generateLoad(
  request: LoadRequest,
  options: LoadOptions,
  onSecond: (second: LoadSecond) => void,
  signal?: AbortSignal,
  /** How host names are looked up: the runner's guard, which refuses metadata addresses. */
  lookup?: LookupFunction,
): Promise<LoadResult> {
  const url = new URL(request.url);
  // The same rule as every other call: the host comes from the URL, never a header.
  refuseHostHeader(request.headers);
  const secure = url.protocol === 'https:';
  const slots = 'vus' in options.model ? options.model.vus : options.model.maxVus;
  const agent = secure
    ? new https.Agent({
        keepAlive: true,
        maxSockets: slots,
        rejectUnauthorized: request.tls?.insecure !== true,
        ...(request.tls?.ca ? { ca: request.tls.ca } : {}),
        servername: serverNameOf(url),
      })
    : new http.Agent({ keepAlive: true, maxSockets: slots });
  const client = secure ? https : http;
  const started = performance.now();
  const end = started + options.durationMs;
  const rampUp = Math.min(options.rampUpMs ?? 0, options.durationMs);
  const inflight = new Set<http.ClientRequest>();
  /** Calls cut off by a cancel, so they are not taken for failures. */
  const cut = new WeakSet<http.ClientRequest>();
  const pending = new Set<Promise<void>>();
  const hasLength = Object.keys(request.headers).some(
    (name) => name.toLowerCase() === 'content-length',
  );
  const headers =
    request.body !== undefined && !hasLength
      ? { ...request.headers, 'content-length': String(Buffer.byteLength(request.body)) }
      : request.headers;

  const buckets = new Map<number, LoadSecond>();
  /** A second by its number. Never worked out from a time: float sums would land a hair short. */
  const secondNumber = (second: number): LoadSecond => {
    let found = buckets.get(second);
    if (!found) {
      found = {
        second,
        sent: 0,
        done: 0,
        errors: 0,
        dropped: 0,
        latencies: [],
        statuses: {},
        saturated: false,
      };
      buckets.set(second, found);
    }
    return found;
  };
  const bucket = (at: number): LoadSecond =>
    secondNumber(Math.max(0, Math.floor((at - started) / 1000)));

  // Seconds are reported once they are over, with whether the generator kept up in them.
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  let reported = 0;
  const report = (upTo: number) => {
    for (; reported < upTo; reported++) {
      const second = secondNumber(reported);
      second.saturated = lag.max / 1e6 > SATURATED_MS;
      lag.reset();
      onSecond(second);
    }
  };
  const ticker = setInterval(() => report(Math.floor((performance.now() - started) / 1000)), 250);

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

  const call = (due: number) => {
    bucket(performance.now()).sent++;
    let settled = false;
    let timedOut = false;
    let resolveCall: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      resolveCall = resolve;
    });
    const req = client.request(
      url,
      {
        agent,
        method: request.method,
        headers,
        timeout: options.timeoutMs ?? 30_000,
        ...(lookup ? { lookup } : {}),
      },
      (res) => {
        res.resume();
        res.on('end', () => finish(String(res.statusCode ?? 0), (res.statusCode ?? 0) >= 400));
        res.on('error', () => finish('network', true));
      },
    );
    const finish = (status: string, error: boolean) => {
      if (settled) return;
      settled = true;
      inflight.delete(req);
      const now = performance.now();
      const second = bucket(now);
      if (status !== 'cancelled') {
        second.done++;
        second.latencies.push(now - due);
      }
      if (error) second.errors++;
      second.statuses[status] = (second.statuses[status] ?? 0) + 1;
      resolveCall();
    };
    req.on('timeout', () => {
      timedOut = true;
      req.destroy(new Error('timed out'));
    });
    req.on('error', () => {
      if (cut.has(req)) finish('cancelled', false);
      else finish(timedOut ? 'timeout' : 'network', true);
    });
    inflight.add(req);
    if (request.body !== undefined) req.write(request.body);
    req.end();
    pending.add(promise);
    void promise.then(() => pending.delete(promise));
    return promise;
  };

  if ('rps' in options.model) {
    const { rps, maxVus } = options.model;
    const ramp = rampUp / 1000;
    // Calls due by `seconds` after the start, and when call `k` is due: the area under a rate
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
        if (inflight.size >= maxVus) bucket(now).dropped++;
        else void call(when);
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
      while (!stopped && performance.now() < end) await call(performance.now());
    }),
  );
  // Virtual users stop when the time is up, or as soon as the test is cancelled.
  await Promise.race([users, abortion]);

  // Let calls in flight finish: all of them at the end, a short while after a cancel.
  if (cancelled) {
    const drain = new Promise((resolve) => setTimeout(resolve, options.drainMs ?? 2000));
    await Promise.race([Promise.all([...pending]), drain]);
    for (const req of inflight) {
      cut.add(req);
      req.destroy(new Error('cancelled'));
    }
  }
  await Promise.all([...pending]);
  await users;
  clearInterval(ticker);
  signal?.removeEventListener('abort', onAbort);
  const durationMs = performance.now() - started;
  report(Math.max(...buckets.keys(), -1) + 1);
  lag.disable();
  agent.destroy();
  return {
    seconds: [...buckets.values()].sort((a, b) => a.second - b.second),
    cancelled,
    durationMs,
  };
}
