import { describe, expect, it } from 'vitest';
import { REDACTED, Redactor } from '../src/secrets/redact.ts';

const R = REDACTED;

describe('secrets in query strings', () => {
  it('are hidden in the form a URL gives them, with + for a space and %21 for !', () => {
    const redactor = new Redactor();
    // Built at run time, so the secret scanner never sees a literal.
    const secret = ['Summer', '2024!', "(it's)~*"].join(' ');
    redactor.track(secret);
    const url = new URL('https://api.example.com/login');
    url.searchParams.append('pass', secret);
    expect(url.href).toContain('Summer+2024%21');
    const shown = redactor.string(url.href);
    expect(shown).not.toContain('Summer');
    expect(shown).toContain('pass=');
    // The other forms still are.
    for (const form of [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]) {
      expect(redactor.string(`x ${form} y`)).not.toContain('Summer');
    }
  });
});

describe('Redactor.string', () => {
  it('hides tracked values, the longest first', () => {
    const redactor = new Redactor();
    redactor.track('abcd');
    redactor.track('abcdef');
    expect(redactor.string('x abcdef y abcd z')).toBe(`x ${R} y ${R} z`);
  });

  it('ignores values too short to hide safely', () => {
    const redactor = new Redactor();
    redactor.track('abc');
    expect(redactor.string('abc')).toBe('abc');
  });

  it('hides the URL-encoded and JSON-escaped forms too', () => {
    const redactor = new Redactor();
    redactor.track('p@ss word');
    redactor.track('a"b\\c');
    expect(redactor.string('/login?pw=p%40ss%20word')).toBe(`/login?pw=${R}`);
    expect(redactor.string(JSON.stringify({ v: 'a"b\\c' }))).toBe(`{"v":"${R}"}`);
  });

  it('treats regular expression characters in secrets literally', () => {
    const redactor = new Redactor();
    redactor.track('a.b*c');
    expect(redactor.string('a.b*c axbbc')).toBe(`${R} axbbc`);
  });
});

describe('Redactor.headers', () => {
  it('keeps the auth scheme and hides the credential', () => {
    const redactor = new Redactor();
    expect(
      redactor.headers({
        Authorization: 'Bearer eyJhbGciOi.payload.sig',
        'Proxy-Authorization': 'opaque',
      }),
    ).toEqual({ Authorization: `Bearer ${R}`, 'Proxy-Authorization': R });
  });

  it('keeps cookie names and attributes', () => {
    const redactor = new Redactor();
    expect(
      redactor.headers({
        cookie: 'session=abc123; theme=dark',
        'set-cookie': ['session=abc123; Path=/; HttpOnly', 'csrf=xyz; SameSite=Strict'],
      }),
    ).toEqual({
      cookie: `session=${R}; theme=${R}`,
      'set-cookie': [`session=${R}; Path=/; HttpOnly`, `csrf=${R}; SameSite=Strict`],
    });
  });

  it('hides known secret headers, names from the manifest and tracked values', () => {
    const redactor = new Redactor(['X-Tenant-Signature']);
    redactor.track('t0p-s3cret');
    expect(
      redactor.headers({
        'x-api-key': 'k',
        'X-Tenant-Signature': 'sig',
        'x-request-id': 'id-t0p-s3cret',
        accept: 'application/json',
        missing: undefined,
      }),
    ).toEqual({
      'x-api-key': R,
      'X-Tenant-Signature': R,
      'x-request-id': `id-${R}`,
      accept: 'application/json',
    });
  });
});

describe('Redactor.isSecretKey', () => {
  const redactor = new Redactor(['merchant_ref']);
  it.each([
    'password',
    'userPassword',
    'access_token',
    'refreshToken',
    'api-key',
    'clientSecret',
    'otp',
    'PIN',
    'Merchant-Ref',
  ])('%s is secret', (name) => {
    expect(redactor.isSecretKey(name)).toBe(true);
  });

  it.each(['email', 'footprint', 'pinned', 'keyboard', 'author', 'status'])(
    '%s is not secret',
    (name) => {
      expect(redactor.isSecretKey(name)).toBe(false);
    },
  );
});

describe('Redactor.url', () => {
  it('hides passwords, secret query parameters and tracked values', () => {
    const redactor = new Redactor();
    redactor.track('order-secret-42');
    expect(
      redactor.url('https://user:hunter22@api.example.com/orders/order-secret-42?token=abc&page=2'),
    ).toBe(`https://user:${R}@api.example.com/orders/${R}?token=${R}&page=2`);
  });

  it('still hides tracked values in text that is not a URL', () => {
    const redactor = new Redactor();
    redactor.track('t0p-s3cret');
    expect(redactor.url('not a url t0p-s3cret')).toBe(`not a url ${R}`);
  });
});

describe('Redactor.value', () => {
  it('hides secret fields and tracked values deep inside, without changing the input', () => {
    const redactor = new Redactor();
    redactor.track('t0p-s3cret');
    const body = {
      email: 'a@example.com',
      password: 'hunter2',
      pin: 1234,
      profile: { note: 'my key is t0p-s3cret', tokens: [{ token: 'x' }] },
      list: ['t0p-s3cret', 7, null],
    };
    const copy = structuredClone(body);
    expect(redactor.value(body)).toEqual({
      email: 'a@example.com',
      password: R,
      pin: R,
      profile: { note: `my key is ${R}`, tokens: [{ token: R }] },
      list: [R, 7, null],
    });
    expect(body).toEqual(copy);
  });

  it('survives circular data', () => {
    const redactor = new Redactor();
    const loop: Record<string, unknown> = { name: 'loop' };
    loop.self = loop;
    expect(redactor.value(loop)).toEqual({ name: 'loop', self: '[circular]' });
  });
});
