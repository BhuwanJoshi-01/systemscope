import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import ELK from 'elkjs/lib/elk.bundled.js';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { groupPath, layoutGraph, liftEdges, NODE_WIDTH, toElkGraph } from './layout.ts';
import { warmUpGraph } from './useLayout.ts';

const demo = buildGraph(
  Manifest.parse(
    parse(
      readFileSync(
        new URL('../../../../examples/demo-shop/systemscope.yaml', import.meta.url),
        'utf8',
      ),
    ),
  ),
);

describe('toElkGraph', () => {
  it('nests nodes inside their group frames', () => {
    const elk = toElkGraph(demo);
    const clients = elk.children?.find((c) => c.id === 'g:clients');
    expect(clients?.children?.map((c) => c.id)).toEqual(['n:web', 'n:admin', 'n:mobile']);
  });

  it('points subscribe edges the way data flows, lifted to the groups they join', () => {
    // The worker (core) subscribes to the job queue (data): data flows data -> core.
    const root = toElkGraph(demo).edges?.map((e) => `${e.sources[0]}>${e.targets[0]}`);
    expect(root).toContain('g:data>g:core');
    expect(root).toContain('g:clients>g:core');
  });

  it('merges edges that join the same two groups', () => {
    const root = toElkGraph(demo).edges ?? [];
    const pairs = root.map((e) => `${e.sources[0]}>${e.targets[0]}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    // Three apps call the API, but clients -> core is one edge at the top level.
    expect(pairs.filter((p) => p === 'g:clients>g:core')).toHaveLength(1);
  });
});

const nested = buildGraph(
  Manifest.parse({
    version: 1,
    name: 'nested',
    groups: {
      outer: { label: 'Outer' },
      inner: { label: 'Inner', parent: 'outer' },
      other: { label: 'Other' },
    },
    nodes: {
      a: {
        kind: 'service',
        group: 'inner',
        uses: [
          { to: 'b', protocol: 'http' },
          { to: 'c', protocol: 'sql' },
          { to: 'd', protocol: 'http' },
        ],
      },
      b: { kind: 'service', group: 'inner' },
      c: { kind: 'database', group: 'outer' },
      d: { kind: 'service', group: 'other' },
      loose: { kind: 'external', uses: [{ to: 'a', protocol: 'http' }] },
    },
  }),
);

describe('liftEdges', () => {
  const lifted = liftEdges(nested);
  const pairs = (container: string) =>
    (lifted.get(container) ?? []).map((e) => `${e.sources[0]}>${e.targets[0]}`);

  it('keeps an edge inside the innermost group that holds both ends', () => {
    expect(pairs('inner')).toEqual(['n:a>n:b']);
    expect(pairs('outer')).toEqual(['g:inner>n:c']);
  });

  it('lifts edges between top-level groups and loose nodes to the root', () => {
    expect(pairs('root')).toEqual(['g:outer>g:other', 'n:loose>g:outer']);
  });

  it('follows the chain of groups outermost first', () => {
    expect(groupPath(nested, 'a')).toEqual(['outer', 'inner']);
    expect(groupPath(nested, 'loose')).toEqual([]);
  });
});

describe('layoutGraph', () => {
  it('places every node and frame, clients left and data right', async () => {
    const layout = await layoutGraph(demo, new ELK());
    expect(layout.nodes.size).toBe(demo.nodes.size);
    expect(layout.groups.size).toBe(demo.groups.size);
    const left = (group: string) => layout.groups.get(group)?.x ?? Number.NaN;
    expect(left('clients')).toBeLessThan(left('core'));
    expect(left('core')).toBeLessThan(left('data'));
  });

  it('makes frames big enough for their nodes', async () => {
    const layout = await layoutGraph(demo, new ELK());
    const data = layout.groups.get('data');
    expect(data?.width).toBeGreaterThanOrEqual(NODE_WIDTH);
    for (const id of ['db', 'cache', 'jobs']) {
      const position = layout.nodes.get(id);
      expect(position?.x).toBeGreaterThanOrEqual(0);
      expect((position?.x ?? 0) + NODE_WIDTH).toBeLessThanOrEqual(data?.width ?? 0);
    }
  });
});

describe('warmUpGraph', () => {
  it('is a valid small map that the layout accepts', async () => {
    const graph = warmUpGraph();
    expect(graph.nodes.size).toBe(24);
    expect(graph.groups.size).toBe(3);
    const layout = await layoutGraph(graph, new ELK());
    expect(layout.nodes.size).toBe(24);
  });
});
