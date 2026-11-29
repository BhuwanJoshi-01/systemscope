import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseListenAddress } from '../src/cli/serve.ts';
import { type RunningRunner, startRunner } from '../src/runner/server.ts';

const settings = mkdtempSync(join(tmpdir(), 'ss-otlp-config-'));
const running: RunningRunner[] = [];
afterEach(async () => {
  for (const runner of running.splice(0)) await runner.close();
});

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-otlp-'));
  writeFileSync(
    join(dir, 'systemscope.yaml'),
    [
      'version: 1',
      'name: shop',
      'nodes:',
      '  web: { kind: frontend, otel: { serviceName: web-shop }, uses: [{ to: api, protocol: http }] }',
      '  api: { kind: service, otel: { serviceName: shop-api } }',
    ].join('\n'),
  );
  return join(dir, 'systemscope.yaml');
}

/** A request with the Host header a container would send: fetch does not let tests set it. */
function send(
  url: string,
  options: { method: string; host: string; body?: Uint8Array; type?: string; cookie?: string },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = request(
      {
        host: target.hostname,
        port: target.port,
        path: target.pathname,
        method: options.method,
        headers: {
          host: options.host,
          ...(options.type ? { 'content-type': options.type } : {}),
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

describe('a listener for spans only', () => {
  it('takes spans from containers, by any host name, and nothing else', async () => {
    const runner = await startRunner({
      manifestPath: project(),
      port: 0,
      token: 'otlp',
      configDir: settings,
      otlpListen: { host: '127.0.0.1', port: 0 },
    });
    running.push(runner);
    expect(runner.otlpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/traces$/);
    const otlp = runner.otlpUrl ?? '';
    const base = otlp.replace('/v1/traces', '');

    // A container reaches the host by a name of its own: this listener takes it anyway.
    const body = readFileSync(new URL('./fixtures/otlp/node.pb', import.meta.url));
    const sent = await send(otlp, {
      method: 'POST',
      host: 'host.docker.internal:4318',
      body,
      type: 'application/x-protobuf',
    });
    expect(sent.status).toBe(200);

    // The runner itself refuses that host name, as it always has.
    const refused = await send(`http://127.0.0.1:${runner.port}/v1/traces`, {
      method: 'POST',
      host: 'host.docker.internal:7357',
      body,
      type: 'application/x-protobuf',
    });
    expect(refused.status).toBe(403);

    // No page and no API there: only spans.
    for (const path of ['/', '/api/live', '/api/workspace', '/api/live/traces']) {
      expect(
        (await send(`${base}${path}`, { method: 'GET', host: 'host.docker.internal' })).status,
      ).toBe(404);
    }

    // The spans are on the runner, for the page.
    const login = await fetch(`http://127.0.0.1:${runner.port}/?token=otlp`, {
      redirect: 'manual',
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const live = await fetch(`http://127.0.0.1:${runner.port}/api/live`, { headers: { cookie } });
    expect(await live.json()).toMatchObject({ spans: 6, traces: 1, receiving: true });
  });

  it('reads the address it is given', () => {
    expect(parseListenAddress('0.0.0.0:4318')).toEqual({ host: '0.0.0.0', port: 4318 });
    expect(parseListenAddress(' 127.0.0.1:4318 ')).toEqual({ host: '127.0.0.1', port: 4318 });
    expect(parseListenAddress('[::]:4318')).toEqual({ host: '::', port: 4318 });
    expect(parseListenAddress('localhost:0')).toEqual({ host: 'localhost', port: 0 });
    for (const wrong of ['4318', '0.0.0.0', ':4318', '0.0.0.0:99999', 'a b:4318', '::4318']) {
      expect(parseListenAddress(wrong), wrong).toBeUndefined();
    }
  });
});
