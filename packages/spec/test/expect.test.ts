import { describe, expect, it } from 'vitest';
import {
  Expect,
  Extract,
  ExtractSource,
  JsonPath,
  Matcher,
  StatusMatcher,
  statusMatches,
  Until,
} from '../src/schema/expect.ts';

describe('JsonPath', () => {
  it.each(['$', '$.token', '$.items[0].id', '$["content-type"]', "$['a b'].c", '$.a_b$c.d-e'])(
    'accepts %s',
    (path) => {
      expect(JsonPath.safeParse(path).success).toBe(true);
    },
  );
  it.each(['token', '$..token', '$.items[*]', '$[?(@.a)]', '$.a.', '$.(x)', '$[-1]'])(
    'rejects %s',
    (path) => {
      expect(JsonPath.safeParse(path).success).toBe(false);
    },
  );
});

describe('ExtractSource and Extract', () => {
  it.each(['$.access_token', 'header:location', 'cookie:session', 'status'])('accepts %s', (s) => {
    expect(ExtractSource.safeParse(s).success).toBe(true);
  });
  it.each(['header:', 'cookie:', 'body', 'header:bad name'])('rejects %j', (s) => {
    expect(ExtractSource.safeParse(s).success).toBe(false);
  });
  it('requires identifier-like variable names', () => {
    expect(Extract.safeParse({ token: '$.t', order_id: '$.id' }).success).toBe(true);
    expect(Extract.safeParse({ 'order-id': '$.id' }).success).toBe(false);
  });
});

describe('Matcher', () => {
  it.each([
    200,
    'paid',
    true,
    null,
    { gt: 0 },
    { type: 'string', matches: '^ord_' },
    { length: { gte: 1 } },
  ])('accepts %j', (m) => {
    expect(Matcher.safeParse(m).success).toBe(true);
  });
  it('rejects unknown operators', () => {
    expect(Matcher.safeParse({ greaterThan: 1 }).success).toBe(false);
    expect(Matcher.safeParse({ type: 'date' }).success).toBe(false);
  });
});

describe('StatusMatcher', () => {
  it.each([201, [200, 201], '2xx', '5xx'])('accepts %j', (s) => {
    expect(StatusMatcher.safeParse(s).success).toBe(true);
  });
  it.each([99, 600, '2XX', '6xx', [], 'ok'])('rejects %j', (s) => {
    expect(StatusMatcher.safeParse(s).success).toBe(false);
  });
});

describe('Expect and Until', () => {
  it('accepts a full expectation', () => {
    const result = Expect.safeParse({
      status: 201,
      headers: { 'content-type': { contains: 'json' } },
      body: { '$.id': { type: 'string' }, '$.total': { gt: 0 } },
      latency: { lt: '300ms' },
      schema: 'endpoint',
    });
    expect(result.success).toBe(true);
  });
  it('rejects a body key that is not a JSON path', () => {
    expect(Expect.safeParse({ body: { id: 1 } }).success).toBe(false);
  });
  it('accepts polling settings', () => {
    expect(Until.safeParse({ body: { '$.status': 'paid' }, timeout: '15s' }).success).toBe(true);
    expect(Until.safeParse({ timeout: 'soon' }).success).toBe(false);
  });
});

describe('statusMatches', () => {
  it.each([
    [201, 201, true],
    [201, 200, false],
    [[200, 201], 201, true],
    [[200, 201], 204, false],
    ['2xx', 204, true],
    ['2xx', 302, false],
    ['5xx', 503, true],
  ] as const)('%j against %i is %s', (matcher, status, expected) => {
    expect(statusMatches(matcher as never, status)).toBe(expected);
  });
});
