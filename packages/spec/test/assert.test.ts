import { describe, expect, it } from 'vitest';
import { checkValue, evaluateExpect, isRiskyPattern, jsonEqual, jsonType } from '../src/assert.ts';

describe('checkValue', () => {
  it('compares plain values for equality', () => {
    expect(checkValue('paid', 'paid', true)).toEqual([]);
    expect(checkValue('paid', 'pending', true)).toEqual(['expected "paid", got "pending"']);
    expect(checkValue(3, 3, true)).toEqual([]);
    expect(checkValue('paid', undefined, false)).toEqual(['expected "paid", but it is missing']);
  });

  it.each([
    [{ eq: { a: [1] } }, { a: [1] }, []],
    [{ ne: 'x' }, 'x', ['should not be "x"']],
    [{ gt: 0 }, 0, ['the value should be more than 0, got 0']],
    [{ gte: 1, lte: 10 }, 5, []],
    [{ lt: 5 }, 'five', ['should be a number, got "five"']],
    [
      { in: ['paid', 'shipped'] },
      'pending',
      ['should be one of ["paid","shipped"], got "pending"'],
    ],
    [{ contains: 'lamp' }, 'Desk lamp', []],
    [{ contains: 2 }, [1, 2, 3], []],
    [{ contains: 'x' }, ['a'], ['should contain "x", got ["a"]']],
    [{ matches: '^ord_' }, 'ord_1', []],
    [{ matches: '^ord_' }, 'inv_1', ['should match "^ord_", got "inv_1"']],
    [{ type: 'array' }, [], []],
    [{ type: 'object' }, null, ['should be an object, got null']],
    [{ length: 2 }, 'ab', []],
    [{ length: { gte: 1 } }, [], ['the length should be at least 1, got 0']],
    [{ empty: false }, {}, ['should not be empty']],
    [{ empty: true }, 5, ['has no length: 5']],
  ])('%j against %j', (matcher, value, problems) => {
    expect(checkValue(matcher as never, value, true)).toEqual(problems);
  });

  it('handles values that must or must not exist', () => {
    expect(checkValue({ exists: true }, undefined, false)).toEqual(['is missing']);
    expect(checkValue({ type: 'string' }, undefined, false)).toEqual(['is missing']);
    expect(checkValue({ exists: false }, undefined, false)).toEqual([]);
    expect(checkValue({ exists: false }, 1, true)).toEqual(['should be missing, got 1']);
  });

  it('refuses patterns that can hang, and bad patterns', () => {
    expect(checkValue({ matches: '(a+)+$' }, 'aaaa', true)).toEqual([
      'the pattern "(a+)+$" repeats a repetition, which can hang; simplify it',
    ]);
    expect(checkValue({ matches: '(' }, 'x', true)).toEqual([
      '"(" is not a valid regular expression',
    ]);
  });
});

describe('isRiskyPattern', () => {
  it.each([
    ['(a+)+', true],
    ['(.*)*', true],
    ['(\\w+){2,}', true],
    ['^ord_\\d+$', false],
    ['(abc)+', false],
    ['[a-z]+', false],
  ])('%s risky: %s', (pattern, risky) => {
    expect(isRiskyPattern(pattern)).toBe(risky);
  });
});

describe('evaluateExpect', () => {
  const answer = {
    status: 201,
    headers: { 'Content-Type': 'application/json', 'x-request-id': 'r1' },
    text: JSON.stringify({ id: 'ord_7', status: 'pending', items: [1, 2] }),
    durationMs: 120.4,
  };

  it('checks status, headers, body paths and latency', () => {
    const results = evaluateExpect(
      {
        status: '2xx',
        headers: { 'content-type': { contains: 'json' }, 'x-trace': { exists: false } },
        body: { '$.id': { matches: '^ord_' }, '$.status': 'paid', '$.items': { length: 2 } },
        latency: { lt: '100ms' },
      },
      answer,
    );
    expect(results.map((r) => [r.what, r.ok])).toEqual([
      ['status', true],
      ['header content-type', true],
      ['header x-trace', true],
      ['$.id', true],
      ['$.status', false],
      ['$.items', true],
      ['latency', false],
    ]);
    expect(results.find((r) => r.what === '$.status')?.problems).toEqual([
      'expected "paid", got "pending"',
    ]);
    expect(results.find((r) => r.what === 'latency')?.problems).toEqual([
      'the time in ms should be less than 100, got 120',
    ]);
  });

  it('explains a body that is not JSON, and leaves schemas to the runner', () => {
    const results = evaluateExpect(
      { body: { '$.id': { exists: true } }, schema: { type: 'object' } },
      { status: 200, headers: {}, text: '<html>' },
    );
    expect(results.map((r) => r.problems)).toEqual([
      ['the answer is not JSON'],
      ['schema checks need the runner'],
    ]);
    const checked = evaluateExpect({ schema: { type: 'object' } }, answer, () => []);
    expect(checked).toEqual([{ what: 'schema', ok: true, problems: [] }]);
  });

  it('fails a status outside the expected ones', () => {
    expect(evaluateExpect({ status: [200, 204] }, answer)[0]?.problems).toEqual([
      'expected [200,204], got 201',
    ]);
  });
});

describe('jsonEqual and jsonType', () => {
  it('compares deeply, ignoring key order', () => {
    expect(jsonEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: undefined }, {})).toBe(false);
  });

  it('names JSON types', () => {
    expect([null, [], {}, 'x', 1, true].map(jsonType)).toEqual([
      'null',
      'array',
      'object',
      'string',
      'number',
      'boolean',
    ]);
  });
});
