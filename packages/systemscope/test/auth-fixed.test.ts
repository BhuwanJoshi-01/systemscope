import type { AuthProfile } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import {
  type AuthAddition,
  fixedAuth,
  isFixedProfile,
  NO_AUTH,
  withAuth,
} from '../src/engine/auth.ts';

/** Stands in for the runner: every ${env:NAME} becomes "value-of-NAME". */
const render = async (template: string) =>
  template.replace(/\$\{env:([A-Z_]+)\}/g, (_whole, name: string) => `value-of-${name}`);

const fixed = (profile: AuthProfile) => {
  if (!isFixedProfile(profile)) throw new Error('not a fixed profile');
  return fixedAuth(profile, render);
};

describe('fixedAuth', () => {
  it('sends a bearer token', async () => {
    expect(await fixed({ type: 'bearer', token: '${env:API_TOKEN}' })).toEqual({
      headers: { authorization: 'Bearer value-of-API_TOKEN' },
      query: {},
      cookies: {},
    });
  });

  it('sends an API key in a header, the query or a cookie', async () => {
    const key = (where: 'header' | 'query' | 'cookie') =>
      fixed({ type: 'apiKey', in: where, name: 'X-Api-Key', value: '${env:KEY}' });
    expect((await key('header')).headers).toEqual({ 'x-api-key': 'value-of-KEY' });
    expect((await key('query')).query).toEqual({ 'X-Api-Key': 'value-of-KEY' });
    expect((await key('cookie')).cookies).toEqual({ 'X-Api-Key': 'value-of-KEY' });
  });

  it('encodes basic credentials as UTF-8', async () => {
    const added = await fixed({ type: 'basic', username: 'zoë', password: '${env:PASSWORD}' });
    const encoded = added.headers.authorization?.replace('Basic ', '') ?? '';
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe('zoë:value-of-PASSWORD');
  });

  it('sends a fixed cookie', async () => {
    expect(
      (await fixed({ type: 'cookie', name: 'session', value: '${env:SESSION}' })).cookies,
    ).toEqual({
      session: 'value-of-SESSION',
    });
  });

  it('knows which profiles are fixed', () => {
    expect(isFixedProfile({ type: 'bearer', token: 'x' })).toBe(true);
    expect(
      isFixedProfile({ type: 'oauth2', tokenUrl: 'https://a', clientId: 'b', clientSecret: 'c' }),
    ).toBe(false);
  });
});

describe('withAuth', () => {
  const request = {
    method: 'GET',
    url: 'http://127.0.0.1:4401/orders?page=2&api_key=mine',
    headers: { accept: 'application/json', authorization: 'Bearer mine', cookie: 'theme=dark' },
  };

  it('adds headers, query values and cookies, the profile winning', () => {
    const added: AuthAddition = {
      headers: { authorization: 'Bearer profile' },
      query: { api_key: 'profile-key' },
      cookies: { session: 's1', csrf: 'c1' },
    };
    expect(withAuth(request, added)).toEqual({
      method: 'GET',
      url: 'http://127.0.0.1:4401/orders?page=2&api_key=profile-key',
      headers: {
        accept: 'application/json',
        authorization: 'Bearer profile',
        cookie: 'theme=dark; session=s1; csrf=c1',
      },
    });
  });

  it('changes nothing without a profile', () => {
    expect(withAuth(request, NO_AUTH)).toEqual(request);
  });
});
