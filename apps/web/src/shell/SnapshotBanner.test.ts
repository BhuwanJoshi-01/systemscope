import { describe, expect, it } from 'vitest';
import { omissionText } from './SnapshotBanner.tsx';

describe('what an export left out', () => {
  it('is said in one sentence, or not at all', () => {
    expect(omissionText(['addresses', 'issues'])).toBe(
      'Environment addresses and issues were left out.',
    );
    expect(omissionText(['issues', 'addresses'])).toBe(
      'Environment addresses and issues were left out.',
    );
    expect(omissionText(['addresses'])).toBe('Environment addresses were left out.');
    expect(omissionText(['issues'])).toBe('Issues were left out.');
    expect(omissionText([])).toBeUndefined();
  });
});
