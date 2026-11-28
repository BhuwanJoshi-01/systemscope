import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findManifest, loadManifest } from '../src/manifest/load.ts';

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
