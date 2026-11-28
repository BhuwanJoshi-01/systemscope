import { describe, expect, it } from 'vitest';
import { applySelection, highlightedId, issuesByNode } from './MapView.tsx';
import { logoTech, silhouetteOf } from './NodeCard.tsx';

describe('logoTech', () => {
  it.each([
    [['typescript', 'node', 'express'], 'express'],
    [['typescript', 'react', 'vite'], 'react'],
    [['postgresql'], 'postgresql'],
    [['typescript', 'node'], 'node'],
    [['in-house-thing'], undefined],
    [['typescript', 'bullmq'], 'typescript'],
  ])('%j shows %s', (tech, expected) => {
    expect(logoTech(tech)).toBe(expected);
  });
});

describe('silhouetteOf', () => {
  it.each([
    ['frontend', 'client'],
    ['mobile', 'client'],
    ['database', 'cylinder'],
    ['cache', 'cylinder'],
    ['queue', 'stack'],
    ['external', 'external'],
    ['email', 'external'],
    ['service', 'box'],
    ['worker', 'box'],
  ] as const)('%s is drawn as %s', (kind, silhouette) => {
    expect(silhouetteOf(kind)).toBe(silhouette);
  });
});

describe('issuesByNode', () => {
  it('counts open issues and keeps the worst severity', () => {
    const map = issuesByNode({
      a: { title: 'a', severity: 'low', nodes: ['api'] },
      b: { title: 'b', severity: 'high', nodes: ['api', 'db'] },
      c: { title: 'c', severity: 'critical', status: 'resolved', nodes: ['api'] },
    });
    expect(map.get('api')).toEqual({ count: 2, worst: 'high' });
    expect(map.get('db')).toEqual({ count: 1, worst: 'high' });
  });
});

describe('applySelection', () => {
  const node = (id: string) => ({
    id,
    type: 'system' as const,
    position: { x: 0, y: 0 },
    data: {} as never,
  });
  const edge = (id: string) => ({ id, source: 'a', target: 'b' });

  it('highlights the node that owns a selected endpoint', () => {
    const { nodes } = applySelection([node('api'), node('db')], [], {
      kind: 'endpoint',
      id: 'api.orders.get',
    });
    expect(nodes.map((n) => n.selected)).toEqual([true, undefined]);
  });

  it('highlights a selected edge and clears the old highlight', () => {
    const first = applySelection([node('api')], [edge('a->b'), edge('b->c')], {
      kind: 'edge',
      id: 'a->b',
    });
    const second = applySelection(first.nodes, first.edges, { kind: 'node', id: 'api' });
    expect(first.edges.map((e) => e.selected)).toEqual([true, undefined]);
    expect(second.edges.map((e) => e.selected)).toEqual([false, undefined]);
    expect(second.nodes[0]?.selected).toBe(true);
  });

  it('maps group selections to frame ids', () => {
    expect(highlightedId({ kind: 'group', id: 'core' })).toBe('g:core');
    expect(highlightedId(null)).toBeUndefined();
  });
});
