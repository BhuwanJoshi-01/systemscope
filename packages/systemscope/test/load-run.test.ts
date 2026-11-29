import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LoadSecond } from '../src/load/generator.ts';
import { startLoad } from '../src/load/run.ts';

let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/hang') return;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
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
