import { describe, expect, it } from 'vitest';
import { type Answer, cookiesOf, extractAll, headerOf } from '../src/engine/extract.ts';

const answer = (body: string, headers: Answer['headers'] = {}, status = 200): Answer => ({
  status,
  headers,
  body: new TextEncoder().encode(body),
});

const login = answer(JSON.stringify({ token: 'tok-1', user: { id: 42, roles: ['admin'] } }), {
  'content-type': 'application/json',
  'X-Request-Id': 'req-9',
  'set-cookie': ['session="abc 123"; Path=/; HttpOnly', 'csrf=xyz; SameSite=Strict'],
});

describe('extractAll', () => {
  it('reads JSON paths, headers, cookies and the status', () => {
    expect(
      extractAll(
        {
          token: '$.token',
          userId: '$.user.id',
          role: '$.user.roles[0]',
          requestId: 'header:x-request-id',
          session: 'cookie:session',
          code: 'status',
        },
        login,
      ),
    ).toEqual({
      values: {
        token: 'tok-1',
        userId: 42,
        role: 'admin',
        requestId: 'req-9',
        session: 'abc 123',
        code: 200,
      },
      problems: [],
    });
  });

  it('reports every missing value, not only the first', () => {
    expect(
      extractAll(
        {
          token: '$.access_token',
          requestId: 'header:x-trace',
          session: 'cookie:sid',
          bad: '$.[',
          odd: 'body',
        },
        login,
      ).problems,
    ).toEqual([
      'token: the answer has nothing at $.access_token.',
      'requestId: the answer has no x-trace header.',
      'session: the answer set no sid cookie.',
      'bad: Expected a field name at position 3 of $.[.',
      'odd: "body" is not a JSON path, header:, cookie: or status.',
    ]);
  });

  it('explains when a body is not JSON', () => {
    expect(extractAll({ token: '$.token', code: 'status' }, answer('<html>', {}, 502))).toEqual({
      values: { code: 502 },
      problems: ['token: the answer is not JSON, so $.token cannot be read.'],
    });
  });
});

describe('cookiesOf and headerOf', () => {
  it('reads cookie names and values without attributes', () => {
    expect(Object.fromEntries(cookiesOf(login.headers))).toEqual({
      session: 'abc 123',
      csrf: 'xyz',
    });
    expect(cookiesOf({ 'set-cookie': 'single=1; Secure' }).get('single')).toBe('1');
    expect(cookiesOf({ 'set-cookie': ['=no-name', 'novalue'] }).size).toBe(0);
  });

  it('finds headers whatever their case and joins repeated ones', () => {
    expect(headerOf(login.headers, 'X-REQUEST-ID')).toBe('req-9');
    expect(headerOf({ via: ['a', 'b'] }, 'Via')).toBe('a, b');
    expect(headerOf({}, 'missing')).toBeUndefined();
  });
});
