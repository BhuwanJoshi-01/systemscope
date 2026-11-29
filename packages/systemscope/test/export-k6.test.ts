import { readFileSync } from 'node:fs';
import { parse as parseScript } from '@babel/parser';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { exportK6 } from '../src/export/k6.ts';

const shop = Manifest.parse({
  version: 1,
  name: 'shop',
  vars: { region: 'eu' },
  nodes: {
    api: {
      kind: 'service',
      endpoints: {
        login: {
          method: 'POST',
          path: '/auth/login',
          auth: 'none',
          safe: true,
          body: { email: 'load@example.com', password: '${env:SHOP_PASSWORD}' },
        },
        verify: { method: 'POST', path: '/auth/totp', auth: 'none', safe: true },
        list: { method: 'GET', path: '/products', budget: { p95: '120ms' } },
        get: { method: 'GET', path: '/products/{id}', auth: 'shopper' },
        search: {
          method: 'GET',
          path: '/search',
          auth: 'partner',
          limits: { requests: 60, window: '60s' },
        },
      },
    },
  },
  environments: { local: { kind: 'local', urls: { api: 'http://127.0.0.1:4001/' } } },
  auth: {
    shopper: {
      type: 'login',
      steps: [
        { call: 'api.login', extract: { pending: '$.data.pending', trace: 'header:x-request-id' } },
        {
          call: 'api.verify',
          body: { pending: '${pending}', code: '${totp:file:secrets/totp.json#/secret}' },
          extract: { token: '$.token' },
        },
      ],
      apply: { header: 'Authorization', value: 'Bearer ${token}' },
    },
    partner: { type: 'bearer', token: '${env:PARTNER_TOKEN}' },
  },
  flows: { browse: { steps: [{ call: 'api.list' }] } },
  tests: {
    catalogue: {
      type: 'load',
      target: 'api.list',
      profile: { rps: 50, duration: '20s', rampUp: '5s' },
    },
    product: {
      type: 'load',
      target: 'api.get',
      params: { id: 'DEMO 1' },
      profile: { vus: 10, duration: '30s' },
      thresholds: { p95: '150ms', errorRate: '1%' },
      timeout: '5s',
    },
    search: {
      type: 'load',
      target: 'api.search',
      query: { q: 'red shoes', region: '${vars.region}', at: '${now()}' },
      profile: { rps: 5, maxVus: 3, duration: '10s' },
    },
    journey: { type: 'load', flow: 'browse', profile: { vus: 2, duration: '10s' } },
    smoke: { type: 'smoke', calls: ['api.list'] },
  },
});

/** Parses a script as k6 would load it: an ES module. Throws on a syntax error. */
const program = (script: string) => parseScript(script, { sourceType: 'module' }).program;

/** Every identifier in a script: what would run, as opposed to what is only text. */
function identifiers(script: string): Set<string> {
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const each = node as { type?: string; name?: string };
    if (each.type === 'Identifier' && each.name) names.add(each.name);
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'loc' && key !== 'leadingComments' && key !== 'trailingComments') visit(value);
    }
  };
  visit(program(script));
  return names;
}

