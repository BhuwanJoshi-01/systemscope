import type { Graph, GraphEdge, GraphGroup, GraphNode } from '@systemscope/spec';
import { type Edge, MarkerType, type Node } from '@xyflow/react';
import { GROUP_HEADER, type MapLayout, NODE_HEIGHT, NODE_WIDTH } from './layout.ts';
import type { NodeIssues } from './NodeCard.tsx';

export type SystemNodeData = { node: GraphNode; issues?: NodeIssues };
export type GroupNodeData = { group: GraphGroup };
export type FlowEdgeData = { edge: GraphEdge };

export type SystemFlowNode = Node<SystemNodeData, 'system'>;
export type GroupFlowNode = Node<GroupNodeData, 'frame'>;
export type MapFlowNode = SystemFlowNode | GroupFlowNode;
export type MapFlowEdge = Edge<FlowEdgeData>;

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
      data: { group },
      selectable: true,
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
      // SVG markers cannot read CSS variables; this grey works on both themes.
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: '#7b849a' },
    }));

  return { nodes, edges };
}

export { GROUP_HEADER };
