import type { Diagnostic } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { diagnosticKeys, errorsIn, locationOf, summarizeProblems } from './diagnostics.ts';

const at = (file: string | undefined, line?: number, column?: number): Diagnostic => ({
  code: 'SS101',
  severity: 'error',
  message: 'Unknown key "endpionts".',
  path: ['nodes', 'api', 'endpionts'],
  ...(file === undefined ? {} : { file }),
  ...(line === undefined ? {} : { line }),
  ...(column === undefined ? {} : { column }),
});

describe('locationOf', () => {
  const manifest = '/work/shop/systemscope.yaml';

  it('prints file:line:col relative to the manifest folder', () => {
    expect(locationOf(at('/work/shop/systemscope.yaml', 14, 5), manifest)).toBe(
      'systemscope.yaml:14:5',
    );
    expect(locationOf(at('/work/shop/services/api.yaml', 3), manifest)).toBe(
      'services/api.yaml:3:1',
    );
  });

  it('keeps paths outside the folder whole and works with Windows separators', () => {
    expect(locationOf(at('/elsewhere/x.yaml', 1, 1), manifest)).toBe('/elsewhere/x.yaml:1:1');
    expect(locationOf(at('C:\\shop\\api.yaml', 2, 4), 'C:\\shop\\systemscope.yaml')).toBe(
      'api.yaml:2:4',
    );
  });

  it('has nothing to say without a file, and only the file without a line', () => {
    expect(locationOf(at(undefined), manifest)).toBeUndefined();
    expect(locationOf(at('/work/shop/systemscope.yaml'), manifest)).toBe('systemscope.yaml');
  });
});

describe('errorsIn', () => {
  it('keeps errors only, in line order', () => {
    const warning: Diagnostic = { ...at('/a.yaml', 1), severity: 'warning', code: 'SS201' };
    expect(errorsIn([at('/a.yaml', 9), warning, at('/a.yaml', 2)]).map((d) => d.line)).toEqual([
      2, 9,
    ]);
  });
});

describe('diagnosticKeys', () => {
  it('stays unique when the same problem is reported twice', () => {
    const d = at('/a.yaml', 1, 1);
    const keys = diagnosticKeys([d, d, at('/a.yaml', 2, 1)]);
    expect(new Set(keys).size).toBe(3);
  });
});

describe('summarizeProblems', () => {
  it.each([
    [{ error: 0, warning: 0 }, 'none'],
    [{ error: 1, warning: 0 }, '1 error'],
    [{ error: 0, warning: 3 }, '3 warnings'],
    [{ error: 2, warning: 1 }, '2 errors and 1 warning'],
  ])('%o reads as %s', (counts, words) => {
    expect(summarizeProblems(counts)).toBe(words);
  });
});
