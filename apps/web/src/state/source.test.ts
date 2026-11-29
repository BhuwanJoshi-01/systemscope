import { describe, expect, it } from 'vitest';
import { initialSource, isDemo } from './source.ts';

describe('what is behind the page', () => {
  it('is a runner unless the address asks for the demo', () => {
    expect(initialSource('')).toBe('runner');
    expect(initialSource('?env=local')).toBe('runner');
    expect(initialSource('?demo=1')).toBe('demo');
    expect(initialSource('?demo=0')).toBe('runner');
  });

  it('is the page itself when it holds a map, whatever its address asks', () => {
    expect(initialSource('', true)).toBe('snapshot');
    expect(initialSource('?demo=1', true)).toBe('snapshot');
    expect(isDemo('snapshot')).toBe(false);
  });

  it('shows the demo for either reason', () => {
    expect(isDemo('demo')).toBe(true);
    expect(isDemo('no-runner')).toBe(true);
    expect(isDemo('runner')).toBe(false);
  });
});
