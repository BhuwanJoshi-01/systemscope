import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createProgram, run } from '../src/cli.ts';
import { ExitCode } from '../src/exit-codes.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('cli', () => {
  it('reports the package version', () => {
    expect(createProgram().version()).toBe(pkg.version);
  });

  it('exits 0 for --version and --help', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(await run(['node', 'systemscope', '--version'])).toBe(ExitCode.Ok);
      expect(await run(['node', 'systemscope', '--help'])).toBe(ExitCode.Ok);
    } finally {
      write.mockRestore();
    }
  });

  it('exits 2 for an unknown option', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(await run(['node', 'systemscope', '--no-such-flag'])).toBe(ExitCode.Usage);
    } finally {
      write.mockRestore();
    }
  });
});
