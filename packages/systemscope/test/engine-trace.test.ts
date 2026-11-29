import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph, Manifest } from '@systemscope/spec';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CallEngine } from '../src/engine/call-engine.ts';
import { TestRunner } from '../src/engine/tests.ts';
import { Redactor } from '../src/secrets/redact.ts';
import { TotpLedger } from '../src/secrets/totp-ledger.ts';

let server: Server;
let base = '';
let dir = '';
/** The traceparent header of each request the service received, by path. */
let seen: { path: string; traceparent: string | undefined }[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ss-trace-'));
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? '', traceparent: req.headers.traceparent as string | undefined });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(() => resolve(null)));
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  seen = [];
});

const THEIRS = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

function setup() {
  const manifest = Manifest.parse({
    version: 1,
    name: 'trace',
    nodes: {
      api: {
        kind: 'service',
        health: { skip: true },
        endpoints: {
          a: { method: 'GET', path: '/a' },
          b: { method: 'GET', path: '/b' },
          own: { method: 'GET', path: '/own', headers: { traceparent: THEIRS } },
        },
      },
    },
    flows: { journey: { steps: [{ call: 'api.a' }, { call: 'api.b' }] } },
    environments: {
      local: { kind: 'local', urls: { api: base } },
      quiet: { kind: 'local', urls: { api: base }, propagateTrace: false },
      shared: { kind: 'staging', urls: { api: base } },
      traced: { kind: 'staging', urls: { api: base }, propagateTrace: true },
    },
    tests: {
      journey: { type: 'flow', flow: 'journey' },
      smoke: { type: 'smoke', calls: ['api.a'] },
      own: { type: 'smoke', calls: ['api.own'] },
      fast: { type: 'latency', target: 'api.a', samples: 3, warmup: 0 },
    },
  });
  const graph = buildGraph(manifest);
  const engine = new CallEngine({
    manifest,
    graph,
    manifestDir: dir,
    projectRoot: dir,
    trusted: true,
    allowFiles: [],
    redactor: new Redactor(),
    ledger: new TotpLedger(),
    processEnv: {},
  });
  return {
    engine,
    tests: new TestRunner(engine, manifest, graph, { projectRoot: dir, manifestDir: dir }),
  };
}

describe('trace context on calls', () => {
  it("sends each step of a run with the run's trace and a span of its own", async () => {
    const run = await setup().tests.run('journey', { env: 'local' });
    expect(run.status).toBe('passed');
    expect(run.traceId).toMatch(/^[0-9a-f]{32}$/);
    const [first, second] = run.steps;
    expect(first?.trace?.traceId).toBe(run.traceId);
    expect(second?.trace?.traceId).toBe(run.traceId);
    expect(first?.trace?.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(first?.trace?.spanId).not.toBe(second?.trace?.spanId);
    // What the service received: W3C traceparent, sampled, parented on each step's span.
    expect(seen).toEqual([
      { path: '/a', traceparent: `00-${run.traceId}-${first?.trace?.spanId}-01` },
      { path: '/b', traceparent: `00-${run.traceId}-${second?.trace?.spanId}-01` },
    ]);
  });

  it('traces smoke calls and calls from the Console too', async () => {
    const { engine, tests } = setup();
    const smoke = await tests.run('smoke', { env: 'local' });
    expect(seen[0]?.traceparent).toBe(`00-${smoke.traceId}-${smoke.steps[0]?.trace?.spanId}-01`);
    const outcome = await engine.call({ env: 'local', endpoint: 'api.b' });
    if (outcome.kind !== 'done') throw new Error(outcome.kind);
    expect(outcome.run.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(seen[1]?.traceparent).toBe(
      `00-${outcome.run.traceId}-${outcome.run.steps[0]?.trace?.spanId}-01`,
    );
  });

  it('sends none where the environment does not want it: by default, anywhere but here', async () => {
    const { tests } = setup();
    for (const env of ['shared', 'quiet']) {
      const run = await tests.run('journey', { env });
      expect(run.traceId, env).toBeUndefined();
      expect(
        run.steps.some((step) => step.trace),
        env,
      ).toBe(false);
    }
    expect(seen.map((each) => each.traceparent)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const asked = await tests.run('journey', { env: 'traced' });
    expect(asked.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(seen.at(-1)?.traceparent).toMatch(new RegExp(`^00-${asked.traceId}-[0-9a-f]{16}-01$`));
  });

  it("leaves a call's own traceparent alone, and does not claim its spans", async () => {
    const run = await setup().tests.run('own', { env: 'local' });
    expect(seen).toEqual([{ path: '/own', traceparent: THEIRS }]);
    expect(run.steps[0]?.trace).toBeUndefined();
  });

  it('does not trace the many calls of a latency test', async () => {
    const run = await setup().tests.run('fast', { env: 'local' });
    expect(run.status).toBe('passed');
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((each) => each.traceparent === undefined)).toBe(true);
  });
});
