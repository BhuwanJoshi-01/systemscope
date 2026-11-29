import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  buildGraph,
  type LiveHopsEvent,
  type LiveSpan,
  type LiveTraceSummary,
  Manifest,
} from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { Reader } from '../src/live/protobuf.ts';
import { LiveService } from '../src/live/service.ts';
import { createApp } from '../src/runner/app.ts';
import { EventHub } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';

const PORT = 7705;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TRACE = '5b8efff798038103d269b633813fc60c';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/otlp/${name}`, import.meta.url));

const manifest = Manifest.parse({
  version: 1,
  name: 'shop',
  nodes: {
    web: {
      kind: 'frontend',
      otel: { serviceName: 'web-shop' },
      uses: [{ to: 'api', protocol: 'http' }],
    },
    api: {
      kind: 'service',
      otel: { serviceName: 'shop-api' },
      uses: [{ to: 'db', protocol: 'sql' }],
    },
    db: { kind: 'database', tech: ['postgresql'] },
  },
  environments: {
    local: { kind: 'local', urls: { web: 'http://localhost:5173', api: 'http://127.0.0.1:4401' } },
  },
});
const graph = buildGraph(manifest);

async function runner(clock?: { now: number }) {
  const hub = new EventHub();
  const events: LiveHopsEvent[] = [];
  hub.subscribe((event) => {
    if (event.type === 'live.hops') events.push(event.data as LiveHopsEvent);
  });
  const live = new LiveService({
    workspace: () => ({ version: 'v1', manifest, graph }),
    publish: (event) => hub.publish('live.hops', event),
    endpoint: `${ORIGIN}/v1/traces`,
    ...(clock ? { now: () => clock.now } : {}),
  });
  const app = createApp({
    port: PORT,
    manifestPath: '/nowhere/systemscope.yaml',
    sessions: createSessions(PORT, 'live-token'),
    hub,
    live,
  });
  const login = await app.request(`${ORIGIN}/?token=live-token`);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const send = (body: Uint8Array | string, headers: Record<string, string>, host = ORIGIN) =>
    app.request(`${host}/v1/traces`, { method: 'POST', body, headers });
  const page = (path: string) => app.request(`${ORIGIN}${path}`, { headers: { cookie } });
  return { app, live, events, cookie, send, page };
}

const PROTOBUF = { 'content-type': 'application/x-protobuf' };

describe('spans from OpenTelemetry exporters', () => {
  it('takes protobuf, places every span, and tells the page which calls went where', async () => {
    const { send, page, live, events } = await runner();
    const answer = await send(fixture('node.pb'), PROTOBUF);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/x-protobuf');
    expect((await answer.arrayBuffer()).byteLength).toBe(0);

    const payload = await (await page('/api/live')).json();
    expect(payload).toMatchObject({
      receiving: true,
      spans: 6,
      traces: 1,
      endpoint: `${ORIGIN}/v1/traces`,
    });
    const { traces } = (await (await page('/api/live/traces')).json()) as {
      traces: LiveTraceSummary[];
    };
    expect(traces).toMatchObject([
      { traceId: TRACE, name: 'GET', service: 'web-shop', spans: 6, errors: 1 },
    ]);
    const { spans } = (await (await page(`/api/live/traces/${TRACE.toUpperCase()}`)).json()) as {
      spans: LiveSpan[];
    };
    expect(spans.map((span) => span.node)).toEqual(['web', 'api', 'api', 'api', 'api', 'api']);
    expect((await page('/api/live/traces/0af7651916cd43dd8448eb211c80319c')).status).toBe(404);

    // The page hears about calls a quarter second at a time.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(events.flatMap((event) => event.hops.map((hop) => `${hop.from}->${hop.to}`))).toEqual([
      'web->api',
      'api->db',
    ]);
    live.close();
  });

  it('takes JSON and gzip, and answers in the encoding it was sent', async () => {
    const { send, live } = await runner();
    const json = await send(fixture('node.json').toString('utf8'), {
      'content-type': 'application/json; charset=utf-8',
    });
    expect(json.status).toBe(200);
    expect(json.headers.get('content-type')).toBe('application/json');
    expect(await json.text()).toBe('{}');
    const zipped = await send(gzipSync(fixture('python.pb')), {
      ...PROTOBUF,
      'content-encoding': 'gzip',
    });
    expect(zipped.status).toBe(200);
    expect(live.store.counts).toEqual({ spans: 6, traces: 1 });
    live.close();
  });

  it('tells an exporter which spans it left out, and that is still a success', async () => {
    const { send, live } = await runner();
    const body = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                { traceId: TRACE, spanId: '1111111111111111' },
                { traceId: 'x', spanId: 'y' },
              ],
            },
          ],
        },
      ],
    });
    const answer = await send(body, { 'content-type': 'application/json' });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ partialSuccess: { rejectedSpans: '1' } });
    live.close();
  });

  it('refuses what is not an OTLP export, saying why in its encoding', async () => {
    const { send, live } = await runner();
    expect((await send('hello', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await send(fixture('node.pb'), { ...PROTOBUF, 'content-encoding': 'br' })).status).toBe(
      415,
    );
    const broken = await send(fixture('node.pb').subarray(0, 40), PROTOBUF);
    expect(broken.status).toBe(400);
    // google.rpc.Status: its message is field 2.
    const status = new Reader(new Uint8Array(await broken.arrayBuffer()));
    expect(status.tag().field).toBe(2);
    expect(status.string()).toMatch(/^The export could not be read: /);
    const json = await send('{"resourceSpans": [', { 'content-type': 'application/json' });
    expect(await json.json()).toEqual({
      message: 'The export could not be read: The body is not JSON.',
    });
    live.close();
  });

  it('refuses bodies too big to take, and gzip that unpacks too far', async () => {
    const { send, live } = await runner();
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    expect((await send(big, PROTOBUF)).status).toBe(413);
    const bomb = gzipSync(new Uint8Array(17 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(100_000);
    const answer = await send(bomb, { ...PROTOBUF, 'content-encoding': 'gzip' });
    expect(answer.status).toBe(413);
    live.close();
  });

  it('needs no session, but the page routes do; and only answers this machine', async () => {
    const { app, send, live } = await runner();
    expect((await send(fixture('node.pb'), PROTOBUF)).status).toBe(200);
    expect((await app.request(`${ORIGIN}/api/live`)).status).toBe(401);
    expect((await send(fixture('node.pb'), PROTOBUF, `http://otel.example:${PORT}`)).status).toBe(
      403,
    );
    live.close();
  });

  it("lets a browser send spans only from the map's own frontends", async () => {
    const { app, send, live } = await runner();
    const preflight = (origin: string) =>
      app.request(`${ORIGIN}/v1/traces`, {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
    const ours = await preflight('http://localhost:5173');
    expect(ours.status).toBe(204);
    expect(ours.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const theirs = await preflight('https://attacker.example');
    expect(theirs.status).toBe(403);
    expect(theirs.headers.get('access-control-allow-origin')).toBeNull();
    // A request that skips the preflight is refused all the same.
    const sent = await send(fixture('node.pb'), {
      ...PROTOBUF,
      origin: 'https://attacker.example',
    });
    expect(sent.status).toBe(403);
    expect(live.store.counts.spans).toBe(0);
    const allowed = await send(fixture('node.pb'), {
      ...PROTOBUF,
      origin: 'http://localhost:5173',
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    live.close();
  });

  it('never lets in a page whose origin is null, whatever the map lists', () => {
    const app = Manifest.parse({
      version: 1,
      name: 'app',
      nodes: { phone: { kind: 'mobile' }, desk: { kind: 'frontend' } },
      environments: {
        local: { urls: { phone: 'capacitor://localhost', desk: 'file:///app/index.html' } },
      },
    });
    const live = new LiveService({
      workspace: () => ({ version: 'v1', manifest: app, graph: buildGraph(app) }),
      publish: () => {},
      endpoint: `${ORIGIN}/v1/traces`,
    });
    // Both URLs have the origin "null", as does any sandboxed frame on any site.
    expect(live.allowsOrigin('null')).toBe(false);
    expect(live.allowsOrigin('capacitor://localhost')).toBe(false);
    live.close();
  });

  it('slows exporters that send too fast, and lets them go on after a second', async () => {
    const clock = { now: 1_000_000 };
    const { send, live } = await runner(clock);
    const statuses: number[] = [];
    for (let i = 0; i < 101; i++) statuses.push((await send(new Uint8Array(0), PROTOBUF)).status);
    expect(statuses.slice(0, 100).every((status) => status === 200)).toBe(true);
    const slowed = await send(new Uint8Array(0), PROTOBUF);
    expect(slowed.status).toBe(429);
    expect(slowed.headers.get('retry-after')).toBe('1');
    clock.now += 1000;
    expect((await send(new Uint8Array(0), PROTOBUF)).status).toBe(200);
    live.close();
  });

  it('takes only so many bytes a second, so big exports cannot keep the runner busy', async () => {
    const clock = { now: 1_000_000 };
    const { send, live } = await runner(clock);
    // One span whose name unzips to 13 MB: small as sent, large to read.
    const name = 'n'.repeat(13 * 1024 * 1024);
    const big = gzipSync(
      JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [{ key: 'service.name', value: { stringValue: 'shop-api' } }] },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: '5b8efff798038103d269b633813fc60c',
                    spanId: '051581bf3cb55c13',
                    name,
                    kind: 2,
                    startTimeUnixNano: '1',
                    endTimeUnixNano: '2',
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const headers = { 'content-type': 'application/json', 'content-encoding': 'gzip' };
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await send(big, headers)).status);
    // Four fit in the 64 MB that may come at once; the fifth waits.
    expect(statuses).toEqual([200, 200, 200, 200, 429]);
    clock.now += 1000;
    expect((await send(big, headers)).status).toBe(200);
    // What it keeps of each is small.
    expect(
      live.store.trace('5b8efff798038103d269b633813fc60c')?.[0]?.name.length,
    ).toBeLessThanOrEqual(257);
    live.close();
  }, 30_000);

  it('clears what it keeps when the page asks', async () => {
    const { app, send, cookie, live } = await runner();
    await send(fixture('go.pb'), PROTOBUF);
    const cleared = await app.request(`${ORIGIN}/api/live/clear`, {
      method: 'POST',
      headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(cleared.status).toBe(200);
    expect(live.store.counts).toEqual({ spans: 0, traces: 0 });
    live.close();
  });
});
