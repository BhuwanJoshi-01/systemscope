import { describe, expect, it } from 'vitest';
import {
  callsPerRun,
  checkLoadProfile,
  LOCAL_LOAD_CAPS,
  limitWarning,
  loadPermission,
  SHARED_LOAD_CAPS,
  untilTries,
} from '../src/load.ts';
import type { Environment } from '../src/schema/environment.ts';

const env = (fields: Partial<Environment>) => fields as Environment;

describe('where load tests may run', () => {
  it('never in production', () => {
    expect(loadPermission(env({ kind: 'production', allowLoad: true }), 'prod', true)).toEqual({
      allowed: false,
      reason:
        'prod is production: load tests never run there. Export the test to k6 and run it with care.',
    });
  });

  it('on this machine within the generator caps, without asking, lowered by the limits set', () => {
    expect(loadPermission(env({ kind: 'local' }), 'local', true)).toEqual({
      allowed: true,
      caps: LOCAL_LOAD_CAPS,
      confirm: false,
    });
    expect(
      loadPermission(env({ kind: 'local', limits: { rps: 100, duration: '30s' } }), 'local', true),
    ).toEqual({
      allowed: true,
      caps: { rps: 100, concurrency: 500, durationMs: 30_000 },
      confirm: false,
    });
    expect(loadPermission(env({ kind: 'local', allowLoad: false }), 'local', true)).toEqual({
      allowed: false,
      reason: 'local does not allow load tests (allowLoad: false).',
    });
  });

  it('counts an environment called local as local only when its hosts are', () => {
    // The manifest says what kind it is: a public host makes it a shared one for loads.
    expect(loadPermission(env({ kind: 'local' }), 'local', false)).toMatchObject({
      allowed: false,
    });
    expect(loadPermission(env({ kind: 'local', allowLoad: true }), 'local', false)).toMatchObject({
      allowed: true,
      caps: SHARED_LOAD_CAPS,
      confirm: true,
    });
  });

  it('elsewhere gently and after asking, and only on private hosts unless allowed', () => {
    expect(loadPermission(env({ kind: 'staging' }), 'test', true)).toEqual({
      allowed: true,
      caps: SHARED_LOAD_CAPS,
      confirm: true,
    });
    const shared = loadPermission(env({ kind: 'staging' }), 'test', false);
    expect(shared.allowed).toBe(false);
    expect(shared.allowed === false && shared.reason).toContain('set allowLoad: true');
    expect(loadPermission(env({ kind: 'staging', allowLoad: true }), 'test', false)).toMatchObject({
      allowed: true,
    });
    // Limits only ever lower the caps.
    expect(
      loadPermission(env({ kind: 'staging', limits: { rps: 500, concurrency: 5 } }), 'test', true),
    ).toMatchObject({ caps: { rps: 50, concurrency: 5 } });
  });
});

describe('a load profile against the caps', () => {
  const caps = { rps: 100, concurrency: 20, durationMs: 60_000 };
  it('fits, or says what does not', () => {
    expect(checkLoadProfile({ rps: 50, duration: '30s', maxVus: 10 }, caps)).toEqual([]);
    expect(checkLoadProfile({ rps: 200, duration: '2m', rampUp: '3m', maxVus: 50 }, caps)).toEqual([
      '200 requests per second is over the cap of 100 here.',
      '50 calls at once is over the cap of 20 here.',
      '2m is longer than the 60s a load test may run here.',
      'The ramp-up (3m) is longer than the test (2m).',
    ]);
    expect(checkLoadProfile({ vus: 30, duration: '10s' }, caps)).toEqual([
      '30 calls at once is over the cap of 20 here.',
    ]);
  });
});

describe("a service's own rate limit", () => {
  const limits = { requests: 20, window: '60s' };
  it('warns when a load would go over it', () => {
    expect(limitWarning({ rps: 5, duration: '10s' }, undefined, 'POST /login')).toBeUndefined();
    expect(limitWarning({ rps: 0.2, duration: '10s' }, limits, 'POST /login')).toBeUndefined();
    expect(limitWarning({ rps: 5, duration: '10s' }, limits, 'POST /login')).toBe(
      'POST /login allows 20 requests per 60s: 5 per second is over it, so most calls will be refused.',
    );
    expect(limitWarning({ vus: 2, duration: '10s' }, limits, 'POST /login')).toBe(
      'POST /login allows 20 requests per 60s; virtual users call as fast as it answers, so they will likely go over it.',
    );
  });
});

describe('the calls one run of a flow makes', () => {
  it('counts every try an until allows', () => {
    expect(untilTries({})).toBe(31);
    expect(untilTries({ interval: '1s', timeout: '5s' })).toBe(6);
    expect(untilTries({ interval: '10s', timeout: '2s' })).toBe(1);
  });

  it('counts call steps only, with their tries', () => {
    const flow = {
      steps: [
        { call: 'api.orders.create' },
        { hop: 'api -> queue' },
        { wait: '1s' },
        { call: 'api.orders.get', until: { interval: '100ms', timeout: '1s' } },
      ],
    } as const;
    expect(callsPerRun(flow as never)).toBe(12);
  });

  it('holds a flow loaded at a rate to the cap on calls', () => {
    const profile = { rps: 5, duration: '10s' };
    expect(checkLoadProfile(profile, SHARED_LOAD_CAPS, 12)).toEqual([
      '5 runs per second of a flow that makes up to 12 calls a run could be 60 calls per second, over the cap of 50 here.',
    ]);
    expect(checkLoadProfile({ ...profile, rps: 4 }, SHARED_LOAD_CAPS, 12)).toEqual([]);
    // Virtual users make one call at a time each, so only their number is capped.
    expect(checkLoadProfile({ vus: 5, duration: '10s' }, SHARED_LOAD_CAPS, 12)).toEqual([]);
  });
});
