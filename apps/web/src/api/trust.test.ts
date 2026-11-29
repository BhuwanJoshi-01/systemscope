import { describe, expect, it } from 'vitest';
import { describeReach } from './trust.ts';

const reach = (hosts: number, hidden: number, files: number, envVars: number) => ({
  projectRoot: '/work/shop',
  hosts: Array.from({ length: hosts }, (_, i) => `h${i}`),
  hiddenAddresses: Array.from({ length: hidden }, (_, i) => `a${i}`),
  files: Array.from({ length: files }, (_, i) => `f${i}`),
  envVars: Array.from({ length: envVars }, (_, i) => `V${i}`),
});

describe('describeReach', () => {
  it.each([
    [reach(6, 1, 1, 2), '7 addresses, 1 file and 2 environment variables'],
    [reach(1, 0, 0, 0), '1 address'],
    [reach(2, 0, 0, 1), '2 addresses and 1 environment variable'],
    [reach(0, 0, 3, 0), '0 addresses and 3 files'],
  ])('%#: %s', (input, words) => {
    expect(describeReach(input)).toBe(words);
  });
});
