import { lookup as dnsLookup } from 'node:dns';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NO_AUTH } from '../src/engine/auth.ts';
import type { CallParts } from '../src/engine/build-request.ts';
import { renderWithHoles } from '../src/engine/holes.ts';
import { generateFlowLoad, type LoadCallStep, type LoadFlowStep } from '../src/load/flow.ts';
import type { LoadSecond } from '../src/load/schedule.ts';

let server: Server;
let base = '';
/** Every call the shop got: method, path and body. */
const calls: { method: string; path: string; body: string }[] = [];
const orders = new Map<number, number>();

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await bodyOf(req);
    const path = req.url ?? '/';
    calls.push({ method: req.method ?? 'GET', path, body });
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const order = /^\/orders\/(\d+)$/.exec(path);
    if (req.method === 'POST' && path === '/orders') {
      const id = orders.size + 1;
      orders.set(id, 0);
      json(201, { id, status: 'pending', ref: JSON.parse(body).ref });
    } else if (order) {
      const id = Number(order[1]);
      const polls = orders.get(id);
      if (polls === undefined) return json(404, { error: 'no such order' });
      orders.set(id, polls + 1);
      json(200, { id, status: polls >= 2 ? 'paid' : 'pending' });
    } else if (path === '/fail') json(500, { error: 'down' });
    else if (path === '/next') json(200, { next: '@elsewhere.example/x' });
    else if (path === '/big') json(200, { x: 'y'.repeat(300 * 1024) });
    else if (path === '/hang') return;
    else json(200, { ok: true });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  calls.length = 0;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(() => resolve(null)));
});

/** A call step, rendered with holes as the runner prepares it. */
async function call(
  id: string,
  method: string,
  path: string,
  parts: Partial<Pick<CallParts, 'params' | 'query' | 'headers' | 'body'>> = {},
  extra: Partial<LoadCallStep> = {},
): Promise<LoadCallStep> {
  const raw = {
    base,
    path,
    params: parts.params ?? {},
    query: parts.query ?? {},
    headers: parts.headers ?? {},
    ...(parts.body !== undefined ? { body: parts.body } : {}),
  };
  const { value, holes } = await renderWithHoles(raw, { vars: {}, secret: async () => '' });
  return {
    kind: 'call',
    id,
    label: `${method} ${path}`,
    method,
    parts: value as CallParts,
    holes,
    auth: NO_AUTH,
    host: new URL(base).host,
    ...extra,
  };
}

const sum = (seconds: LoadSecond[], key: 'sent' | 'done' | 'errors' | 'dropped') =>
  seconds.reduce((total, second) => total + second[key], 0);
const counts = (seconds: LoadSecond[], key: 'statuses' | 'failures') => {
  const all: Record<string, number> = {};
  for (const second of seconds) {
    for (const [name, count] of Object.entries(second[key] ?? {})) {
      all[name] = (all[name] ?? 0) + count;
    }
  }
  return all;
};
const stepDone = (seconds: LoadSecond[], id: string) =>
  seconds.reduce((total, second) => total + (second.steps?.[id]?.done ?? 0), 0);

async function load(steps: LoadFlowStep[], options = {}, signal?: AbortSignal) {
  return generateFlowLoad(
    { steps },
    { model: { vus: 2 }, durationMs: 600, ...options },
    () => {},
    signal,
  );
}

