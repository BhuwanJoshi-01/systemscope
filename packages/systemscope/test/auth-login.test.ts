import type { LoginStep } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { type LoginDeps, type LoginProfile, LoginSessions } from '../src/engine/auth-login.ts';
import { AuthError } from '../src/engine/auth-oauth2.ts';
import type { SentResponse } from '../src/http/send.ts';

/** A fake API: each endpoint answers with a status, a JSON body and optional cookies. */
type Route = { status: number; body?: unknown; cookies?: string[]; statusText?: string };

function api(routes: Record<string, Route | ((values: Record<string, unknown>) => Route)>) {
  const seen: { call: string; values: Record<string, unknown> }[] = [];
  const tracked: string[] = [];
  const deps: LoginDeps = {
    call: async (step: LoginStep, values) => {
      seen.push({ call: step.call, values: { ...values } });
      const route = routes[step.call];
      const answer = typeof route === 'function' ? route({ ...values }) : route;
      if (!answer) throw new Error(`no route for ${step.call}`);
      const headers: Record<string, string | string[]> = answer.cookies
        ? { 'set-cookie': answer.cookies }
        : {};
      return {
        status: answer.status,
        statusText: answer.statusText ?? '',
        headers,
        body: new TextEncoder().encode(JSON.stringify(answer.body ?? {})),
        truncated: false,
        timings: { wait: 1, download: 1, total: 12, reused: false },
        url: 'http://127.0.0.1:4401/x',
        redirects: [],
      } satisfies SentResponse;
    },
    render: async (template, values) =>
      template.replace(/\$\{(\w+)\}/g, (_whole, name: string) => String(values[name] ?? '')),
    track: (value) => tracked.push(value),
  };
  return { deps, seen, tracked };
}

const bearerLogin: LoginProfile = {
  type: 'login',
  steps: [
    { call: 'api.auth.login', body: { email: 'a@example.com' }, extract: { token: '$.token' } },
  ],
  apply: { header: 'Authorization', value: 'Bearer ${token}' },
};

describe('LoginSessions', () => {
  it('signs in, extracts a token and builds the header', async () => {
    const { deps, tracked } = api({ 'api.auth.login': { status: 200, body: { token: 'tok-1' } } });
    const session = await new LoginSessions(() => 0).session('local/shopper', bearerLogin, deps);
    expect(session.added.headers).toEqual({ authorization: 'Bearer tok-1' });
    expect(session.values).toEqual({ token: 'tok-1' });
    expect(session.steps).toEqual([{ call: 'api.auth.login', status: 200, ms: 12 }]);
    expect(tracked).toEqual(['tok-1', 'Bearer tok-1']);
  });

  it('passes values from one step to the next, as in a two-factor sign-in', async () => {
    const profile: LoginProfile = {
      type: 'login',
      steps: [
        { call: 'admin.login', extract: { challenge: '$.challenge' } },
        {
          call: 'admin.totp',
          body: { code: '${totp:env:ADMIN_TOTP}' },
          extract: { token: '$.token' },
        },
      ],
      apply: { header: 'Authorization', value: 'Bearer ${token}' },
    };
    const { deps, seen } = api({
      'admin.login': { status: 200, body: { challenge: 'ch-9' } },
      'admin.totp': (values) => ({
        status: 200,
        body: { token: `for-${String(values.challenge)}` },
      }),
    });
    const session = await new LoginSessions().session('k', profile, deps);
    expect(seen.map((s) => s.values)).toEqual([{}, { challenge: 'ch-9' }]);
    expect(session.added.headers.authorization).toBe('Bearer for-ch-9');
  });

  it('keeps the cookies of every step when the profile uses the cookie jar', async () => {
    const profile: LoginProfile = {
      type: 'login',
      steps: [{ call: 'web.login' }, { call: 'web.csrf' }],
      apply: { cookieJar: true },
    };
    const { deps } = api({
      'web.login': { status: 204, cookies: ['session=s1; HttpOnly'] },
      'web.csrf': { status: 200, cookies: ['csrf=c1; SameSite=Strict'] },
    });
    expect((await new LoginSessions().session('k', profile, deps)).added.cookies).toEqual({
      session: 's1',
      csrf: 'c1',
    });
  });

  it('reuses a session until cacheFor runs out, or until forgotten', async () => {
    const { deps, seen } = api({ 'api.auth.login': { status: 200, body: { token: 'tok-1' } } });
    let now = 0;
    const sessions = new LoginSessions(() => now);
    const profile: LoginProfile = { ...bearerLogin, cacheFor: '10m' };
    await sessions.session('k', profile, deps);
    now = 9 * 60_000;
    await sessions.session('k', profile, deps);
    expect(seen).toHaveLength(1);
    now = 10 * 60_000;
    await sessions.session('k', profile, deps);
    expect(seen).toHaveLength(2);
    sessions.forget('k');
    await sessions.session('k', profile, deps);
    expect(seen).toHaveLength(3);
  });

  it('explains a refused step without quoting the answer', async () => {
    const { deps } = api({
      'api.auth.login': { status: 401, statusText: 'Unauthorized', body: { echo: 'p4ssw0rd' } },
    });
    const error = await new LoginSessions()
      .session('k', bearerLogin, deps)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as Error).message).toBe(
      'Sign-in step 1 (api.auth.login) answered 401 Unauthorized.',
    );
  });

  it('accepts the statuses a step expects, and reports missing values', async () => {
    const profile: LoginProfile = {
      ...bearerLogin,
      steps: [{ call: 'api.auth.login', expect: { status: 202 }, extract: { token: '$.access' } }],
    };
    const { deps } = api({ 'api.auth.login': { status: 202, body: { token: 'tok-1' } } });
    await expect(new LoginSessions().session('k', profile, deps)).rejects.toThrow(
      'Sign-in step 1 (api.auth.login): token: the answer has nothing at $.access.',
    );
  });

  it('needs cookies when it uses the cookie jar', async () => {
    const { deps } = api({ 'web.login': { status: 200 } });
    await expect(
      new LoginSessions().session(
        'k',
        { type: 'login', steps: [{ call: 'web.login' }], apply: { cookieJar: true } },
        deps,
      ),
    ).rejects.toThrow('The sign-in set no cookies');
  });

  it('signs in again only for the statuses the profile lists', () => {
    expect(LoginSessions.shouldRefresh({ ...bearerLogin, refreshOn: [401] }, 401)).toBe(true);
    expect(LoginSessions.shouldRefresh({ ...bearerLogin, refreshOn: [401] }, 403)).toBe(false);
    expect(LoginSessions.shouldRefresh(bearerLogin, 401)).toBe(false);
  });
});
