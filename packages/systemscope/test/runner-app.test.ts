import { describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { createSessions } from '../src/runner/session.ts';

const PORT = 7357;
const sessions = createSessions(PORT, 'test-token');
const app = createApp({ port: PORT, manifestPath: '/project/systemscope.yaml', sessions });

describe('runner app', () => {
  it('answers health checks on loopback addresses', async () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const res = await app.request(`http://${host}:${PORT}/api/health`);
      expect(res.status, host).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, name: 'systemscope' });
    }
  });

  it.each([
    'http://evil.example.com:7357/api/health',
    'http://192.168.1.20:7357/api/health',
    'http://127.0.0.1:8080/api/health',
    'http://127.0.0.1.nip.io:7357/api/health',
  ])('refuses %s (DNS rebinding and wrong ports)', async (url) => {
    const res = await app.request(url);
    expect(res.status).toBe(403);
  });

  it('sets security headers and disables caching for the API', async () => {
    const res = await app.request(`http://127.0.0.1:${PORT}/api/health`);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('returns JSON for unknown API paths', async () => {
    const login = await app.request(`http://127.0.0.1:${PORT}/?token=test-token`);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const res = await app.request(`http://127.0.0.1:${PORT}/api/nope`, { headers: { cookie } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found: /api/nope' });
  });
});
