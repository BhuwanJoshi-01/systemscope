import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ensureGitignore, initCommand, starterManifest } from '../src/cli/init.ts';
import type { Output } from '../src/cli/output.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { loadManifest } from '../src/manifest/load.ts';

const quiet = (): Output & { text: () => string } => {
  let buffer = '';
  return { write: (t) => (buffer += t), color: false, text: () => buffer };
};

const tempDir = () => mkdtempSync(join(tmpdir(), 'ss-init-'));

describe('starterManifest', () => {
  it('is valid as written', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'systemscope.yaml'), starterManifest('shop'));
    const result = await loadManifest(dir);
    expect(result.diagnostics).toEqual([]);
    expect(result.manifest?.name).toBe('shop');
  });

  it('quotes names that YAML would misread', () => {
    expect(starterManifest('yes')).toContain('name: "yes"');
    expect(starterManifest('my: app')).toContain('name: "my: app"');
    expect(starterManifest('shop-api')).toContain('name: shop-api');
  });
});

describe('initCommand', () => {
  it('creates the manifest and adds .systemscope/ to .gitignore', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@acme/orders' }));
    const out = quiet();
    expect(await initCommand(undefined, { cwd: dir }, out)).toBe(ExitCode.Ok);
    expect(readFileSync(join(dir, 'systemscope.yaml'), 'utf8')).toContain('name: orders');
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('.systemscope/');
    expect(out.text()).toContain('Created systemscope.yaml for "orders"');
  });

  it('refuses to overwrite unless forced', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'systemscope.yaml'), 'keep me');
    expect(await initCommand(dir, { cwd: dir }, quiet())).toBe(ExitCode.Usage);
    expect(readFileSync(join(dir, 'systemscope.yaml'), 'utf8')).toBe('keep me');
    expect(await initCommand(dir, { cwd: dir, force: true, name: 'fresh' }, quiet())).toBe(
      ExitCode.Ok,
    );
    expect(readFileSync(join(dir, 'systemscope.yaml'), 'utf8')).toContain('name: fresh');
  });
});

describe('ensureGitignore', () => {
  it('appends once, keeping existing content', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, '.gitignore'), 'node_modules');
    expect(await ensureGitignore(dir)).toBe(true);
    expect(await ensureGitignore(dir)).toBe(false);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe(
      'node_modules\n# SystemScope results and backups\n.systemscope/\n',
    );
  });
});
