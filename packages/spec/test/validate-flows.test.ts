import { describe, expect, it } from 'vitest';
import { Manifest, validateManifest } from '../src/index.ts';

const nodes = {
  web: { kind: 'frontend', uses: [{ to: 'api', protocol: 'http' }] },
  api: {
    kind: 'service',
    endpoints: {
      'auth.login': { method: 'POST', path: '/auth/login', safe: true },
      'orders.get': { method: 'GET', path: '/orders/{id}' },
      'orders.create': { method: 'POST', path: '/orders' },
    },
    uses: [
      { to: 'db', protocol: 'sql' },
      { to: 'queue', protocol: 'amqp', name: 'events' },
    ],
  },
  worker: { kind: 'worker', uses: [{ to: 'queue', protocol: 'amqp', mode: 'subscribe' }] },
  admin: { kind: 'frontend' },
  db: { kind: 'database' },
  queue: { kind: 'queue' },
};

function check(input: Record<string, unknown>) {
  return validateManifest(Manifest.parse({ version: 1, name: 'shop', nodes, ...input }));
}

describe('validateManifest: flows, tests, auth and issues', () => {
  it('accepts a consistent flow and tests', () => {
    expect(
      check({
        auth: {
          user: {
            type: 'login',
            steps: [{ call: 'api.auth.login', extract: { token: '$.token' } }],
            apply: { header: 'Authorization', value: 'Bearer ${token}' },
          },
        },
        environments: { local: { kind: 'local' } },
        flows: {
          checkout: {
            actor: 'web',
            steps: [
              { id: 'order', call: 'api.orders.create', auth: 'user' },
              { hop: 'api -> queue#events' },
              { hop: 'queue -> worker' },
              { call: 'api:GET /orders/{id}', params: { id: '1' } },
            ],
          },
        },
        tests: {
          up: { type: 'health', target: ['api', 'db'], env: ['local'] },
          smoke: { type: 'smoke', calls: ['api.orders.get'] },
          fast: { type: 'latency', target: 'api.orders.get', auth: 'user' },
          e2e: { type: 'flow', flow: 'checkout' },
          load: { type: 'load', flow: 'checkout', profile: { vus: 2, duration: '5s' } },
        },
        issues: {
          spof: {
            title: 'One database',
            severity: 'medium',
            nodes: ['db'],
            endpoints: ['api.orders.get'],
          },
        },
      }),
    ).toEqual([]);
  });

  it('reports unknown endpoints with a suggestion', () => {
    const [d] = check({ flows: { f: { steps: [{ call: 'api.orders.gett' }] } } });
    expect(d).toMatchObject({
      code: 'SS202',
      path: ['flows', 'f', 'steps', 0, 'call'],
      hint: 'Did you mean "orders.get"?',
    });
  });

  it('warns when a call implies an edge the map lacks', () => {
    const [d] = check({ flows: { f: { actor: 'admin', steps: [{ call: 'api.orders.get' }] } } });
    expect(d).toMatchObject({ code: 'SS210', severity: 'warning' });
    expect(d?.message).toBe(
      'This step calls "api" from "admin", but the map has no edge between them.',
    );
  });

  it('reports hops that do not follow a declared edge', () => {
    const list = check({
      flows: { f: { steps: [{ hop: 'db -> worker' }, { hop: 'api -> queue#audit' }] } },
    });
    expect(list.map((d) => d.code)).toEqual(['SS206', 'SS206']);
  });

  it('reports duplicate step ids and unknown actors, callers and auth', () => {
    const list = check({
      flows: {
        f: {
          actor: 'ghost',
          steps: [
            { id: 'a', call: 'api.orders.get', auth: 'nobody' },
            { id: 'a', call: 'api.orders.get', from: 'phantom' },
          ],
        },
      },
    });
    expect(list.map((d) => d.code).sort()).toEqual(['SS200', 'SS200', 'SS204', 'SS211']);
  });

  it('checks test targets, flows and environments', () => {
    const list = check({
      tests: {
        a: { type: 'health', target: 'apii' },
        b: { type: 'contract', target: 'api.nope' },
        c: { type: 'flow', flow: 'missing', env: ['staging'] },
        d: {
          type: 'load',
          target: 'api.orders.get',
          auth: 'x',
          profile: { rps: 1, duration: '1s' },
        },
      },
    });
    expect(list.map((d) => d.code).sort()).toEqual(['SS200', 'SS202', 'SS203', 'SS204', 'SS205']);
  });

  it('checks login steps and issue pins', () => {
    const list = check({
      auth: {
        user: { type: 'login', steps: [{ call: 'api.signin' }], apply: { cookieJar: true } },
      },
      issues: { i: { title: 'x', severity: 'low', nodes: ['nowhere'] } },
    });
    expect(list.map((d) => d.code).sort()).toEqual(['SS200', 'SS202']);
  });
});
