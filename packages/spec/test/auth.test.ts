import { describe, expect, it } from 'vitest';
import { AuthProfile } from '../src/schema/auth.ts';
import { EdgeRef, EndpointRef } from '../src/schema/refs.ts';

describe('EndpointRef and EdgeRef', () => {
  it.each(['api.auth.login', 'api.health', 'api:GET /orders/{id}', 'web-app:POST /x'])(
    'accepts endpoint ref %s',
    (ref) => {
      expect(EndpointRef.safeParse(ref).success).toBe(true);
    },
  );
  it.each(['api', 'Api.login', 'api:get /x', 'api:GET x', 'api:GET  /x', '.login'])(
    'rejects endpoint ref %j',
    (ref) => {
      expect(EndpointRef.safeParse(ref).success).toBe(false);
    },
  );
  it('accepts edge refs with optional names', () => {
    expect(EdgeRef.safeParse('api -> db').success).toBe(true);
    expect(EdgeRef.safeParse('api->queue#events').success).toBe(true);
    expect(EdgeRef.safeParse('api => db').success).toBe(false);
  });
});

describe('AuthProfile', () => {
  it.each([
    { type: 'bearer', token: '${env:API_TOKEN}' },
    { type: 'apiKey', in: 'header', name: 'X-Api-Key', value: '${env:KEY}' },
    { type: 'basic', username: 'admin', password: '${env:ADMIN_PASSWORD}' },
    { type: 'cookie', name: 'session', value: '${env:SESSION}' },
    {
      type: 'oauth2',
      tokenUrl: 'https://auth.example.com/token',
      clientId: 'svc',
      clientSecret: '${env:CLIENT_SECRET}',
      scope: 'read',
    },
  ])('accepts %j', (profile) => {
    expect(AuthProfile.safeParse(profile).success).toBe(true);
  });

  it('accepts a login flow with a TOTP step-up', () => {
    const result = AuthProfile.safeParse({
      type: 'login',
      steps: [
        {
          call: 'api.admin.login',
          body: { email: '${env:ADMIN_EMAIL}', password: '${env:ADMIN_PASSWORD}' },
          extract: { challenge: '$.challenge' },
        },
        {
          call: 'api.admin.totp_verify',
          body: { challenge: '${challenge}', code: '${totp:env:ADMIN_TOTP}' },
          extract: { token: '$.accessToken' },
          waitForFresh: true,
        },
      ],
      apply: { header: 'Authorization', value: 'Bearer ${token}' },
      cacheFor: '10m',
      refreshOn: [401],
    });
    expect(result.success).toBe(true);
  });

  it('rejects a login with too many steps, unknown types and missing fields', () => {
    const step = { call: 'api.login' };
    expect(
      AuthProfile.safeParse({
        type: 'login',
        steps: [step, step, step, step],
        apply: { cookieJar: true },
      }).success,
    ).toBe(false);
    expect(AuthProfile.safeParse({ type: 'saml' }).success).toBe(false);
    expect(AuthProfile.safeParse({ type: 'bearer' }).success).toBe(false);
    expect(
      AuthProfile.safeParse({ type: 'apiKey', in: 'body', name: 'k', value: 'v' }).success,
    ).toBe(false);
  });
});