describe('a flow under load', () => {
  it('runs the flow again and again, each run with its own values', async () => {
    const result = await load([
      await call(
        'create',
        'POST',
        '/orders',
        { body: { ref: '${uuid()}' } },
        { expect: { status: 201 }, extract: { id: '$.id' } },
      ),
      await call(
        'paid',
        'GET',
        '/orders/{id}',
        { params: { id: '${steps.create.id}' } },
        {
          until: { expect: { body: { '$.status': 'paid' } }, intervalMs: 10, timeoutMs: 2000 },
          expect: { status: 200 },
        },
      ),
    ]);
    const runs = sum(result.seconds, 'done');
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(sum(result.seconds, 'errors')).toBe(0);
    expect(counts(result.seconds, 'statuses')).toEqual({ passed: runs });
    // Each run created its own order, with its own reference, and polled that order until paid.
    const created = calls.filter((c) => c.method === 'POST');
    expect(new Set(created.map((c) => JSON.parse(c.body).ref)).size).toBe(created.length);
    const polled = new Set(calls.filter((c) => c.method === 'GET').map((c) => c.path));
    expect(polled.size).toBe(created.length);
    expect(stepDone(result.seconds, 'create')).toBe(created.length);
    expect(stepDone(result.seconds, 'paid')).toBeGreaterThanOrEqual(3 * runs);
  });

  it('stops a run at the first step that fails, and says which and why', async () => {
    const result = await load([
      await call('down', 'GET', '/fail'),
      await call('after', 'GET', '/ok'),
    ]);
    const runs = sum(result.seconds, 'done');
    expect(runs).toBeGreaterThan(0);
    expect(sum(result.seconds, 'errors')).toBe(runs);
    expect(counts(result.seconds, 'failures')).toEqual({ 'down: it answered 500': runs });
    expect(calls.some((c) => c.path === '/ok')).toBe(false);
  });

  it('says what a check was about, never what the answer held', async () => {
    const result = await load([
      await call(
        'create',
        'POST',
        '/orders',
        { body: { ref: 'secret-ref' } },
        {
          expect: { status: 201, body: { '$.ref': 'something-else' } },
        },
      ),
    ]);
    const reasons = Object.keys(counts(result.seconds, 'failures'));
    expect(reasons).toEqual(['create: $.ref did not match']);
    expect(JSON.stringify(result.seconds)).not.toContain('secret-ref');
  });

  it('fails a run whose step needs a value an earlier step did not save', async () => {
    const result = await load([
      await call('create', 'POST', '/orders', { body: { ref: 'r' } }),
      await call('read', 'GET', '/orders/{id}', { params: { id: '${steps.create.id}' } }),
    ]);
    expect(Object.keys(counts(result.seconds, 'failures'))).toEqual([
      'read: Step create has not run yet, so ${steps.create.id} has no value.',
    ]);
  });

  it('never lets a filled-in address lead to another host', async () => {
    const asked: string[] = [];
    const lookup: LookupFunction = (hostname, options, callback) => {
      asked.push(hostname);
      dnsLookup(hostname, options, callback);
    };
    const next = await call('next', 'GET', '/next', {}, { extract: { to: '$.next' } });
    const jump = await call('jump', 'GET', '${steps.next.to}');
    const result = await generateFlowLoad(
      { steps: [next, jump] },
      { model: { vus: 1 }, durationMs: 200 },
      () => {},
      undefined,
      lookup,
    );
    expect(Object.keys(counts(result.seconds, 'failures'))).toEqual([
      `jump: it would have gone to elsewhere.example, not ${new URL(base).host}`,
    ]);
    expect(asked).not.toContain('elsewhere.example');
  });

  it('keeps no answer too big to check', async () => {
    const result = await load([await call('big', 'GET', '/big', {}, { extract: { x: '$.x' } })], {
      durationMs: 200,
      model: { vus: 1 },
    });
    expect(Object.keys(counts(result.seconds, 'failures'))).toEqual([
      'big: its answer was over 256 kB, too big to check',
    ]);
  });

  it('waits between steps, and times each run from when it was due', async () => {
    const result = await load(
      [{ kind: 'wait', id: 'pause', ms: 120 }, await call('ok', 'GET', '/ok')],
      {
        model: { vus: 1 },
        durationMs: 400,
      },
    );
    const times = result.seconds.flatMap((second) => second.latencies);
    expect(times.length).toBeGreaterThan(0);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(115);
  });

  it('starts runs at a rate', async () => {
    const result = await load([await call('ok', 'GET', '/ok')], {
      model: { rps: 20, maxVus: 10 },
      durationMs: 1000,
    });
    expect(sum(result.seconds, 'sent')).toBeGreaterThanOrEqual(17);
    expect(sum(result.seconds, 'sent')).toBeLessThanOrEqual(23);
  });

  it('cuts off runs in flight after a cancel, without counting them as failures', async () => {
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 150);
    const began = Date.now();
    const result = await load(
      [await call('hang', 'GET', '/hang'), await call('after', 'GET', '/ok')],
      { durationMs: 10_000, drainMs: 100 },
      cancel.signal,
    );
    expect(Date.now() - began).toBeLessThan(1000);
    expect(result.cancelled).toBe(true);
    expect(counts(result.seconds, 'statuses')).toEqual({ cancelled: 2 });
    expect(sum(result.seconds, 'errors')).toBe(0);
    expect(calls.some((c) => c.path === '/ok')).toBe(false);
  });
});
