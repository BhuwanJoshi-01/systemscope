import { describe, expect, it } from 'vitest';
import { MANIFEST_FILE, MANIFEST_VERSION } from '../src/index.ts';

describe('spec entry point', () => {
  it('exposes the manifest version and file name', () => {
    expect(MANIFEST_VERSION).toBe(1);
    expect(MANIFEST_FILE).toBe('systemscope.yaml');
  });
});
