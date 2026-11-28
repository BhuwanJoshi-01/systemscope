import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { protocolCounts, stackSummary } from './StackPage.tsx';

const graph = buildGraph(
  Manifest.parse(
    parse(
      readFileSync(
        new URL('../../../../examples/demo-shop/systemscope.yaml', import.meta.url),
        'utf8',
      ),
    ),
  ),
);

describe('stackSummary', () => {
  const groups = stackSummary(graph);
  const group = (title: string) => groups.find((g) => g.title === title);

  it('groups technologies in reading order', () => {
    expect(groups.map((g) => g.title).slice(0, 3)).toEqual(['Languages', 'Frameworks', 'Runtimes']);
  });

  it('lists the nodes that use each technology, most used first', () => {
    expect(group('Languages')?.entries[0]).toMatchObject({
      id: 'typescript',
      nodes: ['web', 'admin', 'mobile', 'api', 'worker'],
    });
    expect(group('Databases')?.entries.map((e) => e.id)).toEqual(['postgresql']);
  });

  it('keeps unknown technologies under Other', () => {
    const custom = buildGraph(
      Manifest.parse({
        version: 1,
        name: 'x',
        nodes: { a: { kind: 'service', tech: ['in-house-rpc'] } },
      }),
    );
    expect(stackSummary(custom)).toEqual([
      { category: 'other', title: 'Other', entries: [{ id: 'in-house-rpc', nodes: ['a'] }] },
    ]);
  });
});

describe('protocolCounts', () => {
  it('counts connections by protocol, most used first', () => {
    const counts = protocolCounts(graph);
    expect(counts[0]).toEqual(['http', 5]);
    expect(Object.fromEntries(counts).sql).toBe(2);
  });
});
