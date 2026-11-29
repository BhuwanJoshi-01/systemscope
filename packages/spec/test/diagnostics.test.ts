import { describe, expect, it } from 'vitest';
import {
  countBySeverity,
  DIAGNOSTIC_CODES,
  diagnostic,
  formatPath,
  hasErrors,
  sortDiagnostics,
} from '../src/diagnostics.ts';

describe('diagnostic', () => {
  it('uses the default severity of its code', () => {
    expect(diagnostic('SS200', ['nodes', 'api'], 'x').severity).toBe('error');
    expect(diagnostic('SS210', [], 'x').severity).toBe('warning');
    expect(diagnostic('SS214', [], 'x').severity).toBe('info');
  });
  it('lets a caller override severity and add a hint', () => {
    const d = diagnostic('SS200', [], 'x', { severity: 'warning', hint: 'add it' });
    expect(d).toMatchObject({ severity: 'warning', hint: 'add it' });
  });
  it('has a title for every code', () => {
    for (const [code, info] of Object.entries(DIAGNOSTIC_CODES)) {
      expect(code).toMatch(/^SS\d{3}$/);
      expect(info.title.length).toBeGreaterThan(3);
    }
  });
});

describe('formatPath', () => {
  it.each([
    [[], '(root)'],
    [['nodes', 'api', 'uses', 0, 'to'], 'nodes.api.uses[0].to'],
    [['nodes', 'api', 'endpoints', 'orders.get'], 'nodes.api.endpoints["orders.get"]'],
    [['tests', 'smoke-1'], 'tests.smoke-1'],
  ] as const)('%j -> %s', (path, text) => {
    expect(formatPath([...path])).toBe(text);
  });
});

describe('sorting and counting', () => {
  const list = [
    diagnostic('SS214', ['b'], 'info'),
    diagnostic('SS210', ['a'], 'warning'),
    { ...diagnostic('SS101', ['z'], 'error late'), file: 'a.yaml', line: 9 },
    { ...diagnostic('SS101', ['y'], 'error early'), file: 'a.yaml', line: 2 },
  ];
  it('puts errors first, in file order', () => {
    expect(sortDiagnostics(list).map((d) => d.message)).toEqual([
      'error early',
      'error late',
      'warning',
      'info',
    ]);
  });
  it('counts by severity', () => {
    expect(countBySeverity(list)).toEqual({ error: 2, warning: 1, info: 1 });
    expect(hasErrors(list)).toBe(true);
    const [first] = list;
    if (!first) throw new Error('the list is empty');
    expect(hasErrors([first])).toBe(false);
  });
});
