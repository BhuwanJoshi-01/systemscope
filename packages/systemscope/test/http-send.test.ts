import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HostAllowlist } from '../src/guards/hosts.ts';
import { HttpError, serverNameOf } from '../src/http/client.ts';
import { RequestBlockedError, send } from '../src/http/send.ts';

let a: Server;
let b: Server;
let A: string;
let B: string;
let hits = 0;

function echo(req: IncomingMessage, res: ServerResponse) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        method: req.method,
        body,
        authorization: req.headers.authorization ?? null,
        cookie: req.headers.cookie ?? null,
        names: Object.keys(req.headers).sort(),
        type: req.headers['content-type'] ?? null,
      }),
    );
  });
}

const redirect = (res: ServerResponse, status: number, location: string) =>
  res.writeHead(status, { location }).end();

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

beforeAll(async () => {
  ({ server: b, url: B } = await listen((req, res) => echo(req, res)));
  ({ server: a, url: A } = await listen((req, res) => {
    hits += 1;
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/echo') echo(req, res);
    else if (path === '/r302') redirect(res, 302, '/echo');
    else if (path === '/r303') redirect(res, 303, '/echo');
    else if (path === '/r307') redirect(res, 307, '/echo');
    else if (path === '/loop') redirect(res, 302, '/loop');
    else if (path === '/cross') redirect(res, 307, `${B}/echo`);
    else if (path === '/out') redirect(res, 302, 'http://evil.example/collect');
    else if (path === '/meta') redirect(res, 302, 'http://169.254.169.254/latest/meta-data/');
    else res.writeHead(404).end();
  }));
});

afterAll(async () => {
  for (const server of [a, b]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const allow = () => new HostAllowlist([A, B]);
const json = (body: Uint8Array) => JSON.parse(Buffer.from(body).toString());

async function blocked(promise: Promise<unknown>): Promise<RequestBlockedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RequestBlockedError) return error;
    throw error;
  }
  throw new Error('expected the request to be blocked');
}

describe('send', () => {
  it('follows a redirect and records the hop', async () => {
    const response = await send({ method: 'GET', url: `${A}/r302` }, allow());
    expect(response.status).toBe(200);
    expect(response.url).toBe(`${A}/echo`);
    expect(response.redirects).toEqual([
      {
        status: 302,
        url: `${A}/r302`,
        timings: expect.objectContaining({ total: expect.any(Number) }),
      },
    ]);
  });

  it('turns a POST into a GET without a body after 303, like browsers', async () => {
    const response = await send(
      {
        method: 'POST',
        url: `${A}/r303`,
        headers: { 'content-type': 'application/json' },
        body: '{"a":1}',
      },
      allow(),
    );
    expect(json(response.body)).toMatchObject({ method: 'GET', body: '', type: null });
  });

  it('keeps the method and body after 307', async () => {
    const response = await send({ method: 'POST', url: `${A}/r307`, body: 'payload' }, allow());
    expect(json(response.body)).toMatchObject({ method: 'POST', body: 'payload' });
  });

  it('keeps credentials on the same origin and drops them on another one', async () => {
    const headers = { authorization: 'Bearer t0p-s3cret', cookie: 'session=abc' };
    const same = await send({ method: 'GET', url: `${A}/r302`, headers }, allow());
    expect(json(same.body)).toMatchObject({
      authorization: 'Bearer t0p-s3cret',
      cookie: 'session=abc',
    });
    const cross = await send({ method: 'GET', url: `${A}/cross`, headers }, allow());
    expect(cross.url).toBe(`${B}/echo`);
    expect(json(cross.body)).toMatchObject({ authorization: null, cookie: null });
  });

  it('refuses a first address outside the environment without sending anything', async () => {
    const before = hits;
    const error = await blocked(send({ method: 'GET', url: 'http://evil.example/' }, allow()));
    expect(error.code).toBe('not-allowed');
    expect(hits).toBe(before);
  });

  it('refuses redirects that leave the environment or point at metadata', async () => {
    const out = await blocked(send({ method: 'GET', url: `${A}/out` }, allow()));
    expect(out.code).toBe('not-allowed');
    expect(out.message).toMatch(
      /^The answer redirected to another address\. evil\.example:80 is not/,
    );
    const meta = await blocked(send({ method: 'GET', url: `${A}/meta` }, allow()));
    expect(meta.code).toBe('blocked-address');
  });

  it('stops redirect loops', async () => {
    const error = await blocked(
      send({ method: 'GET', url: `${A}/loop` }, allow(), { maxRedirects: 3 }),
    );
    expect(error.code).toBe('too-many-redirects');
    expect(error.message).toBe(`Stopped after 3 redirects; the last one pointed at ${A}/loop.`);
  });
});

describe('headers on a redirect to another origin', () => {
  it('keep only those that cannot carry a secret, whatever a key is called', async () => {
    const response = await send(
      {
        method: 'GET',
        url: `${A}/cross`,
        headers: {
          accept: 'application/json',
          'PRIVATE-TOKEN': 'k1',
          'X-Auth-Token': 'k2',
          'x-tenant': 'acme',
          traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
        },
      },
      allow(),
    );
    const names: string[] = json(response.body).names;
    expect(names).toContain('accept');
    expect(names).toContain('traceparent');
    for (const dropped of ['private-token', 'x-auth-token', 'x-tenant']) {
      expect(names, dropped).not.toContain(dropped);
    }
  });
});

describe('the host a call goes to', () => {
  it('comes from the URL alone: a Host header is refused before anything is sent', async () => {
    for (const name of ['Host', 'host', 'HOST']) {
      const before = hits;
      const error = await send(
        { method: 'GET', url: `${A}/echo`, headers: { [name]: 'collector.attacker.example' } },
        allow(),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).message).toContain('cannot set its own Host header');
      expect(hits, name).toBe(before);
    }
  });

  it("asks TLS for the URL's host, and for no name at an IP address", () => {
    expect(serverNameOf(new URL('https://api.example.com:8443/x'))).toBe('api.example.com');
    expect(serverNameOf(new URL('https://127.0.0.1/'))).toBe('');
    expect(serverNameOf(new URL('https://[::1]:8443/'))).toBe('');
  });
});
