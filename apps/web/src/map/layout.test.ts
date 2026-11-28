import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import ELK from 'elkjs/lib/elk.bundled.js';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { layoutGraph, NODE_WIDTH, toElkGraph } from './layout.ts';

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

  it('points subscribe edges the way data flows', () => {
    const edge = toElkGraph(demo).edges?.find((e) => e.id === 'e:worker->jobs');
    expect(edge).toMatchObject({ sources: ['n:jobs'], targets: ['n:worker'] });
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
