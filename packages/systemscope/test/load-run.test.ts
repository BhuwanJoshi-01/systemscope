import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NO_AUTH } from '../src/engine/auth.ts';
import type { CallParts } from '../src/engine/build-request.ts';
import { renderWithHoles } from '../src/engine/holes.ts';
import type { LoadCallStep, LoadFlow } from '../src/load/flow.ts';
import type { LoadSecond } from '../src/load/generator.ts';
import { startFlowLoad, startLoad } from '../src/load/run.ts';

let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/hang') return;
    res.writeHead(req.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' });
    res.end(req.url === '/orders' ? '{"id":7}' : '{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(() => resolve(null)));
});

describe('a load test in its own thread', () => {
  it('reports each second as it ends, then how it went', async () => {
    const seconds: LoadSecond[] = [];
    const run = startLoad(
      { url: `${base}/fast`, method: 'GET', headers: {} },
      { model: { rps: 40, maxVus: 10 }, durationMs: 1200 },
      (second) => seconds.push(second),
    );
    const outcome = await run.done;
    expect(outcome).toMatchObject({ ok: true, cancelled: false });
    expect(seconds.map((s) => s.second).slice(0, 2)).toEqual([0, 1]);
    const sent = seconds.reduce((sum, s) => sum + s.sent, 0);
    expect(sent).toBeGreaterThanOrEqual(45);
    expect(sent).toBeLessThanOrEqual(51);
  });

  it('stops within its drain when cancelled', async () => {
    const run = startLoad(
      { url: `${base}/hang`, method: 'GET', headers: {} },
      { model: { vus: 3 }, durationMs: 10_000, drainMs: 200 },
      () => {},
    );
    const began = Date.now();
    setTimeout(() => run.cancel(), 150);
    expect(await run.done).toMatchObject({ ok: true, cancelled: true });
    expect(Date.now() - began).toBeLessThan(1500);
  });

  it('says why when it cannot run at all', async () => {
    const run = startLoad(
      { url: 'not a url', method: 'GET', headers: {} },
      { model: { vus: 1 }, durationMs: 100 },
      () => {},
    );
    const outcome = await run.done;
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.error).toMatch(/Invalid URL/);
  });
});

describe('a flow load in its own thread', () => {
  /** A step prepared as the runner prepares it, for a host the test names. */
  async function step(
    id: string,
    method: string,
    path: string,
    host: string,
    extra: Partial<LoadCallStep> & { params?: Record<string, unknown> } = {},
  ): Promise<LoadCallStep> {
    const { params, ...rest } = extra;
    const raw = { base: `http://${host}`, path, params: params ?? {}, query: {}, headers: {} };
    const { value, holes } = await renderWithHoles(raw, { vars: {}, secret: async () => '' });
    return {
      kind: 'call',
      id,
      label: `${method} ${path}`,
      method,
      parts: value as CallParts,
      holes,
      auth: NO_AUTH,
      host,
      ...rest,
    };
  }

  const sum = (seconds: LoadSecond[], key: 'done' | 'errors') =>
    seconds.reduce((total, second) => total + second[key], 0);

  it('runs a whole flow, reaching only the addresses it was given', async () => {
    const host = `shop.internal:${new URL(base).port}`;
    const flow: LoadFlow = {
      steps: [
        await step('create', 'POST', '/orders', host, { extract: { id: '$.id' } }),
        await step('read', 'GET', '/orders/{id}', host, { params: { id: '${steps.create.id}' } }),
      ],
      addresses: { 'shop.internal': [{ address: '127.0.0.1', family: 4 }] },
    };
    const seconds: LoadSecond[] = [];
    const outcome = await startFlowLoad(flow, { model: { vus: 2 }, durationMs: 500 }, (second) =>
      seconds.push(second),
    ).done;
    expect(outcome).toMatchObject({ ok: true, cancelled: false });
    const runs = sum(seconds, 'done');
    expect(runs).toBeGreaterThan(2);
    expect(sum(seconds, 'errors')).toBe(0);
    const read = seconds.reduce((total, second) => total + (second.steps?.read?.done ?? 0), 0);
    expect(read).toBe(runs);
  });

  it('cannot reach a name it was not given addresses for', async () => {
    const port = new URL(base).port;
    const flow: LoadFlow = {
      steps: [await step('other', 'GET', '/x', `elsewhere.internal:${port}`)],
      addresses: { 'shop.internal': [{ address: '127.0.0.1', family: 4 }] },
    };
    const seconds: LoadSecond[] = [];
    const outcome = await startFlowLoad(flow, { model: { vus: 1 }, durationMs: 300 }, (second) =>
      seconds.push(second),
    ).done;
    expect(outcome).toMatchObject({ ok: true });
    expect(sum(seconds, 'done')).toBeGreaterThan(0);
    expect(sum(seconds, 'errors')).toBe(sum(seconds, 'done'));
    const reasons = new Set(seconds.flatMap((second) => Object.keys(second.failures ?? {})));
    expect([...reasons]).toEqual(['other: it got no answer']);
  });
});
