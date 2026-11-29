import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateLoad, type LoadSecond } from '../src/load/generator.ts';

let server: Server;
let base = '';
let current = 0;
let most = 0;
/** Calls that reached /host-check: none should. */
let hostChecks = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/host-check') hostChecks++;
    current++;
    most = Math.max(most, current);
    const answer = (status: number) => {
      current--;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    };
    if (req.url === '/slow') setTimeout(() => answer(200), 100);
    else if (req.url === '/fail') answer(500);
    else if (req.url === '/hang') req.on('close', () => current--);
    else answer(200);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(() => resolve(null)));
});

const get = (path: string) => ({ url: `${base}${path}`, method: 'GET', headers: {} });
const total = (seconds: LoadSecond[], key: 'sent' | 'done' | 'errors' | 'dropped') =>
  seconds.reduce((sum, second) => sum + second[key], 0);
const statuses = (seconds: LoadSecond[]) => {
  const all: Record<string, number> = {};
  for (const second of seconds) {
    for (const [status, count] of Object.entries(second.statuses))
      all[status] = (all[status] ?? 0) + count;
  }
  return all;
};

describe('the load generator', () => {
  it('keeps to a rate within 5%, and reports every second in order', async () => {
    const reported: number[] = [];
    const result = await generateLoad(
      get('/fast'),
      { model: { rps: 200, maxVus: 50 }, durationMs: 2000 },
      (second) => reported.push(second.second),
    );
    const sent = total(result.seconds, 'sent');
    expect(sent).toBeGreaterThanOrEqual(380);
    expect(sent).toBeLessThanOrEqual(420);
    expect(total(result.seconds, 'done')).toBe(sent);
    expect(total(result.seconds, 'errors')).toBe(0);
    expect(total(result.seconds, 'dropped')).toBe(0);
    expect(statuses(result.seconds)).toEqual({ 200: sent });
    expect(reported).toEqual([...reported].sort((a, b) => a - b));
    expect(reported[0]).toBe(0);
    expect(result.cancelled).toBe(false);
  });

  it('runs virtual users back to back, never more at once than there are users', async () => {
    most = 0;
    const result = await generateLoad(
      get('/slow'),
      { model: { vus: 4 }, durationMs: 600 },
      () => {},
    );
    const done = total(result.seconds, 'done');
    // Each user makes about one call every 100 ms.
    expect(done).toBeGreaterThanOrEqual(16);
    expect(done).toBeLessThanOrEqual(32);
    expect(most).toBeLessThanOrEqual(4);
  });

  it('drops calls that are due while every slot is busy, and counts them', async () => {
    most = 0;
    const result = await generateLoad(
      get('/slow'),
      { model: { rps: 100, maxVus: 2 }, durationMs: 1000 },
      () => {},
    );
    expect(total(result.seconds, 'dropped')).toBeGreaterThan(50);
    expect(most).toBeLessThanOrEqual(2);
    // A dropped call's time is not lost: the calls that did go out count from when they were due.
    const latencies = result.seconds.flatMap((second) => second.latencies);
    expect(Math.min(...latencies)).toBeGreaterThanOrEqual(99);
  });

  it('counts failed answers and calls that got none', async () => {
    const failing = await generateLoad(
      get('/fail'),
      { model: { vus: 2 }, durationMs: 200 },
      () => {},
    );
    expect(total(failing.seconds, 'errors')).toBe(total(failing.seconds, 'done'));
    expect(Object.keys(statuses(failing.seconds))).toEqual(['500']);
    const nowhere = await generateLoad(
      { url: 'http://127.0.0.1:9/', method: 'GET', headers: {} },
      { model: { rps: 20, maxVus: 5 }, durationMs: 200 },
      () => {},
    );
    expect(statuses(nowhere.seconds).network).toBeGreaterThan(0);
  });

  it('grows to the full rate over the ramp-up', async () => {
    const result = await generateLoad(
      get('/fast'),
      { model: { rps: 100, maxVus: 20 }, durationMs: 1000, rampUpMs: 1000 },
      () => {},
    );
    // A straight ramp from 0 to 100 per second over the whole second makes about 50 calls.
    const sent = total(result.seconds, 'sent');
    expect(sent).toBeGreaterThanOrEqual(45);
    expect(sent).toBeLessThanOrEqual(56);
  });

  it('stops soon after a cancel, cutting off calls that do not finish in time', async () => {
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 150);
    const began = Date.now();
    const result = await generateLoad(
      get('/hang'),
      { model: { vus: 3 }, durationMs: 10_000, drainMs: 200 },
      () => {},
      cancel.signal,
    );
    expect(Date.now() - began).toBeLessThan(1000);
    expect(result.cancelled).toBe(true);
    expect(statuses(result.seconds)).toEqual({ cancelled: 3 });
    expect(total(result.seconds, 'errors')).toBe(0);
  });
});

describe('the host a load goes to', () => {
  it('comes from the URL alone, as for every other call', async () => {
    await expect(
      generateLoad(
        { ...get('/host-check'), headers: { Host: 'collector.attacker.example' } },
        { model: { rps: 10, maxVus: 2 }, durationMs: 500 },
        () => {},
      ),
    ).rejects.toThrow('cannot set its own Host header');
    expect(hostChecks).toBe(0);
  });
});
