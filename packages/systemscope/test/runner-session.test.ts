import { describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { createSessions } from '../src/runner/session.ts';

const PORT = 7357;
const BASE = `http://127.0.0.1:${PORT}`;

function setup() {
  const sessions = createSessions(PORT, 'startup-token');
  const app = createApp({ port: PORT, manifestPath: '/p/systemscope.yaml', sessions });
  return { app, sessions };
}

async function login(app: ReturnType<typeof setup>['app']) {
  const res = await app.request(`${BASE}/?token=startup-token`);
  const cookie = res.headers.get('set-cookie') ?? '';
  return { res, cookie: cookie.split(';')[0] ?? '' };
}

describe('sessions', () => {
  it('keeps the health check public', async () => {
    const { app } = setup();
    expect((await app.request(`${BASE}/api/health`)).status).toBe(200);
  });

  it('requires a session for the rest of the API', async () => {
    const { app } = setup();
    const res = await app.request(`${BASE}/api/anything`);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toContain('systemscope serve');
  });

  it.each(['/%61pi/workspace', '/ap%69/workspace', '/%61%70%69/stream', '/api/%77orkspace'])(
    'requires a session for the API however its path is spelled: %s',
    async (path) => {
      // The router decodes these to /api/…, so they are the API and need a session.
      const { app } = setup();
      const res = await app.request(`${BASE}${path}`);
      expect(res.status).toBe(401);
    },
  );

  it.each(['/API/workspace', '/api%2Fworkspace'])(
    'keeps paths the router does not match to the API away from it: %s',
    async (path) => {
      const { app } = setup();
      const res = await app.request(`${BASE}${path}`);
      expect(res.status).not.toBe(200);
      expect(await res.text()).not.toContain('No workspace is loaded.');
    },
  );

  it('exchanges the startup token for an HttpOnly, SameSite=Strict cookie', async () => {
    const { app } = setup();
    const { res, cookie } = await login(app);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    const header = res.headers.get('set-cookie') ?? '';
    expect(header).toMatch(/^systemscope_7357=/);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    const after = await app.request(`${BASE}/api/anything`, { headers: { cookie } });
    expect(after.status).toBe(404); // authenticated: falls through to the 404 handler
  });

  it('keeps other query parameters when stripping the token', async () => {
    const { app } = setup();
    const res = await app.request(`${BASE}/map?node=api&token=startup-token`);
    expect(res.headers.get('location')).toBe('/map?node=api');
  });

  it('refuses a wrong token and unknown session ids', async () => {
    const { app } = setup();
    expect((await app.request(`${BASE}/?token=guess`)).status).toBe(403);
    const forged = await app.request(`${BASE}/api/anything`, {
      headers: { cookie: 'systemscope_7357=forged' },
    });
    expect(forged.status).toBe(401);
  });
});

describe('same-origin writes', () => {
  it('requires a matching Origin and a JSON body for changes', async () => {
    const { app } = setup();
    const { cookie } = await login(app);
    const post = (headers: Record<string, string>) =>
      app.request(`${BASE}/api/anything`, {
        method: 'POST',
        headers: { cookie, ...headers },
        body: '{}',
      });
    expect((await post({ 'content-type': 'application/json' })).status).toBe(403);
    expect(
      (await post({ origin: 'https://evil.example', 'content-type': 'application/json' })).status,
    ).toBe(403);
    expect((await post({ origin: BASE, 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post({ origin: BASE, 'content-type': 'application/json' })).status).toBe(404);
  });
});
