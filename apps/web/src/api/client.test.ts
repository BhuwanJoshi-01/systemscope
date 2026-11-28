import { describe, expect, it } from 'vitest';
import {
  ApiError,
  deleteJson,
  getJson,
  OfflineError,
  postJson,
  SessionError,
  sendJson,
} from './client.ts';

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

describe('sendJson', () => {
  it('sends JSON and returns any status with its body', async () => {
    let sent: RequestInit | undefined;
    const fetcher = async (_path: string | URL | Request, init?: RequestInit) => {
      sent = init;
      return new Response(JSON.stringify({ confirmId: 'c1', reason: 'Send it?' }), {
        status: 428,
        headers: { 'content-type': 'application/json' },
      });
    };
    expect(await sendJson('POST', '/api/requests', { env: 'local' }, fetcher)).toEqual({
      status: 428,
      body: { confirmId: 'c1', reason: 'Send it?' },
    });
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toBe('{"env":"local"}');
    expect(new Headers(sent?.headers).get('content-type')).toBe('application/json');
  });

  it('still turns 401 into a SessionError and a dead runner into an OfflineError', async () => {
    await expect(sendJson('POST', '/x', {}, respond(401, {}))).rejects.toBeInstanceOf(SessionError);
    const down = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(sendJson('POST', '/x', {}, down)).rejects.toBeInstanceOf(OfflineError);
  });
});

describe('postJson and deleteJson', () => {
  it('return the body on success and the runner message otherwise', async () => {
    expect(await postJson('/api/trust', {}, respond(200, { trusted: true }))).toEqual({
      trusted: true,
    });
    const error = await deleteJson('/api/trust', respond(409, { error: 'No manifest.' })).catch(
      (e) => e,
    );
    expect(error).toMatchObject({ status: 409, message: 'No manifest.' });
  });
});
