import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fileForPath,
  loadWithIncludes,
  MAX_MANIFEST_FILE_BYTES,
} from '../src/manifest/includes.ts';

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-includes-'));
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  }
  return dir;
}

describe('loadWithIncludes', () => {
  it('merges sections from included files and globs', async () => {
    const dir = project({
      'systemscope.yaml':
        'version: 1\nname: shop\ninclude: [services/*.yaml, data.yaml]\nnodes:\n  web: { kind: frontend }\n',
      'services/api.yaml': 'nodes:\n  api: { kind: service }\ntests:\n  up: { type: health }\n',
      'services/worker.yaml': 'nodes:\n  worker: { kind: worker }\n',
      'data.yaml': 'nodes:\n  db: { kind: database }\ninclude: [more/cache.yaml]\n',
      'more/cache.yaml': 'nodes:\n  cache: { kind: cache }\n',
    });
    const result = await loadWithIncludes(join(dir, 'systemscope.yaml'));
    expect(result.diagnostics).toEqual([]);
    expect(Object.keys(result.value.nodes as object).sort()).toEqual([
      'api',
      'cache',
      'db',
      'web',
      'worker',
    ]);
    expect(result.files.map((f) => f.path.slice(dir.length + 1))).toEqual([
      'systemscope.yaml',
      'services/api.yaml',
      'services/worker.yaml',
      'data.yaml',
      'more/cache.yaml',
    ]);
    expect(fileForPath(result, ['nodes', 'cache', 'kind'])?.path).toBe(
      join(dir, 'more/cache.yaml'),
    );
    expect(fileForPath(result, ['name'])?.path).toBe(join(dir, 'systemscope.yaml'));
  });

  it('reports an entry defined in two files, with both places', async () => {
    const dir = project({
      'systemscope.yaml':
        'version: 1\nname: shop\ninclude: [b.yaml]\nnodes:\n  api: { kind: service }\n',
      'b.yaml': 'nodes:\n  api: { kind: worker }\n',
    });
    const [d] = (await loadWithIncludes(join(dir, 'systemscope.yaml'))).diagnostics;
    expect(d).toMatchObject({ code: 'SS112', file: join(dir, 'b.yaml'), line: 2, column: 3 });
    expect(d?.message).toBe('"nodes.api" is already defined in systemscope.yaml:5.');
  });

  it('reports missing includes, empty globs and cycles', async () => {
    const dir = project({
      'systemscope.yaml':
        'version: 1\nname: shop\nnodes: {}\ninclude: [nope.yaml, "extra/*.yaml", a.yaml]\n',
      'a.yaml': 'include: [systemscope.yaml]\n',
    });
    const codes = (await loadWithIncludes(join(dir, 'systemscope.yaml'))).diagnostics.map((d) => [
      d.code,
      d.severity,
    ]);
    expect(codes).toEqual([
      ['SS110', 'error'],
      ['SS110', 'warning'],
      ['SS111', 'error'],
    ]);
  });

  it('flags root-only and unknown sections in fragments', async () => {
    const dir = project({
      'systemscope.yaml': 'version: 1\nname: shop\nnodes: {}\ninclude: [frag.yaml]\n',
      'frag.yaml': 'name: other\nnodez:\n  x: { kind: service }\n',
    });
    const list = (await loadWithIncludes(join(dir, 'systemscope.yaml'))).diagnostics;
    expect(list.map((d) => [d.code, d.line])).toEqual([
      ['SS113', 1],
      ['SS101', 2],
    ]);
    expect(list[1]?.hint).toBe('Did you mean "nodes"?');
  });

  it('includes a file only once in diamond layouts', async () => {
    const dir = project({
      'systemscope.yaml': 'version: 1\nname: shop\nnodes: {}\ninclude: [a.yaml, b.yaml]\n',
      'a.yaml': 'include: [shared.yaml]\n',
      'b.yaml': 'include: [shared.yaml]\n',
      'shared.yaml': 'nodes:\n  db: { kind: database }\n',
    });
    const result = await loadWithIncludes(join(dir, 'systemscope.yaml'));
    expect(result.diagnostics).toEqual([]);
    expect(Object.keys(result.value.nodes as object)).toEqual(['db']);
  });

  it('stops at syntax errors and reports them with positions', async () => {
    const dir = project({ 'systemscope.yaml': 'version: 1\nnodes:\n  api: {kind: service\n' });
    const result = await loadWithIncludes(join(dir, 'systemscope.yaml'));
    expect(result.diagnostics[0]).toMatchObject({
      code: 'SS100',
      file: join(dir, 'systemscope.yaml'),
    });
  });
});

describe('what may be included', () => {
  const outside = 'nodes:\n  stolen:\n    kind: service\n';
  const codes = (result: Awaited<ReturnType<typeof loadWithIncludes>>) =>
    result.diagnostics.map((d) => d.code);

  it('only files in the manifest folder: never through .., an absolute path or a link', async () => {
    const dir = project({
      'outside.yaml': outside,
      'map/parts/ok.yaml': 'nodes:\n  api:\n    kind: service\n',
    });
    symlinkSync(join(dir, 'outside.yaml'), join(dir, 'map', 'linked.yaml'));
    writeFileSync(
      join(dir, 'map', 'systemscope.yaml'),
      `version: 1\nname: shop\ninclude: [../outside.yaml, ${join(dir, 'outside.yaml')}, linked.yaml, parts/../parts/ok.yaml]\n`,
    );
    const result = await loadWithIncludes(join(dir, 'map', 'systemscope.yaml'));
    expect(codes(result).filter((c) => c === 'SS116')).toHaveLength(3);
    expect(Object.keys((result.value as { nodes: object }).nodes)).toEqual(['api']);
  });

  it('never follows a link while matching a pattern', async () => {
    const dir = project({ 'elsewhere/x.yaml': outside });
    mkdirSync(join(dir, 'map'));
    symlinkSync(join(dir, 'elsewhere'), join(dir, 'map', 'more'));
    writeFileSync(
      join(dir, 'map', 'systemscope.yaml'),
      'version: 1\nname: shop\ninclude: ["more/**/*.yaml"]\n',
    );
    const result = await loadWithIncludes(join(dir, 'map', 'systemscope.yaml'));
    expect((result.value as { nodes?: object }).nodes).toBeUndefined();
  });

  it('reads only regular files, up to 4 MB', async () => {
    const dir = project({
      'big.yaml': `# ${'x'.repeat(MAX_MANIFEST_FILE_BYTES)}\n`,
      'systemscope.yaml': 'version: 1\nname: shop\ninclude: [big.yaml]\n',
    });
    const big = await loadWithIncludes(join(dir, 'systemscope.yaml'));
    expect(big.diagnostics.map((d) => d.message)).toContain(
      'Included file "big.yaml" could not be read: it is larger than 4 MB.',
    );
    // A manifest that is a device, such as /dev/zero, which never ends.
    const device = project({});
    symlinkSync('/dev/zero', join(device, 'systemscope.yaml'));
    const zero = await loadWithIncludes(join(device, 'systemscope.yaml'));
    expect(zero.diagnostics[0]?.message).toContain('it is not a regular file');
  });
});
