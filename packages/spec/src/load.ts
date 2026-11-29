import { type Environment, environmentPolicy } from './schema/environment.ts';
import type { Until } from './schema/expect.ts';
import type { Flow } from './schema/flow.ts';
import type { Budget, Limits } from './schema/primitives.ts';
import type { LoadProfile } from './schema/test.ts';
import { toMs } from './units.ts';

/**
 * What each run of a flow under load is held to: the test's thresholds or the flow's budget,
 * whose `total` is the whole run's time, so it stands for p95 when no p95 is given.
 */
export function runBudget(budget: Budget | undefined): Budget | undefined {
  if (!budget) return undefined;
  const p95 = budget.p95 ?? budget.total;
  return {
    ...(budget.p50 !== undefined ? { p50: budget.p50 } : {}),
    ...(p95 !== undefined ? { p95 } : {}),
    ...(budget.p99 !== undefined ? { p99: budget.p99 } : {}),
    ...(budget.errorRate !== undefined ? { errorRate: budget.errorRate } : {}),
  };
}

/** How long `until` waits between tries, unless it says. */
export const UNTIL_INTERVAL_MS = 500;
/** How long `until` keeps trying, unless it says. */
export const UNTIL_TIMEOUT_MS = 15_000;

/** The most tries an `until` can make: one, then one more every interval until its timeout. */
export function untilTries(until: Until): number {
  const interval = until.interval ? toMs(until.interval) : UNTIL_INTERVAL_MS;
  const timeout = until.timeout ? toMs(until.timeout) : UNTIL_TIMEOUT_MS;
  return Math.floor(timeout / Math.max(1, interval)) + 1;
}

/**
 * The most calls one run of a flow can make: one for each call step, and for a step with
 * `until`, every try it allows. A flow loaded at a rate makes this many calls per run at most,
 * which is what the caps on calls per second are about.
 */
export function callsPerRun(flow: Flow): number {
  let calls = 0;
  for (const step of flow.steps) {
    if ('call' in step) calls += step.until ? untilTries(step.until) : 1;
  }
  return calls;
}

/** How hard a load test may push: requests per second, calls in flight, and for how long. */
export interface LoadCaps {
  rps: number;
  concurrency: number;
  durationMs: number;
}

/**
 * On this machine the generator itself is the limit: past these, its numbers stop being
 * trustworthy and k6 is the better tool.
 */
export const LOCAL_LOAD_CAPS: LoadCaps = { rps: 2000, concurrency: 500, durationMs: 10 * 60_000 };

/** Anywhere else, other people share the system: gentle, short, and asked for each time. */
export const SHARED_LOAD_CAPS: LoadCaps = { rps: 50, concurrency: 20, durationMs: 2 * 60_000 };

export type LoadPermission =
  | { allowed: true; caps: LoadCaps /** Ask before every load run. */; confirm: boolean }
  | { allowed: false; reason: string };

const lower = (cap: number, declared: number | undefined) =>
  declared === undefined ? cap : Math.min(cap, declared);

/**
 * Whether load tests may run in an environment, and within which caps. Production never; a
 * shared environment only when it allows load (`allowLoad`, or by default when every host is on
 * this machine or a private network), within gentle caps and after asking. An environment's own
 * `limits` can only lower the caps.
 */
export function loadPermission(
  env: Environment,
  name: string,
  privateHosts: boolean,
): LoadPermission {
  if (env.kind === 'production') {
    return {
      allowed: false,
      reason: `${name} is production: load tests never run there. Export the test to k6 and run it with care.`,
    };
  }
  const policy = environmentPolicy(env);
  if (policy.allowLoad === false) {
    return { allowed: false, reason: `${name} does not allow load tests (allowLoad: false).` };
  }
  // The manifest says what kind an environment is: a load counts as local only when its
  // hosts really are on this machine or a private network too.
  const local = env.kind === 'local' && privateHosts;
  if (!local && policy.allowLoad === 'auto' && !privateHosts) {
    return {
      allowed: false,
      reason: `${name} reaches hosts outside this machine and private networks. To load-test it anyway, set allowLoad: true on it.`,
    };
  }
  const base = local ? LOCAL_LOAD_CAPS : SHARED_LOAD_CAPS;
  return {
    allowed: true,
    caps: {
      rps: lower(base.rps, env.limits?.rps),
      concurrency: lower(base.concurrency, env.limits?.concurrency),
      durationMs: lower(
        base.durationMs,
        env.limits?.duration === undefined ? undefined : toMs(env.limits.duration),
      ),
    },
    confirm: !local,
  };
}

/** The calls a profile may have in flight: its virtual users, or for a rate, its `maxVus`. */
export function profileConcurrency(profile: LoadProfile, caps: LoadCaps): number {
  return profile.vus ?? profile.maxVus ?? caps.concurrency;
}

/**
 * What keeps a profile from running within the caps, in plain words. Empty when it fits. For a
 * flow, `rps` is runs a second, and each run makes up to `calls` calls: the cap is on calls.
 */
export function checkLoadProfile(profile: LoadProfile, caps: LoadCaps, calls = 1): string[] {
  const problems: string[] = [];
  if (profile.rps !== undefined && profile.rps * calls > caps.rps) {
    problems.push(
      calls === 1
        ? `${profile.rps} requests per second is over the cap of ${caps.rps} here.`
        : `${profile.rps} runs per second of a flow that makes up to ${calls} calls a run could be ${profile.rps * calls} calls per second, over the cap of ${caps.rps} here.`,
    );
  }
  const concurrency = profileConcurrency(profile, caps);
  if (concurrency > caps.concurrency) {
    problems.push(`${concurrency} calls at once is over the cap of ${caps.concurrency} here.`);
  }
  const durationMs = toMs(profile.duration);
  if (durationMs > caps.durationMs) {
    problems.push(
      `${profile.duration} is longer than the ${caps.durationMs / 1000}s a load test may run here.`,
    );
  }
  if (profile.rampUp !== undefined && toMs(profile.rampUp) > durationMs) {
    problems.push(`The ramp-up (${profile.rampUp}) is longer than the test (${profile.duration}).`);
  }
  return problems;
}

/**
 * A warning when a load would go over a rate limit the service declares: most of its calls would
 * then be refused, which measures the limit rather than the service. A profile of virtual users
 * has no set rate, so any limit is worth a warning.
 */
export function limitWarning(
  profile: LoadProfile,
  limits: Limits | undefined,
  label: string,
): string | undefined {
  if (!limits) return undefined;
  const perSecond = limits.requests / (toMs(limits.window) / 1000);
  const allowance = `${label} allows ${limits.requests} requests per ${limits.window}`;
  if (profile.rps === undefined) {
    return `${allowance}; virtual users call as fast as it answers, so they will likely go over it.`;
  }
  if (profile.rps > perSecond) {
    return `${allowance}: ${profile.rps} per second is over it, so most calls will be refused.`;
  }
  return undefined;
}
