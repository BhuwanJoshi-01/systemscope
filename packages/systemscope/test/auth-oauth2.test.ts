import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthError, type OAuth2Profile, OAuth2Tokens } from '../src/engine/auth-oauth2.ts';
import { HostAllowlist } from '../src/guards/hosts.ts';
import { send } from '../src/http/send.ts';

let server: Server;
let base: string;
let calls = 0;
let lastForm: URLSearchParams | undefined;
let answer: { status: number; body: unknown } = { status: 200, body: {} };

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      calls += 1;
      lastForm = new URLSearchParams(body);
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const profile = (overrides: Partial<OAuth2Profile> = {}): OAuth2Profile => ({
  type: 'oauth2',
  tokenUrl: `${base}/oauth/token`,
  clientId: 'demo-client',
  clientSecret: '${env:CLIENT_SECRET}',
  scope: 'orders:read',
  ...overrides,
});

function deps() {
  const tracked: string[] = [];
  return {
    tracked,
    render: async (template: string) => template.replace('${env:CLIENT_SECRET}', 'shh-secret'),
    send: (request: Parameters<typeof send>[0]) => send(request, new HostAllowlist([base])),
    track: (value: string) => tracked.push(value),
  };
}

describe('OAuth2Tokens', () => {
  it('posts the client credentials and returns the access token', async () => {
    answer = {
      status: 200,
      body: { access_token: 'at-1', token_type: 'Bearer', expires_in: 3600 },
    };
    const d = deps();
    expect(await new OAuth2Tokens().token('local/machine', profile(), d)).toBe('at-1');
    expect(Object.fromEntries(lastForm ?? [])).toEqual({
      grant_type: 'client_credentials',
      client_id: 'demo-client',
      client_secret: 'shh-secret',
      scope: 'orders:read',
    });
    expect(d.tracked).toEqual(['at-1']);
  });

  it('reuses a token until shortly before it expires', async () => {
    answer = { status: 200, body: { access_token: 'at-2', expires_in: 60 } };
    let now = 0;
    const tokens = new OAuth2Tokens(() => now);
    const before = calls;
    await tokens.token('k', profile(), deps());
    now = 29_000;
    await tokens.token('k', profile(), deps());
    expect(calls - before).toBe(1);
    // 30 s early: at 30 s of a 60 s token, a new one is fetched.
    now = 30_000;
    await tokens.token('k', profile(), deps());
    expect(calls - before).toBe(2);
  });

  it('keeps tokens for cacheFor when set, and forgets them on request', async () => {
    answer = { status: 200, body: { access_token: 'at-3', expires_in: 3600 } };
    let now = 0;
    const tokens = new OAuth2Tokens(() => now);
    const before = calls;
    await tokens.token('k', profile({ cacheFor: '10s' }), deps());
    now = 10_000;
    await tokens.token('k', profile({ cacheFor: '10s' }), deps());
    expect(calls - before).toBe(2);
    tokens.forget('k');
    await tokens.token('k', profile({ cacheFor: '10s' }), deps());
    expect(calls - before).toBe(3);
  });

  it('says what the provider said when it refuses', async () => {
    answer = {
      status: 401,
      body: { error: 'invalid_client', error_description: 'Client authentication failed' },
    };
    const error = await new OAuth2Tokens().token('k', profile(), deps()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as Error).message).toBe(
      'The token URL answered 401: invalid_client: Client authentication failed.',
    );
    expect((error as Error).message).not.toContain('shh-secret');
  });

  it('refuses an answer without a token', async () => {
    answer = { status: 200, body: { token_type: 'Bearer' } };
    await expect(new OAuth2Tokens().token('k', profile(), deps())).rejects.toThrow(
      'The token URL answered without an access_token.',
    );
  });
});
