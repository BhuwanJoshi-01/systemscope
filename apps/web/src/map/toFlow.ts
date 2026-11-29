import {
  type Graph,
  type GraphEdge,
  type GraphGroup,
  type GraphNode,
  protocolName,
} from '@systemscope/spec';
import { type Edge, MarkerType, type Node, type NodeHandle, Position } from '@xyflow/react';
import { GROUP_HEADER, type MapLayout, NODE_HEIGHT, NODE_WIDTH } from './layout.ts';
import type { NodeIssues } from './NodeCard.tsx';

export type SystemNodeData = { node: GraphNode; issues?: NodeIssues };
export type GroupNodeData = { group: GraphGroup };
export type FlowEdgeData = {
  edge: GraphEdge /** Steps of the flow shown on the map along it. */;
  steps?: number[];
};

export type SystemFlowNode = Node<SystemNodeData, 'system'>;
export type GroupFlowNode = Node<GroupNodeData, 'frame'>;
export type MapFlowNode = SystemFlowNode | GroupFlowNode;
export type MapFlowEdge = Edge<FlowEdgeData>;

/**
 * Every card has its target handle at the middle of the left side and its source handle at
 * the middle of the right side, where React Flow's handle styles put them. Declaring handles
 * and sizes up front (`handles`, `measured`) lets React Flow route edges and skip off-screen
 * nodes from the very first render. Without them it draws every node once just to measure it
 * (about 300 ms for 500 nodes), and on large maps, where off-screen nodes are never drawn,
 * it would wait forever to count them as ready, so "fit view" would never run.
 */
const CARD_HANDLES: NodeHandle[] = [
  { type: 'target', position: Position.Left, x: 0, y: NODE_HEIGHT / 2 - 0.5, width: 1, height: 1 },
  {
    type: 'source',
    position: Position.Right,
    x: NODE_WIDTH - 1,
    y: NODE_HEIGHT / 2 - 0.5,
    width: 1,
    height: 1,
  },
];

/** Turns the graph and its layout into React Flow nodes and edges. Parents come before children. */
export function toFlow(
  graph: Graph,
  layout: MapLayout,
  issues: ReadonlyMap<string, NodeIssues> = new Map(),
): { nodes: MapFlowNode[]; edges: MapFlowEdge[] } {
  const nodes: MapFlowNode[] = [];

  const addGroup = (group: GraphGroup) => {
    const box = layout.groups.get(group.id);
    if (!box) return;
    const parent = group.parent && graph.groups.has(group.parent) ? `g:${group.parent}` : undefined;
    nodes.push({
      id: `g:${group.id}`,
      type: 'frame',
      position: { x: box.x, y: box.y },
      width: box.width,
      height: box.height,
      measured: { width: box.width, height: box.height },
      data: { group },
      // Frames have no handles; saying so lets React Flow skip them when off screen.
      handles: [],
      selectable: true,
      // Only parts are tab stops: a group is a click, or a search, away.
      focusable: false,
      ariaLabel: `${group.label}, group`,
      draggable: false,
      zIndex: -1,
      ...(parent ? { parentId: parent } : {}),
    });
    for (const child of group.groups) {
      const childGroup = graph.groups.get(child);
      if (childGroup) addGroup(childGroup);
    }
  };
  for (const group of graph.groups.values()) {
    if (!group.parent || !graph.groups.has(group.parent)) addGroup(group);
  }

  for (const node of graph.nodes.values()) {
    const position = layout.nodes.get(node.id);
    if (!position) continue;
    const inGroup = node.group && graph.groups.has(node.group) && layout.groups.has(node.group);
    nodes.push({
      id: node.id,
      type: 'system',
      position,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      measured: { width: NODE_WIDTH, height: NODE_HEIGHT },
      handles: CARD_HANDLES,
      ariaLabel: `${node.label}, ${node.kind}`,
      data: { node, ...(issues.has(node.id) ? { issues: issues.get(node.id) } : {}) },
      ...(inGroup ? { parentId: `g:${node.group}`, extent: 'parent' as const } : {}),
    });
  }

  const edges: MapFlowEdge[] = graph.edges
    .filter((e) => layout.nodes.has(e.flowFrom) && layout.nodes.has(e.flowTo))
    .map((edge) => ({
      id: edge.id,
      type: 'protocol',
      source: edge.flowFrom,
      target: edge.flowTo,
      data: { edge },
      ariaLabel: `${graph.nodes.get(edge.flowFrom)?.label ?? edge.flowFrom} to ${
        graph.nodes.get(edge.flowTo)?.label ?? edge.flowTo
      }, ${protocolName(edge.protocol)}`,
      // SVG markers cannot read CSS variables; this grey works on both themes.
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: '#7b849a' },
    }));

  return { nodes, edges };
}

export { GROUP_HEADER };