describe('k6 export', () => {
  const all = ['catalogue', 'product', 'search', 'journey', 'smoke'];

  it('writes a script k6 can load, the same every time', async () => {
    const { script } = exportK6(shop, buildGraph(shop), all, 'local');
    expect(() => program(script)).not.toThrow();
    expect(exportK6(shop, buildGraph(shop), [...all].reverse(), 'local').script).toBe(script);
    await expect(script).toMatchFileSnapshot('./__snapshots__/k6-shop.js');
  });

  it('keeps secrets out of the script, and says what to pass in', () => {
    const { script, notes } = exportK6(shop, buildGraph(shop), all, 'local');
    expect(script).toContain(
      '// Run it with: k6 run -e PARTNER_TOKEN=… -e SHOP_PASSWORD=… -e TOTP_FILE_SECRETS_TOTP_JSON_SECRET=… <this file>',
    );
    expect(script).toContain('"password": __ENV.SHOP_PASSWORD');
    expect(script).toContain('"Authorization": `Bearer ${__ENV.PARTNER_TOKEN}`');
    expect(notes).toEqual([
      '${totp:file:secrets/totp.json#/secret} cannot be read by k6: pass it with -e TOTP_FILE_SECRETS_TOTP_JSON_SECRET=… (a one-time code).',
      'GET /search allows 60 requests per 60s: 5 per second is over it, so most calls will be refused.',
      'smoke is not a load test in this manifest, so it is left out.',
    ]);
  });

  it('judges a run as SystemScope does', () => {
    const { script } = exportK6(shop, buildGraph(shop), all, 'local');
    // A test's own thresholds are hard limits.
    expect(script).toContain(`"http_req_duration{scenario:product}": ["p(95)<=150"],`);
    expect(script).toContain(`"http_req_failed{scenario:product}": ["rate<=0.01"],`);
    // A budget fails only past its 25% warning band, and with no error rate any failure counts.
    expect(script).toContain(`"http_req_duration{scenario:catalogue}": ["p(95)<=150"],`);
    expect(script).toContain(`"http_req_failed{scenario:catalogue}": ["rate==0"],`);
  });

  it('signs in once in setup(), carrying values from step to step', () => {
    const { script } = exportK6(shop, buildGraph(shop), ['product'], 'local');
    expect(script).toContain('session["shopper"].pending = res1.json("data.pending");');
    expect(script).toContain('session["shopper"].trace = res1.headers["X-Request-Id"];');
    expect(script).toContain('"pending": session["shopper"].pending');
    expect(script).toContain('"Authorization": `Bearer ${session["shopper"].token}`');
    expect(script).toContain('`http://127.0.0.1:4001/products/DEMO%201`');
  });

  it('exports the demo shop’s load test', async () => {
    const demo = Manifest.parse(
      parse(
        readFileSync(
          new URL('../../../examples/demo-shop/systemscope.yaml', import.meta.url),
          'utf8',
        ),
      ),
    );
    const { script, notes } = exportK6(demo, buildGraph(demo), ['catalogue-load'], 'local');
    expect(notes).toEqual([]);
    expect(() => program(script)).not.toThrow();
    await expect(script).toMatchFileSnapshot('./__snapshots__/k6-demo.js');
  });

  it('never lets text from a manifest run as code', () => {
    const hostile = Manifest.parse({
      version: 1,
      name: 'x\nglobalThis.pwnedName = 1; globalThis.pwnedSeparator = 1;',
      nodes: {
        api: {
          kind: 'service',
          endpoints: {
            bad: {
              method: 'GET',
              path: '/a`+globalThis.pwnedPath+`/$${globalThis.pwnedTemplate}/$$${id}/{id}',
              headers: { 'x-a"+pwnedHeader+"': '"+globalThis.pwnedValue+"' },
            },
          },
        },
      },
      environments: {
        local: { kind: 'local', urls: { api: 'http://127.0.0.1:1/`$${globalThis.pwnedBase}`\\' } },
      },
      tests: {
        load: {
          type: 'load',
          target: 'api.bad',
          params: { id: '`$${globalThis.pwnedParam}`' },
          query: { "q'": ['\\`$${globalThis.pwnedQuery}', '${vars.x}'] },
          body: { '"+pwnedKey+"': 'x\n}); globalThis.pwnedBody = 1; ({' },
          profile: { vus: 1, duration: '1s' },
        },
      },
    } as unknown);
    const { script } = exportK6(hostile, buildGraph(hostile), ['load'], 'local');
    const names = [...identifiers(script)];
    expect(names.filter((name) => /pwned/i.test(name))).toEqual([]);
  });

  it('leaves out a test whose placeholders cannot be read, and says why', () => {
    const odd = Manifest.parse({
      version: 1,
      name: 'odd',
      nodes: { api: { kind: 'service', endpoints: { a: { method: 'GET', path: '/a' } } } },
      environments: { local: { kind: 'local', urls: { api: 'http://127.0.0.1:1' } } },
      tests: {
        broken: {
          type: 'load',
          target: 'api.a',
          headers: { 'x-a': '${nope.nope}' },
          profile: { vus: 1, duration: '1s' },
        },
      },
    });
    const { script, notes } = exportK6(odd, buildGraph(odd), ['broken'], 'local');
    expect(notes).toEqual(['broken: Unknown placeholder ${nope.nope}']);
    expect(script).not.toContain('run_broken');
  });

  describe('of a whole flow', () => {
    const flows = Manifest.parse({
      version: 1,
      name: 'flows',
      nodes: {
        api: {
          kind: 'service',
          endpoints: {
            create: { method: 'POST', path: '/orders' },
            one: { method: 'GET', path: '/orders/{id}' },
          },
        },
      },
      environments: { local: { kind: 'local', urls: { api: 'http://127.0.0.1:4401' } } },
      auth: { shopper: { type: 'bearer', token: '${env:SHOP_TOKEN}' } },
      flows: {
        checkout: {
          budget: { total: '3s' },
          steps: [
            {
              id: 'order',
              call: 'api.create',
              auth: 'shopper',
              body: { ref: '${uuid()}' },
              expect: { status: 201 },
              extract: { id: '$.id' },
            },
            { wait: '500ms' },
            { hop: 'api -> api' },
            {
              id: 'paid',
              call: 'api.one',
              auth: 'shopper',
              params: { id: '${steps.order.id}' },
              until: {
                body: { '$.status': 'paid', '$.tries': { lt: 5 } },
                interval: '200ms',
                timeout: '2s',
              },
              expect: { status: [200, 203], body: { '$.total': { gt: 0 } } },
            },
          ],
        },
      },
      tests: {
        shoppers: { type: 'load', flow: 'checkout', profile: { rps: 2, duration: '10s' } },
        strict: {
          type: 'load',
          flow: 'checkout',
          profile: { vus: 1, duration: '5s' },
          thresholds: { p95: '2s', errorRate: '5%' },
        },
      },
    } as unknown);
    const graph = buildGraph(flows);

    it('runs every step in order, passing on what earlier steps saved', () => {
      const { script, notes } = exportK6(flows, graph, ['shoppers'], 'local');
      expect(() => program(script)).not.toThrow();
      expect(script).toContain('import { check, sleep } from "k6";');
      expect(script).toContain('const runsFailed = new Rate("runs_failed");');
      expect(script).toContain('export function run_shoppers(session) {');
      // The order's id, saved by the first step, fills the second step's address.
      expect(script).toContain('steps["order"] = { "id": res.json("id") };');
      expect(script).toContain('/orders/${encodeURIComponent(steps["order"]["id"])}');
      expect(script).toContain('sleep(0.5);');
      // until: up to 11 tries, 200ms apart, for as long as the body is not as wanted.
      expect(script).toContain(
        'if ((res.json("status") === "paid") && (res.json("tries") < 5)) break;',
      );
      expect(script).toContain('if (tries >= 11) { runsFailed.add(1); return; }');
      expect(script).toContain('sleep(0.2);');
      expect(script).toContain(
        'if (!check(res, { "shoppers: paid answers as expected": (r) => [200,203].includes(r.status) })) { runsFailed.add(1); return; }',
      );
      expect(script).toContain('"Authorization": `Bearer ${__ENV.SHOP_TOKEN}`');
      expect(notes).toEqual([
        'shoppers: step paid has its status checked in k6, not its other checks.',
      ]);
    });

    it('judges whole runs as SystemScope does', () => {
      const budgeted = exportK6(flows, graph, ['shoppers'], 'local').script;
      // The flow's total, with the budget's warning band: runs fail only 25% past it.
      expect(budgeted).toContain('"iteration_duration{scenario:shoppers}": ["p(95)<=3750"],');
      expect(budgeted).toContain('"runs_failed{scenario:shoppers}": ["rate==0"],');
      const strict = exportK6(flows, graph, ['strict'], 'local').script;
      expect(strict).toContain('"iteration_duration{scenario:strict}": ["p(95)<=2000"],');
      expect(strict).toContain('"runs_failed{scenario:strict}": ["rate<=0.05"],');
    });

    it('never lets text from a flow run as code', () => {
      const hostile = Manifest.parse({
        version: 1,
        name: 'x',
        nodes: { api: { kind: 'service', endpoints: { a: { method: 'GET', path: '/a/{id}' } } } },
        environments: { local: { kind: 'local', urls: { api: 'http://127.0.0.1:1' } } },
        flows: {
          f: {
            steps: [
              {
                id: 'first',
                call: 'api.a',
                params: { id: '1' },
                extract: { x: '$["a); globalThis.pwnedPath = (1"]' },
              },
              {
                call: 'api.a',
                params: { id: '${steps.first.x}' },
                until: {
                  body: { '$["s); globalThis.pwnedKey = (1"]': '"); globalThis.pwnedValue = ("' },
                },
              },
            ],
          },
        },
        tests: { load: { type: 'load', flow: 'f', profile: { vus: 1, duration: '1s' } } },
      } as unknown);
      const { script } = exportK6(hostile, buildGraph(hostile), ['load'], 'local');
      expect([...identifiers(script)].filter((name) => /pwned/i.test(name))).toEqual([]);
    });

    it('says what it cannot carry over, and leaves out a flow that is not there', () => {
      const missing = Manifest.parse({
        version: 1,
        name: 'm',
        nodes: { api: { kind: 'service' } },
        flows: { f: { steps: [{ hop: 'api -> api' }] } },
        tests: { load: { type: 'load', flow: 'gone', profile: { vus: 1, duration: '1s' } } },
        environments: { local: { kind: 'local', urls: { api: 'http://127.0.0.1:1' } } },
      } as unknown);
      const { script, notes } = exportK6(missing, buildGraph(missing), ['load'], 'local');
      expect(notes).toEqual(['load: there is no flow gone.']);
      expect(script).not.toContain('run_load');
    });
  });
});
