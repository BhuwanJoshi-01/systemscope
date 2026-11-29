import { diagnostic } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { attachPosition, locate, parseYaml } from '../src/manifest/yaml.ts';

const source = `version: 1
name: shop
nodes:
  api:
    kind: service
    lable: Orders API
    uses:
      - to: db
        protocol: sql
  db:
    kind: database
`;

describe('parseYaml', () => {
  it('parses a valid file to a plain value', () => {
    const file = parseYaml('/x/systemscope.yaml', source);
    expect(file.diagnostics).toEqual([]);
    expect(file.value).toMatchObject({ name: 'shop', nodes: { api: { kind: 'service' } } });
  });

  it('reports syntax errors with a position', () => {
    const file = parseYaml('/x/bad.yaml', 'name: shop\nnodes:\n  api: {kind: service\n');
    expect(file.value).toBeUndefined();
    expect(file.diagnostics[0]).toMatchObject({
      code: 'SS100',
      file: '/x/bad.yaml',
      line: expect.any(Number),
    });
  });

  it('reports duplicate keys', () => {
    const file = parseYaml(
      '/x/dup.yaml',
      'nodes:\n  api:\n    kind: service\n  api:\n    kind: worker\n',
    );
    expect(file.diagnostics[0]).toMatchObject({ code: 'SS105', line: 4, column: 3 });
    expect(file.diagnostics[0]?.message).toContain('appears twice');
  });
  it('shows at most one error per line and three in total', () => {
    const broken =
      'a: { b: x:y {z}, c }\nd: { e: f: g }\nh: [1, 2\ni: { j: k: l }\nm: { n: o: p }\n';
    const file = parseYaml('/x/cascade.yaml', broken);
    const syntax = file.diagnostics.filter((d) => d.code === 'SS100' && d.severity === 'error');
    expect(syntax.length).toBeLessThanOrEqual(3);
    expect(new Set(syntax.map((d) => d.line)).size).toBe(syntax.length);
  });
});

describe('a YAML alias bomb', () => {
  it('is a problem to fix, not a crash', () => {
    // Each anchor repeats the one before nine times: a few lines that would expand to millions.
    const lines = ['a: &a [x, x, x, x, x, x, x, x, x]'];
    let previous = 'a';
    for (const name of ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']) {
      lines.push(`${name}: &${name} [${Array(9).fill(`*${previous}`).join(', ')}]`);
      previous = name;
    }
    const file = parseYaml('/p/systemscope.yaml', lines.join('\n'));
    expect(file.value).toBeUndefined();
    expect(file.diagnostics.map((d) => [d.code, d.message])).toEqual([
      [
        'SS100',
        'This YAML uses its anchors (*name) so often that it would expand to a huge value.',
      ],
    ]);
  });
});

describe('locate and attachPosition', () => {
  const file = parseYaml('/x/systemscope.yaml', source);

  it.each([
    [['name'], 2, 7],
    [['nodes', 'api', 'kind'], 5, 11],
    [['nodes', 'api', 'uses', 0, 'to'], 8, 13],
    [['nodes', 'db'], 11, 5],
  ] as const)('%j is at %d:%d', (path, line, column) => {
    expect(locate(file, [...path])).toEqual({ line, column });
  });

  it('points at the key for unknown-key problems', () => {
    expect(locate(file, ['nodes', 'api', 'lable'], { key: true })).toEqual({ line: 6, column: 5 });
  });

  it('falls back to the parent for missing keys', () => {
    expect(locate(file, ['nodes', 'api', 'label'])).toEqual({ line: 5, column: 5 });
  });

  it('adds the file and position to a diagnostic', () => {
    const d = attachPosition(
      diagnostic('SS101', ['nodes', 'api', 'lable'], 'Unknown key "lable".'),
      file,
    );
    expect(d).toMatchObject({ file: '/x/systemscope.yaml', line: 6, column: 5 });
  });
});
