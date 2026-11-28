import { describe, expect, it } from 'vitest';
import {
  formatJsonPointer,
  JsonPointerError,
  parseJsonPointer,
  resolveJsonPointer,
} from '../src/json-pointer.ts';

// RFC 6901, section 5.
const rfc = JSON.parse(`{
  "foo": ["bar", "baz"],
  "": 0,
  "a/b": 1,
  "c%d": 2,
  "e^f": 3,
  "g|h": 4,
  "i\\\\j": 5,
  "k\\"l": 6,
  " ": 7,
  "m~n": 8
}`);

describe('resolveJsonPointer', () => {
  it.each([
    ['', rfc],
    ['/foo', ['bar', 'baz']],
    ['/foo/0', 'bar'],
    ['/', 0],
    ['/a~1b', 1],
    ['/c%d', 2],
    ['/e^f', 3],
    ['/g|h', 4],
    ['/i\\j', 5],
    ['/k"l', 6],
    ['/ ', 7],
    ['/m~0n', 8],
  ])('finds the RFC 6901 example %j', (pointer, value) => {
    expect(resolveJsonPointer(rfc, pointer)).toEqual({ found: true, value });
  });

  it('names the first part of the pointer that does not exist', () => {
    const doc = { users: [{ email: 'a@example.com' }] };
    expect(resolveJsonPointer(doc, '/users/0/email')).toEqual({
      found: true,
      value: 'a@example.com',
    });
    expect(resolveJsonPointer(doc, '/users/1/email')).toEqual({
      found: false,
      missing: '/users/1',
    });
    expect(resolveJsonPointer(doc, '/users/0/name')).toEqual({
      found: false,
      missing: '/users/0/name',
    });
    expect(resolveJsonPointer('text', '/x')).toEqual({ found: false, missing: '/x' });
  });

  it('only accepts plain array indexes', () => {
    const doc = { list: ['a', 'b'] };
    for (const index of ['-', '01', '1.0', ' 1', 'length']) {
      expect(resolveJsonPointer(doc, `/list/${index}`).found).toBe(false);
    }
  });

  it('never walks into JavaScript internals', () => {
    for (const pointer of ['/__proto__', '/constructor', '/a/toString', '/hasOwnProperty']) {
      expect(resolveJsonPointer({ a: {} }, pointer).found).toBe(false);
    }
    // A real key that happens to be called __proto__ (as JSON.parse creates it) is fine.
    expect(resolveJsonPointer(JSON.parse('{"__proto__": 1}'), '/__proto__')).toEqual({
      found: true,
      value: 1,
    });
  });
});

describe('parseJsonPointer and formatJsonPointer', () => {
  it('round-trip escaped keys', () => {
    expect(parseJsonPointer('/a~1b/m~0n/~01')).toEqual(['a/b', 'm~n', '~1']);
    expect(formatJsonPointer(['a/b', 'm~n', '~1'])).toBe('/a~1b/m~0n/~01');
  });

  it('reject pointers without a leading slash and bad escapes', () => {
    expect(() => parseJsonPointer('foo')).toThrow(JsonPointerError);
    expect(() => parseJsonPointer('/a~2b')).toThrow('"~" must be followed by 0 or 1');
    expect(() => parseJsonPointer('/a~')).toThrow(JsonPointerError);
  });
});
