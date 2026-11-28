import { describe, expect, it } from 'vitest';
import { ApiError, getJson, OfflineError, SessionError } from './client.ts';

const respond =
  (status: number, body: unknown, type = 'application/json') =>
  async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': type },
    });

describe('getJson', () => {
  it('returns the parsed body', async () => {
    expect(await getJson('/api/x', respond(200, { ok: true }))).toEqual({ ok: true });
  });

  it('turns 401 into a SessionError', async () => {
    await expect(getJson('/api/x', respond(401, { error: 'no' }))).rejects.toBeInstanceOf(
      SessionError,
    );
  });

  it('keeps the runner message for other failures', async () => {
    const error = await getJson('/api/x', respond(503, { error: 'No workspace is loaded.' })).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503, message: 'No workspace is loaded.' });
  });

  it('treats network failures and HTML answers as offline', async () => {
    const fail = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(getJson('/api/x', fail)).rejects.toBeInstanceOf(OfflineError);
    await expect(
      getJson('/api/x', respond(200, '<!doctype html>', 'text/html')),
    ).rejects.toBeInstanceOf(OfflineError);
  });
});
