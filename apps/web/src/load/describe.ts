import {
  type Budget,
  checkLoadProfile,
  type Environment,
  formatMs,
  loadPermission,
  type Test,
  toMs,
  toShare,
} from '@systemscope/spec';

export type LoadTest = Extract<Test, { type: 'load' }>;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en')} ${count === 1 ? one : many}`;

/**
 * What a load test asks for, in a line, with durations as the manifest writes them: "50 calls a
 * second for 15s, after a 3s ramp-up".
 */
export function profileLine(test: LoadTest): string {
  const { profile } = test;
  const load =
    profile.rps !== undefined
      ? `${plural(profile.rps, 'call')} a second`
      : `${plural(profile.vus ?? 1, 'virtual user')} calling back to back`;
  const ramp = profile.rampUp ? `, after a ${profile.rampUp} ramp-up` : '';
  const slots =
    profile.rps !== undefined && profile.maxVus !== undefined
      ? `, at most ${profile.maxVus.toLocaleString('en')} at once`
      : '';
  return `${load} for ${profile.duration}${ramp}${slots}`;
}

/** A load test in a few words, for a list: "50/s for 15s", "10 users for 1m". */
export function profileShort(test: LoadTest): string {
  const { profile } = test;
  const load =
    profile.rps !== undefined
      ? `${profile.rps.toLocaleString('en')}/s`
      : plural(profile.vus ?? 1, 'user');
  return `${load} for ${profile.duration}`;
}

/**
 * What a run is judged on, in a line. A test's own thresholds are hard limits; an endpoint's
 * budget fails only past its warning band. Without an error rate, any failed call fails it.
 */
export function judgedLine(budget: Budget | undefined, strict: boolean): string {
  const timing = (['p50', 'p95', 'p99'] as const).flatMap((key) => {
    const limit = budget?.[key];
    return limit === undefined ? [] : [`${key} ${formatMs(toMs(limit))}`];
  });
  const failing =
    budget?.errorRate !== undefined
      ? `at most ${Math.round(toShare(budget.errorRate) * 1000) / 10}% of calls failing`
      : 'no call failing';
  if (strict) {
    return timing.length > 0
      ? `Passes with ${timing.map((each) => each.replace(' ', ' at most ')).join(', ')} and ${failing}.`
      : `Passes with ${failing}.`;
  }
  return timing.length > 0
    ? `Held to the endpoint's budget, ${timing.join(', ')} (it fails only 25% past that), with ${failing}.`
    : `Passes with ${failing}.`;
}

/** Whether a load test may run in an environment, as the runner will decide, and why not. */
export interface LoadAllowance {
  allowed: boolean;
  /** Why it may not, or what holds it back here. */
  reason?: string;
  /** What the environment allows, in a line, when it allows load at all. */
  caps?: string;
}

/**
 * What the runner will say about running a load test here, worked out ahead so the page can say
 * it before anyone presses Run. Hosts are taken as private: the runner checks them for real, and
 * a run it refuses for a public host says so.
 */
export function loadAllowance(
  test: LoadTest,
  env: string,
  environment: Environment | undefined,
): LoadAllowance {
  if (!environment) return { allowed: false, reason: `There is no environment ${env}.` };
  if (test.env && !test.env.includes(env)) {
    return { allowed: false, reason: `This test runs only in ${test.env.join(', ')}.` };
  }
  const permission = loadPermission(environment, env, true);
  if (!permission.allowed) return { allowed: false, reason: permission.reason };
  const { caps } = permission;
  const line = `Here a load may reach ${plural(caps.rps, 'call')} a second, ${caps.concurrency.toLocaleString('en')} at once, for ${formatMs(caps.durationMs)}.`;
  const problems = checkLoadProfile(test.profile, caps);
  if (problems.length > 0) return { allowed: false, reason: problems.join(' '), caps: line };
  return { allowed: true, caps: line };
}
