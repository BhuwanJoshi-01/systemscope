import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import {
  flowSteps,
  judgedLine,
  type LoadTest,
  loadAllowance,
  loadBudget,
  profileLine,
  profileShort,
} from './describe.ts';

const manifest = Manifest.parse({
  version: 1,
  name: 'shop',
  nodes: {
    api: {
      kind: 'service',
      endpoints: {
        list: { method: 'GET', path: '/products' },
        one: { method: 'GET', path: '/products/{id}' },
      },
    },
  },
  flows: {
    browse: {
      label: 'A visitor browses',
      budget: { total: '2s' },
      steps: [
        { id: 'list', call: 'api.list', extract: { first: '$.items[0].id' } },
        { hop: 'api -> api' },
        { wait: '500ms' },
        {
          call: 'api.one',
          params: { id: '${steps.list.first}' },
          until: { status: 200, interval: '1s', timeout: '4s' },
        },
      ],
    },
  },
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
    browsers: { type: 'load', flow: 'browse', profile: { vus: 3, duration: '10s' } },
    crowd: { type: 'load', flow: 'browse', profile: { rps: 10, duration: '10s' } },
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

describe('describing a load of a whole flow', () => {
  const graph = buildGraph(manifest);

  it('counts runs, and says the steps each run goes through', () => {
    expect(profileLine(test('browsers'))).toBe('3 virtual users running it back to back for 10s');
    expect(profileLine(test('crowd'))).toBe('10 runs a second for 10s');
    expect(flowSteps(manifest.flows?.browse, graph)).toBe(
      'GET /products, then a 500ms wait, then GET /products/{id}',
    );
    expect(flowSteps(undefined, graph)).toBe('no calls');
  });

  it("holds each run to the flow's total, unless the test has thresholds", () => {
    const held = loadBudget(test('browsers'), manifest, graph);
    expect(held).toEqual({ budget: { p95: '2s' }, strict: false, of: 'flow' });
    expect(judgedLine(held.budget, held.strict, held.of)).toBe(
      "Held to the flow's budget, p95 2.00s (it fails only 25% past that), with no run failing.",
    );
    expect(loadBudget(test('rate'), manifest, graph).of).toBe('endpoint');
  });

  it('counts every call a run can make against the cap on calls', () => {
    // Up to 1 + 5 calls a run: 10 runs a second could be 60 calls, over the 50 a shared one takes.
    expect(loadAllowance(test('crowd'), 'shared', environments.shared, manifest)).toMatchObject({
      allowed: false,
      reason:
        '10 runs per second of a flow that makes up to 6 calls a run could be 60 calls per second, over the cap of 50 here.',
    });
    expect(loadAllowance(test('crowd'), 'local', environments.local, manifest).allowed).toBe(true);
  });
});
