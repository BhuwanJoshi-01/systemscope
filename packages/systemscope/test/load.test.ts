import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findManifest, loadManifest, tooWideRoot } from '../src/manifest/load.ts';

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-load-'));
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  }
  return dir;
}

const valid = `version: 1
name: shop
project:
  root: ./code
include: [api.yaml]
nodes:
  web:
    kind: frontend
    uses:
      - { to: api, protocol: http }
`;

describe('findManifest', () => {
  it('finds systemscope.yaml in a folder or a parent folder', async () => {
    const dir = project({ 'systemscope.yaml': valid, 'code/src/app.ts': '' });
    expect(await findManifest(dir)).toBe(join(dir, 'systemscope.yaml'));
    expect(await findManifest(join(dir, 'code/src'))).toBe(join(dir, 'systemscope.yaml'));
    expect(await findManifest(join(dir, 'systemscope.yaml'))).toBe(join(dir, 'systemscope.yaml'));
  });
  it('accepts the .yml spelling', async () => {
    const dir = project({ 'systemscope.yml': valid });
    expect(await findManifest(dir)).toBe(join(dir, 'systemscope.yml'));
  });
});

describe('loadManifest', () => {
  it('loads a valid manifest with its includes', async () => {
    const dir = project({
      'systemscope.yaml': valid,
      'api.yaml': 'nodes:\n  api: { kind: service }\n',
    });
    const result = await loadManifest(dir);
    expect(result.diagnostics).toEqual([]);
    expect(result.manifest?.name).toBe('shop');
    expect(result.graph?.edges.map((e) => e.id)).toEqual(['web->api']);
    expect(result.projectRoot).toBe(join(dir, 'code'));
    expect(result.files).toHaveLength(2);
    expect(result.version).toMatch(/^[0-9a-f]{16}$/);
  });

  it('puts schema errors in the file that defines them', async () => {
    const dir = project({
      'systemscope.yaml': valid,
      'api.yaml': 'nodes:\n  api:\n    kind: service\n    lable: Orders\n',
    });
    const result = await loadManifest(dir);
    expect(result.manifest).toBeUndefined();
    expect(result.diagnostics[0]).toMatchObject({
      code: 'SS101',
      file: join(dir, 'api.yaml'),
      line: 4,
      column: 5,
      hint: 'Did you mean "label"?',
    });
  });

  it('puts semantic errors at the right line', async () => {
    const dir = project({
      'systemscope.yaml': valid.replace('to: api', 'to: apii'),
      'api.yaml': 'nodes:\n  api: { kind: service }\n',
    });
    const [d] = (await loadManifest(dir)).diagnostics;
    expect(d).toMatchObject({
      code: 'SS200',
      file: join(dir, 'systemscope.yaml'),
      line: 10,
      hint: 'Did you mean "api"?',
    });
  });

  it('keeps the manifest when there are only warnings', async () => {
    const dir = project({
      'systemscope.yaml':
        'version: 1\nname: shop\nnodes:\n  api:\n    kind: service\n    uses: [{ to: api, protocol: http }]\n',
    });
    const result = await loadManifest(dir);
    expect(result.diagnostics.map((d) => d.severity)).toEqual(['warning']);
    expect(result.manifest).toBeDefined();
  });

  it('changes version when any file changes', async () => {
    const dir = project({
      'systemscope.yaml': valid,
      'api.yaml': 'nodes:\n  api: { kind: service }\n',
    });
    const before = (await loadManifest(dir)).version;
    writeFileSync(join(dir, 'api.yaml'), 'nodes:\n  api: { kind: worker }\n');
    expect((await loadManifest(dir)).version).not.toBe(before);
  });

  it('explains a missing manifest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ss-empty-'));
    const [d] = (await loadManifest(join(dir, 'systemscope.yaml'))).diagnostics;
    expect(d?.hint).toContain('systemscope init');
  });
});

describe('the project folder', () => {
  const manifest = (root: string) =>
    `version: 1\nname: shop\nproject:\n  root: ${root}\nnodes: {}\n`;

  it('may sit beside the manifest or above it, inside your home folder', async () => {
    const home = project({ 'code/shop/maps/systemscope.yaml': manifest('..') });
    const loaded = await loadManifest(join(home, 'code/shop/maps'), undefined, { homeDir: home });
    expect(loaded.diagnostics.filter((d) => d.code === 'SS114')).toEqual([]);
    expect(loaded.projectRoot).toBe(join(home, 'code/shop'));
  });

  it.each([
    ['the whole disk', '/'],
    ['your home folder', '../..'],
    ['the folder above it', '../../..'],
  ])('is refused when it is %s', async (_what, root) => {
    const home = project({ 'code/shop/systemscope.yaml': manifest(root) });
    const loaded = await loadManifest(join(home, 'code/shop'), undefined, { homeDir: home });
    const refused = loaded.diagnostics.find((d) => d.code === 'SS114');
    expect(refused?.severity).toBe('error');
    expect(refused?.line).toBe(4);
    expect(loaded.manifest).toBeUndefined();
  });

  it('is refused when a symlink in the project leads to your home folder', async () => {
    const home = project({ 'code/shop/systemscope.yaml': manifest('./everything') });
    symlinkSync(home, join(home, 'code/shop/everything'));
    const loaded = await loadManifest(join(home, 'code/shop'), undefined, { homeDir: home });
    expect(loaded.diagnostics.map((d) => d.code)).toContain('SS114');
  });

  it('says which folder is too wide', async () => {
    expect(await tooWideRoot('/', '/home/me')).toBe('/');
    expect(await tooWideRoot('/home', '/home/me')).toBe('/home');
    expect(await tooWideRoot('/home/me', '/home/me')).toBe('/home/me');
    expect(await tooWideRoot('/home/me/code', '/home/me')).toBeUndefined();
    expect(await tooWideRoot('/srv/app', '/home/me')).toBeUndefined();
  });
});
