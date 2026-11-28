import { describe, expect, it } from 'vitest';
import { evaluateJsonPath, formatJsonPath, JsonPathError, parseJsonPath } from '../src/jsonpath.ts';
import { JSON_PATH_PATTERN } from '../src/schema/expect.ts';

const body = {
  token: 'abc',
  data: { items: [{ id: 7, 'unit price': 9.5 }, { id: 8 }] },
  'content-type': 'json',
  "it's": true,
  list: [1, 2, 3],
  nothing: null,
};

const at = (path: string) => evaluateJsonPath(body, path);

describe('evaluateJsonPath', () => {
  it.each([
    ['$', body],
    ['$.token', 'abc'],
    ['$.data.items[0].id', 7],
    ['$.data.items[1]', { id: 8 }],
    ['$.data.items[0]["unit price"]', 9.5],
    ['$["content-type"]', 'json'],
    ['$.content-type', 'json'],
    ["$['it\\'s']", true],
    ['$.nothing', null],
  ])('%s', (path, value) => {
    expect(at(path)).toEqual({ found: true, value });
  });

  it('names the first part of the path that does not exist', () => {
    expect(at('$.data.items[5].id')).toEqual({ found: false, missing: '$.data.items[5]' });
    expect(at('$.token.length')).toEqual({ found: false, missing: '$.token.length' });
    expect(at('$.nothing.x')).toEqual({ found: false, missing: '$.nothing.x' });
  });

  it('gives arrays only numeric indexes and never reaches JavaScript internals', () => {
    for (const path of ['$.list.length', '$.constructor', '$.__proto__', '$.data.toString']) {
      expect(at(path).found).toBe(false);
    }
    expect(at('$.data[0]').found).toBe(false);
    expect(evaluateJsonPath([10, 20], '$[1]')).toEqual({ found: true, value: 20 });
  });
});

describe('parseJsonPath', () => {
  it('turns paths into steps', () => {
    expect(parseJsonPath('$.a[0]["b c"].d_e$')).toEqual(['a', 0, 'b c', 'd_e$']);
  });

  it.each([
    ['token', 'must start with "$"'],
    ['$.', 'Expected a field name at position 3'],
    ['$.1abc', 'Expected a field name at position 3'],
    ['$[abc]', 'Expected an array index or a quoted name at position 3'],
    ['$["open', 'Missing closing quote'],
    ['$[0', 'Expected "]"'],
    ['$x', 'Unexpected "x" at position 2'],
  ])('rejects %s', (path, message) => {
    expect(() => parseJsonPath(path)).toThrow(JsonPathError);
    expect(() => parseJsonPath(path)).toThrow(message);
  });

  it('parses every path the schema accepts', () => {
    for (const path of [
      '$',
      '$.token',
      '$.items[0].id',
      '$["content-type"]',
      "$['a\\'b']",
      '$[12][3]',
    ]) {
      expect(JSON_PATH_PATTERN.test(path)).toBe(true);
      expect(() => parseJsonPath(path)).not.toThrow();
    }
  });
});

describe('formatJsonPath', () => {
  it('writes plain names with dots and odd ones quoted', () => {
    expect(formatJsonPath(['data', 'items', 0, 'unit price'])).toBe(
      '$.data.items[0]["unit price"]',
    );
  });
});
