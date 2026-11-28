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

/** How every level of the map is laid out: left to right, in partition order, in YAML order. */
const LAYERED = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.partitioning.activate': 'true',
  'elk.separateConnectedComponents': 'false',
  'elk.layered.spacing.nodeNodeBetweenLayers': '96',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  // The map draws its own edges and throws ELK's routes away, so keep them cheap.
  'elk.edgeRouting': 'POLYLINE',
};

/**
 * Each group is laid out on its own with the edges inside it, and the level above sees each
 * group as one box (see liftEdges). One hierarchical layout of everything was far slower:
 * 55 s against under 1 s for 500 nodes and 900 edges, and it spread large maps over a canvas
 * more than 25,000 px wide.
 */
const ROOT_OPTIONS = {
  ...LAYERED,
  'elk.hierarchyHandling': 'SEPARATE_CHILDREN',
  'elk.spacing.nodeNode': '28',
};

const GROUP_OPTIONS = {
  ...LAYERED,
  'elk.padding': `[top=${GROUP_HEADER + 12},left=20,bottom=20,right=20]`,
  'elk.spacing.nodeNode': '24',
};

/** Above this many nodes, layout and drawing trade some polish for speed. */
export const LARGE_MAP = 150;

/**
 * Layout settings for large maps: one crossing-reduction pass, no YAML-order constraint and
 * simple node placement. For 500 nodes and 900 edges this is about 40% faster and the canvas
 * about four times shorter; small maps keep the more careful defaults.
 */
const LARGE_MAP_OPTIONS = {
  'elk.layered.thoroughness': '1',
  'elk.layered.considerModelOrder.strategy': 'NONE',
  'elk.layered.nodePlacement.strategy': 'SIMPLE',
};

/** The groups that hold a node, outermost first. Unknown groups and cycles end the chain. */
export function groupPath(graph: Graph, nodeId: string): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  let group = graph.nodes.get(nodeId)?.group;
  while (group && graph.groups.has(group) && !seen.has(group)) {
    seen.add(group);
    path.unshift(group);
    group = graph.groups.get(group)?.parent;
  }
  return path;
}

/**
 * Places each edge in the innermost group that holds both of its ends ('root' when none
 * does), with each end lifted to the child of that group that contains it: the node itself,
 * or the subgroup around it. Edges that lift to the same pair are merged.
 */
export function liftEdges(graph: Graph): Map<string, ElkExtendedEdge[]> {
  const byContainer = new Map<string, Map<string, ElkExtendedEdge>>();
  for (const e of graph.edges) {
    if (!graph.nodes.has(e.flowFrom) || !graph.nodes.has(e.flowTo) || e.flowFrom === e.flowTo) {
      continue;
    }
    const from = groupPath(graph, e.flowFrom);
    const to = groupPath(graph, e.flowTo);
    let depth = 0;
    while (depth < from.length && depth < to.length && from[depth] === to[depth]) depth += 1;
    const container = depth === 0 ? 'root' : (from[depth - 1] as string);
    const source = depth < from.length ? `g:${from[depth]}` : `n:${e.flowFrom}`;
    const target = depth < to.length ? `g:${to[depth]}` : `n:${e.flowTo}`;
    const edges = byContainer.get(container) ?? new Map<string, ElkExtendedEdge>();
    const key = `${source}>${target}`;
    if (!edges.has(key)) edges.set(key, { id: `e:${key}`, sources: [source], targets: [target] });
    byContainer.set(container, edges);
  }
  return new Map([...byContainer].map(([container, edges]) => [container, [...edges.values()]]));
}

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
  const lifted = liftEdges(graph);
  const tuning = graph.nodes.size > LARGE_MAP ? LARGE_MAP_OPTIONS : {};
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
        ...tuning,
        'elk.partitioning.partition': String(groupPartition(graph, id)),
      },
      children: [...(group?.groups ?? []).map(groupElk), ...(group?.nodes ?? []).map(nodeElk)],
      edges: lifted.get(id) ?? [],
    };
  };

  const topGroups = [...graph.groups.values()].filter(
    (g) => !g.parent || !graph.groups.has(g.parent),
  );
  const looseNodes = [...graph.nodes.values()].filter(
    (n) => !n.group || !graph.groups.has(n.group),
  );
  return {
    id: 'root',
    layoutOptions: { ...ROOT_OPTIONS, ...tuning },
    children: [...topGroups.map((g) => groupElk(g.id)), ...looseNodes.map((n) => nodeElk(n.id))],
    edges: lifted.get('root') ?? [],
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
