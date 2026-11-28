import type { Graph, NodeLayer } from '@systemscope/spec';
import type { ELK, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js';

/** Every node card has the same size, so layout never waits on measuring the DOM. */
export const NODE_WIDTH = 224;
export const NODE_HEIGHT = 76;
/** Space at the top of a group frame for its title. */
export const GROUP_HEADER = 34;

/** Left-to-right order of the map: who calls, then who answers, then where data lives. */
const PARTITION: Record<NodeLayer, number> = {
  client: 0,
  edge: 1,
  compute: 2,
  data: 3,
  external: 4,
};

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapLayout {
  /** Node position relative to its group frame (or the canvas when ungrouped). */
  nodes: Map<string, { x: number; y: number }>;
  /** Group frame position relative to its parent group (or the canvas). */
  groups: Map<string, Box>;
}

const ROOT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.partitioning.activate': 'true',
  'elk.layered.spacing.nodeNodeBetweenLayers': '96',
  'elk.spacing.nodeNode': '28',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.edgeRouting': 'ORTHOGONAL',
};

const GROUP_OPTIONS = {
  'elk.padding': `[top=${GROUP_HEADER + 12},left=20,bottom=20,right=20]`,
  'elk.spacing.nodeNode': '24',
};

/** The partition of a group: the lowest layer among its nodes, so frames follow the same order. */
function groupPartition(graph: Graph, groupId: string): number {
  let min = 4;
  const visit = (id: string) => {
    const group = graph.groups.get(id);
    if (!group) return;
    for (const nodeId of group.nodes)
      min = Math.min(min, PARTITION[graph.nodes.get(nodeId)?.layer ?? 'compute']);
    for (const child of group.groups) visit(child);
  };
  visit(groupId);
  return min;
}

/** Builds the ELK input: groups become compound nodes, edges point the way data flows. */
export function toElkGraph(graph: Graph): ElkNode {
  const nodeElk = (id: string): ElkNode => {
    const node = graph.nodes.get(id);
    return {
      id: `n:${id}`,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      layoutOptions: { 'elk.partitioning.partition': String(PARTITION[node?.layer ?? 'compute']) },
    };
  };
  const groupElk = (id: string): ElkNode => {
    const group = graph.groups.get(id);
    return {
      id: `g:${id}`,
      layoutOptions: {
        ...GROUP_OPTIONS,
        'elk.partitioning.partition': String(groupPartition(graph, id)),
      },
      children: [...(group?.groups ?? []).map(groupElk), ...(group?.nodes ?? []).map(nodeElk)],
    };
  };

  const topGroups = [...graph.groups.values()].filter(
    (g) => !g.parent || !graph.groups.has(g.parent),
  );
  const looseNodes = [...graph.nodes.values()].filter(
    (n) => !n.group || !graph.groups.has(n.group),
  );
  const edges: ElkExtendedEdge[] = graph.edges
    .filter(
      (e) => graph.nodes.has(e.flowFrom) && graph.nodes.has(e.flowTo) && e.flowFrom !== e.flowTo,
    )
    .map((e) => ({ id: `e:${e.id}`, sources: [`n:${e.flowFrom}`], targets: [`n:${e.flowTo}`] }));

  return {
    id: 'root',
    layoutOptions: ROOT_OPTIONS,
    children: [...topGroups.map((g) => groupElk(g.id)), ...looseNodes.map((n) => nodeElk(n.id))],
    edges,
  };
}

/** Reads node and group positions out of ELK's result. */
export function fromElkGraph(result: ElkNode): MapLayout {
  const layout: MapLayout = { nodes: new Map(), groups: new Map() };
  const walk = (node: ElkNode) => {
    for (const child of node.children ?? []) {
      const x = child.x ?? 0;
      const y = child.y ?? 0;
      if (child.id.startsWith('n:')) layout.nodes.set(child.id.slice(2), { x, y });
      else if (child.id.startsWith('g:')) {
        layout.groups.set(child.id.slice(2), {
          x,
          y,
          width: child.width ?? 0,
          height: child.height ?? 0,
        });
        walk(child);
      }
    }
  };
  walk(result);
  return layout;
}

/** Lays out the whole map. `elk` is a worker-backed instance in the browser, the bundled one in tests. */
export async function layoutGraph(graph: Graph, elk: Pick<ELK, 'layout'>): Promise<MapLayout> {
  return fromElkGraph(await elk.layout(toElkGraph(graph)));
}
