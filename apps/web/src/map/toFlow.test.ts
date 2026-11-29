import { readFileSync } from 'node:fs';
import { buildGraph, Manifest } from '@systemscope/spec';
import ELK from 'elkjs/lib/elk.bundled.js';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { layoutGraph, NODE_HEIGHT, NODE_WIDTH } from './layout.ts';
import { largeMapStart, minimapClass } from './MapView.tsx';
import { toFlow } from './toFlow.ts';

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
const flow = toFlow(demo, await layoutGraph(demo, new ELK()));

describe('toFlow', () => {
  it('declares every size up front, so nothing waits for the DOM to be measured', () => {
    for (const node of flow.nodes) {
      expect(node.measured).toEqual({ width: node.width, height: node.height });
      expect(node.width).toBeGreaterThan(0);
    }
  });

  it('puts card handles at the middle of the left and right sides', () => {
    const api = flow.nodes.find((n) => n.id === 'api');
    const middle = (h: { x: number; y: number; width?: number; height?: number }) => ({
      x: h.x + (h.width ?? 0) / 2,
      y: h.y + (h.height ?? 0) / 2,
    });
    const [target, source] = api?.handles ?? [];
    expect(target?.type).toBe('target');
    expect(middle(target ?? { x: -1, y: -1 })).toEqual({ x: 0.5, y: NODE_HEIGHT / 2 });
    expect(source?.type).toBe('source');
    expect(middle(source ?? { x: -1, y: -1 })).toEqual({ x: NODE_WIDTH - 0.5, y: NODE_HEIGHT / 2 });
  });

  it('makes parts the only tab stops, each with a name a screen reader can say', () => {
    const api = flow.nodes.find((n) => n.id === 'api');
    expect(api?.ariaLabel).toBe('Shop API, service');
    expect(api?.focusable).toBeUndefined();
    const frame = flow.nodes.find((n) => n.type === 'frame');
    expect(frame?.focusable).toBe(false);
    expect(frame?.ariaLabel).toMatch(/, group$/);
    expect(flow.edges.find((e) => e.id === 'api->db')?.ariaLabel).toBe('Shop API to Postgres, SQL');
    // A subscriber's arrow is named the way data travels: from the queue to the worker.
    expect(flow.edges.find((e) => e.id === 'worker->jobs')?.ariaLabel).toBe(
      'Order jobs to Order worker, Redis',
    );
  });

  it('gives frames an empty handle list so they can be skipped off screen', () => {
    expect(flow.nodes.find((n) => n.id === 'g:data')?.handles).toEqual([]);
  });

  it('colours minimap nodes by layer and frames as outlines', () => {
    const byId = new Map(flow.nodes.map((n) => [n.id, n]));
    const cls = (id: string) => {
      const node = byId.get(id);
      return node ? minimapClass(node) : undefined;
    };
    expect(cls('db')).toBe('minimap-node--data');
    expect(cls('web')).toBe('minimap-node--client');
    expect(cls('g:core')).toBe('minimap-frame');
  });
});

describe('largeMapStart', () => {
  it('opens on the top-level item nearest the top left, at a readable zoom', () => {
    const at = (id: string, x: number, y: number, parentId?: string) =>
      ({
        id,
        type: 'system',
        position: { x, y },
        data: {},
        ...(parentId ? { parentId } : {}),
      }) as never;
    const view = largeMapStart([
      at('far', 1400, 12),
      at('near', 12, 400),
      at('child', 0, 0, 'near'),
    ]);
    expect(view).toEqual({ x: 24 - 12 * 0.75, y: 24 - 400 * 0.75, zoom: 0.75 });
  });
});
