import { applyOps, buildGraph, type Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { addPart, connect, deleteArrow, deletePart, newPartId, protocolFor } from './map-edits.ts';

const manifest = {
  version: 1,
  name: 'Shop',
  nodes: {
    web: {
      kind: 'frontend',
      uses: [
        { to: 'api', protocol: 'http' },
        { to: 'cdn', protocol: 'http' },
      ],
    },
    admin: { kind: 'frontend', uses: [{ to: 'api', protocol: 'http' }] },
    api: { kind: 'service', uses: [{ to: 'db', protocol: 'sql' }] },
    db: { kind: 'database', tech: ['postgresql'] },
    cache: { kind: 'cache' },
    cdn: { kind: 'external' },
  },
} as unknown as Manifest;
const graph = buildGraph(manifest);

describe('editing the map', () => {
  it('names new parts so they do not clash', () => {
    expect(newPartId(graph)).toBe('new-part');
    const { id, edit } = addPart(graph);
    const more = buildGraph(applyOps(manifest, [edit]));
    expect(id).toBe('new-part');
    expect(more.nodes.get('new-part')?.label).toBe('New part');
    expect(newPartId(more)).toBe('new-part-2');
  });

  it('draws an arrow in the protocol its target speaks, once', () => {
    expect(protocolFor(graph.nodes.get('db') as never)).toBe('sql');
    expect(protocolFor(graph.nodes.get('cache') as never)).toBe('redis');
    expect(connect(graph, 'web', 'cache')).toEqual({
      op: 'append',
      path: ['nodes', 'web', 'uses'],
      value: { to: 'cache', protocol: 'redis' },
    });
    expect(connect(graph, 'web', 'api')).toBeUndefined();
    expect(connect(graph, 'api', 'api')).toBeUndefined();
  });

  it('removes a part with the arrows to it, keeping the other arrows', () => {
    const edits = deletePart(graph, 'api');
    expect(edits).toEqual([
      { op: 'remove', path: ['nodes', 'admin', 'uses'] },
      { op: 'remove', path: ['nodes', 'web', 'uses', 0] },
      { op: 'remove', path: ['nodes', 'api'] },
    ]);
    const after = applyOps(manifest, edits);
    expect(after.nodes.web?.uses).toEqual([{ to: 'cdn', protocol: 'http' }]);
    expect(after.nodes.admin).toEqual({ kind: 'frontend' });
    expect(after.nodes).not.toHaveProperty('api');
  });

  it('removes one arrow by its place in the list that declares it', () => {
    expect(applyOps(manifest, deleteArrow(graph, 'web->cdn')).nodes.web?.uses).toEqual([
      { to: 'api', protocol: 'http' },
    ]);
    expect(deleteArrow(graph, 'nope->x')).toEqual([]);
    expect(deleteArrow(graph, 'api->db')).toEqual([
      { op: 'remove', path: ['nodes', 'api', 'uses'] },
    ]);
  });
});
