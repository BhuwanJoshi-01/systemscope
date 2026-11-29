import { buildGraph, type Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import type { MapLayout } from './layout.ts';
import { applyPositions } from './positions.ts';

const graph = buildGraph({
  version: 1,
  name: 'Shop',
  groups: { core: { label: 'Core' } },
  nodes: { api: { kind: 'service', group: 'core' }, web: { kind: 'frontend' } },
} as unknown as Manifest);

const layout: MapLayout = {
  nodes: new Map([
    ['api', { x: 20, y: 50 }],
    ['web', { x: 0, y: 0 }],
  ]),
  groups: new Map([['core', { x: 400, y: 0, width: 300, height: 200 }]]),
};

describe('placed positions on the laid-out map', () => {
  it('moves the parts people placed, and leaves the others where the layout put them', () => {
    const placed = applyPositions(
      layout,
      { web: { x: -120, y: 80 }, ghost: { x: 1, y: 1 } },
      graph,
    );
    expect(placed.nodes.get('web')).toEqual({ x: -120, y: 80 });
    expect(placed.nodes.get('api')).toEqual({ x: 20, y: 50 });
    expect(placed.nodes.has('ghost')).toBe(false);
  });

  it('keeps a part inside its frame, even a frame that came out smaller', () => {
    const placed = applyPositions(layout, { api: { x: 500, y: -40 } }, graph);
    expect(placed.nodes.get('api')).toEqual({ x: 300 - 224, y: 34 });
  });
});
