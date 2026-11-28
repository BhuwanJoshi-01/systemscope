import { describe, expect, it } from 'vitest';
import { parsePreference, resolveTheme } from './theme.ts';

describe('theme', () => {
  it('is dark unless light or system was chosen', () => {
    expect(parsePreference(null)).toBe('dark');
    expect(parsePreference('neon')).toBe('dark');
    expect(parsePreference('light')).toBe('light');
    expect(parsePreference('system')).toBe('system');
  });

  it('follows the system only when asked to', () => {
    expect(resolveTheme('system', true)).toBe('light');
    expect(resolveTheme('system', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('light', false)).toBe('light');
  });
});
