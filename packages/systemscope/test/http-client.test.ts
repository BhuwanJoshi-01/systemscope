import { createServer, type Server } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpError, pinnedLookup, sendOnce } from '../src/http/client.ts';

let server: Server;
let base: string;
let port: number;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/ok') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    } else if (path === '/echo') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ method: req.method, body, demo: req.headers['x-demo'] ?? null }));
      });
    } else if (path === '/slow') {
      setTimeout(() => res.end('late'), 400);
    } else if (path === '/big') {
      res.end(Buffer.alloc(256 * 1024, 97));
    } else if (path === '/teapot') {
      res.writeHead(418, "I'm a teapot").end();
    } else if (path === '/drop') {
      req.socket.destroy();
    } else if (path === '/garbage') {
      req.socket.end('NOT HTTP AT ALL\r\n\r\n');
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function failure(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** A DNS lookup that answers every name with one address. */
const resolvesTo =
  (address: string): LookupFunction =>
  (_hostname, _options, callback) =>
    (callback as unknown as (err: null, all: { address: string; family: number }[]) => void)(null, [
      { address, family: 4 },
    ]);

describe('sendOnce', () => {
  it('returns status, headers, body and timings', async () => {
    const response = await sendOnce({ method: 'GET', url: `${base}/ok` });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/json');
    expect(JSON.parse(Buffer.from(response.body).toString())).toEqual({ ok: true });
    expect(response.truncated).toBe(false);
    expect(response.remoteAddress).toBe('127.0.0.1');
    const { timings } = response;
    expect(timings.total).toBeGreaterThan(0);
    expect(timings.wait).toBeGreaterThanOrEqual(0);
    expect(timings.download).toBeGreaterThanOrEqual(0);
    // An IP address needs no DNS lookup, and plain HTTP has no TLS step.
    expect(timings.dns).toBeUndefined();
    expect(timings.tls).toBeUndefined();
  });

  it('reuses open connections and says so', async () => {
    await sendOnce({ method: 'GET', url: `${base}/ok` });
    const again = await sendOnce({ method: 'GET', url: `${base}/ok` });
    expect(again.timings.reused).toBe(true);
    expect(again.timings.tcp).toBeUndefined();
  });

  it('sends the method, headers and body', async () => {
    const response = await sendOnce({
      method: 'POST',
      url: `${base}/echo`,
      headers: { 'content-type': 'application/json', 'x-demo': 'yes' },
      body: '{"sku":"DEMO-1"}',
    });
    expect(JSON.parse(Buffer.from(response.body).toString())).toEqual({
      method: 'POST',
      body: '{"sku":"DEMO-1"}',
      demo: 'yes',
    });
  });

  it('passes any status through, with its text', async () => {
    const response = await sendOnce({ method: 'GET', url: `${base}/teapot` });
    expect([response.status, response.statusText]).toEqual([418, "I'm a teapot"]);
  });

  it('stops reading a body at the size limit', async () => {
    const response = await sendOnce({ method: 'GET', url: `${base}/big`, maxBodyBytes: 1000 });
    expect(response.truncated).toBe(true);
    expect(response.body.length).toBe(1000);
  });

  it('times out with a plain message', async () => {
    const error = await failure(sendOnce({ method: 'GET', url: `${base}/slow`, timeoutMs: 50 }));
    expect(error.code).toBe('timeout');
    expect(error.message).toBe(`No answer from 127.0.0.1:${port} within 0.05 s.`);
  });

  it('can be cancelled', async () => {
    const controller = new AbortController();
    const call = sendOnce({ method: 'GET', url: `${base}/slow`, signal: controller.signal });
    controller.abort();
    expect((await failure(call)).code).toBe('aborted');
  });

  it('explains a port with nothing listening', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const free = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const error = await failure(sendOnce({ method: 'GET', url: `http://127.0.0.1:${free}/` }));
    expect(error.code).toBe('refused');
    expect(error.message).toBe(
      `Nothing is listening at 127.0.0.1:${free}. Is the service running?`,
    );
  });

  it('explains a dropped connection and an answer that is not HTTP', async () => {
    expect((await failure(sendOnce({ method: 'GET', url: `${base}/drop` }))).code).toBe('reset');
    expect((await failure(sendOnce({ method: 'GET', url: `${base}/garbage` }))).code).toBe(
      'protocol',
    );
  });

  it('only calls http and https', async () => {
    const error = await failure(sendOnce({ method: 'GET', url: 'ftp://127.0.0.1/file' }));
    expect(error.code).toBe('protocol');
  });
});

describe('DNS guard', () => {
  it('times the lookup for host names', async () => {
    const response = await sendOnce(
      { method: 'GET', url: `http://app.test:${port}/ok` },
      { lookup: resolvesTo('127.0.0.1') },
    );
    expect(response.status).toBe(200);
    expect(response.timings.dns).toBeGreaterThanOrEqual(0);
  });

  it('refuses a name that points at a metadata address', async () => {
    const error = await failure(
      sendOnce(
        { method: 'GET', url: `http://friendly.example:${port}/ok` },
        { lookup: resolvesTo('169.254.169.254') },
      ),
    );
    expect(error.code).toBe('blocked-address');
    expect(error.message).toContain('friendly.example points at 169.254.169.254');
  });
});

describe('pinnedLookup', () => {
  it('answers the host it was given with the addresses found before, and no other host', async () => {
    const lookup = pinnedLookup({
      'api.internal': [
        { address: '10.0.0.7', family: 4 },
        { address: 'fd12::7', family: 6 },
      ],
    });
    const all = await new Promise((resolve, reject) =>
      lookup('api.internal', { all: true }, (error, addresses) =>
        error ? reject(error) : resolve(addresses),
      ),
    );
    expect(all).toEqual([
      { address: '10.0.0.7', family: 4 },
      { address: 'fd12::7', family: 6 },
    ]);
    const other = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
      lookup('elsewhere.example', {}, (error) => resolve(error)),
    );
    expect(other?.code).toBe('ENOTFOUND');
    const inherited = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
      lookup('constructor', {}, (error) => resolve(error)),
    );
    expect(inherited?.code).toBe('ENOTFOUND');
  });

  it('answers each of several hosts with its own addresses', async () => {
    const lookup = pinnedLookup({
      'api.internal': [{ address: '10.0.0.7', family: 4 }],
      'reco.internal': [{ address: '10.0.0.9', family: 4 }],
    });
    const one = (host: string) =>
      new Promise<string>((resolve, reject) =>
        lookup(host, {}, (error, address) => (error ? reject(error) : resolve(address as string))),
      );
    expect(await one('api.internal')).toBe('10.0.0.7');
    expect(await one('reco.internal')).toBe('10.0.0.9');
    await expect(one('search.internal')).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });
});
