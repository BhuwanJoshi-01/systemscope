import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { demoRequested, demoWorkspace } from './demo.ts';

describe('demoRequested', () => {
  it.each([
    ['?demo=1', true],
    ['?demo', true],
    ['?demo=true', true],
    ['?x=1&demo=yes', true],
    ['?demo=0', false],
    ['?demo=false', false],
    ['', false],
    ['?demonstration=1', false],
  ])('%s asks for the demo: %s', (search, expected) => {
    expect(demoRequested(search)).toBe(expected);
  });
});

describe('demoWorkspace', () => {
  it('wraps the bundled demo like a runner workspace', () => {
    const text = readFileSync(
      new URL('../../../../examples/demo-shop/systemscope.yaml', import.meta.url),
      'utf8',
    );
    const workspace = demoWorkspace(parse(text));
    expect(workspace.manifest?.name).toBe('Demo Shop');
    expect(Object.keys(workspace.manifest?.nodes ?? {})).toHaveLength(12);
    expect(workspace).toMatchObject({ stale: false, diagnostics: [], version: 'demo' });
  });
});
