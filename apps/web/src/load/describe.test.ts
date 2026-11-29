import { Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { judgedLine, type LoadTest, loadAllowance, profileLine, profileShort } from './describe.ts';

const manifest = Manifest.parse({
  version: 1,
  name: 'shop',
  nodes: { api: { kind: 'service', endpoints: { list: { method: 'GET', path: '/products' } } } },
  environments: {
    local: { kind: 'local', urls: { api: 'http://127.0.0.1:4001' } },
    shared: { kind: 'staging', urls: { api: 'http://10.0.0.5' } },
    slow: { kind: 'local', urls: { api: 'http://127.0.0.1:4001' }, limits: { rps: 20 } },
    closed: { kind: 'staging', allowLoad: false, urls: { api: 'http://10.0.0.5' } },
    prod: { kind: 'production', urls: { api: 'https://api.example.com' } },
  },
  tests: {
    rate: {
      type: 'load',
      target: 'api.list',
      profile: { rps: 50, duration: '15s', rampUp: '3s', maxVus: 20 },
    },
    users: { type: 'load', target: 'api.list', profile: { vus: 1, duration: '1m' } },
    local: {
      type: 'load',
      target: 'api.list',
      env: ['local'],
      profile: { rps: 5, duration: '5s' },
    },
  },
});
const test = (id: string) => manifest.tests?.[id] as LoadTest;
const environments = manifest.environments ?? {};

describe('describing a load test', () => {
  it('says what it asks for, with durations as written', () => {
    expect(profileLine(test('rate'))).toBe(
      '50 calls a second for 15s, after a 3s ramp-up, at most 20 at once',
    );
    expect(profileLine(test('users'))).toBe('1 virtual user calling back to back for 1m');
    expect(profileShort(test('rate'))).toBe('50/s for 15s');
    expect(profileShort(test('users'))).toBe('1 user for 1m');
  });

  it('says what it is judged on', () => {
    expect(judgedLine({ p95: '150ms', errorRate: '1%' }, true)).toBe(
      'Passes with p95 at most 150ms and at most 1% of calls failing.',
    );
    expect(judgedLine({ p95: '120ms' }, false)).toBe(
      "Held to the endpoint's budget, p95 120ms (it fails only 25% past that), with no call failing.",
    );
    expect(judgedLine(undefined, false)).toBe('Passes with no call failing.');
  });

  it('says ahead whether the environment allows it, as the runner will', () => {
    expect(loadAllowance(test('rate'), 'local', environments.local)).toEqual({
      allowed: true,
      caps: 'Here a load may reach 2,000 calls a second, 500 at once, for 10m.',
    });
    // Shared environments have lower caps; 50 a second is right at them.
    expect(loadAllowance(test('rate'), 'shared', environments.shared)).toEqual({
      allowed: true,
      caps: 'Here a load may reach 50 calls a second, 20 at once, for 2m.',
    });
    expect(loadAllowance(test('rate'), 'slow', environments.slow)).toMatchObject({
      allowed: false,
      reason: '50 requests per second is over the cap of 20 here.',
    });
    expect(loadAllowance(test('rate'), 'closed', environments.closed)).toEqual({
      allowed: false,
      reason: 'closed does not allow load tests (allowLoad: false).',
    });
    expect(loadAllowance(test('rate'), 'prod', environments.prod)).toEqual({
      allowed: false,
      reason:
        'prod is production: load tests never run there. Export the test to k6 and run it with care.',
    });
    expect(loadAllowance(test('local'), 'shared', environments.shared)).toEqual({
      allowed: false,
      reason: 'This test runs only in local.',
    });
    expect(loadAllowance(test('rate'), 'nowhere', undefined)).toEqual({
      allowed: false,
      reason: 'There is no environment nowhere.',
    });
  });
});
