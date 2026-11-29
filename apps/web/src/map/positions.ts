import type { Graph, MapPositions } from '@systemscope/spec';
import { GROUP_HEADER, type MapLayout, NODE_HEIGHT, NODE_WIDTH } from './layout.ts';

const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), Math.max(low, high));

/**
 * The laid-out map with the positions people placed by hand. A part in a frame stays inside it,
 * even when the frame came out smaller after the map changed; parts without a placed position
 * keep the layout's.
 */
export function applyPositions(layout: MapLayout, placed: MapPositions, graph: Graph): MapLayout {
  if (Object.keys(placed).length === 0) return layout;
  const nodes = new Map(layout.nodes);
  for (const [id, at] of Object.entries(placed)) {
    if (!nodes.has(id)) continue;
    const group = graph.nodes.get(id)?.group;
    const frame = group ? layout.groups.get(group) : undefined;
    nodes.set(
      id,
      frame
        ? {
            x: clamp(at.x, 0, frame.width - NODE_WIDTH),
            y: clamp(at.y, GROUP_HEADER, frame.height - NODE_HEIGHT),
          }
        : at,
    );
  }
  return { ...layout, nodes };
}
