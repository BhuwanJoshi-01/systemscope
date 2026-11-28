import { edgeId, parseEndpointRef } from './refs.ts';
import { canonicalize, routeKey } from './routes.ts';
import { defaultMode, type Edge, type EdgeMode, isAsync, type Protocol } from './schema/edge.ts';
import type { Endpoint } from './schema/endpoint.ts';
import type { Group } from './schema/group.ts';
import type { Manifest } from './schema/manifest.ts';
import { type Node, type NodeKind, type NodeLayer, nodeLayer } from './schema/node.ts';

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  layer: NodeLayer;
  group?: string;
  node: Node;
  endpointIds: string[];
}

export interface GraphEdge {
  /** Canonical id: from->to, plus #name. */
  id: string;
  /** The node that declares the edge in its `uses`. */
  from: string;
  /** The node it uses. */
  to: string;
  protocol: Protocol;
  mode: EdgeMode;
  async: boolean;
  name?: string;
  label?: string;
  /** Direction data travels, for drawing: a subscribe edge flows from the queue to the consumer. */
  flowFrom: string;
  flowTo: string;
  /** Position in the source node's `uses` list, for error messages and edits. */
  index: number;
  edge: Edge;
}

export interface GraphEndpoint {
  /** node.endpointId */
  ref: string;
  node: string;
  id: string;
  endpoint: Endpoint;
  /** "METHOD /canonical/{}" for HTTP endpoints. */
  routeKey?: string;
}

export interface GraphGroup extends Group {
  id: string;
  /** Node ids directly inside the group. */
  nodes: string[];
  /** Group ids nested directly inside the group. */
  groups: string[];
}

export interface Graph {
  nodes: Map<string, GraphNode>;
  edges: GraphEdge[];
  edgesById: Map<string, GraphEdge>;
  endpoints: Map<string, GraphEndpoint>;
  /** HTTP endpoints by "node:METHOD /canonical". */
  routes: Map<string, GraphEndpoint>;
  groups: Map<string, GraphGroup>;
}

/** Builds the graph used by the map, the runner and the validator. Never throws on bad references. */
export function buildGraph(manifest: Manifest): Graph {
  const graph: Graph = {
    nodes: new Map(),
    edges: [],
    edgesById: new Map(),
    endpoints: new Map(),
    routes: new Map(),
    groups: new Map(),
  };

  for (const [id, group] of Object.entries(manifest.groups ?? {})) {
    graph.groups.set(id, { ...group, id, nodes: [], groups: [] });
  }
  for (const group of graph.groups.values()) {
    if (group.parent) graph.groups.get(group.parent)?.groups.push(group.id);
  }

  for (const [id, node] of Object.entries(manifest.nodes)) {
    const endpointIds = Object.keys(node.endpoints ?? {});
    const graphNode: GraphNode = {
      id,
      kind: node.kind,
      label: node.label ?? id,
      layer: nodeLayer(node.kind),
      node,
      endpointIds,
    };
    if (node.group) {
      graphNode.group = node.group;
      graph.groups.get(node.group)?.nodes.push(id);
    }
    graph.nodes.set(id, graphNode);

    for (const [endpointId, endpoint] of Object.entries(node.endpoints ?? {})) {
      const entry: GraphEndpoint = {
        ref: `${id}.${endpointId}`,
        node: id,
        id: endpointId,
        endpoint,
      };
      if (endpoint.method && endpoint.path) {
        entry.routeKey = routeKey(endpoint.method, canonicalize(endpoint.path, 'openapi'));
        graph.routes.set(`${id}:${entry.routeKey}`, entry);
      }
      graph.endpoints.set(entry.ref, entry);
    }
  }

  for (const [from, node] of Object.entries(manifest.nodes)) {
    (node.uses ?? []).forEach((edge, index) => {
      const mode = edge.mode ?? defaultMode(edge.protocol);
      let id = edgeId(from, edge.to, edge.name);
      // Duplicates are reported by the validator; keep ids unique so the graph stays usable.
      for (let n = 2; graph.edgesById.has(id); n++) id = `${edgeId(from, edge.to, edge.name)}~${n}`;
      const subscribe = mode === 'subscribe';
      const graphEdge: GraphEdge = {
        id,
        from,
        to: edge.to,
        protocol: edge.protocol,
        mode,
        async: isAsync({ protocol: edge.protocol, mode }),
        flowFrom: subscribe ? edge.to : from,
        flowTo: subscribe ? from : edge.to,
        index,
        edge,
      };
      if (edge.name) graphEdge.name = edge.name;
      if (edge.label) graphEdge.label = edge.label;
      graph.edges.push(graphEdge);
      graph.edgesById.set(id, graphEdge);
    });
  }

  return graph;
}

/** Finds an endpoint by reference (api.orders.get or api:GET /orders/{id}). */
export function resolveEndpointRef(graph: Graph, ref: string): GraphEndpoint | undefined {
  const parsed = parseEndpointRef(ref);
  if (!parsed) return undefined;
  if (parsed.kind === 'id') return graph.endpoints.get(`${parsed.node}.${parsed.endpoint}`);
  return graph.routes.get(
    `${parsed.node}:${routeKey(parsed.method, canonicalize(parsed.path, 'openapi'))}`,
  );
}

/** Finds the edge a node declares to another node, optionally by name. */
export function findEdge(
  graph: Graph,
  from: string,
  to: string,
  name?: string,
): GraphEdge | undefined {
  return graph.edgesById.get(edgeId(from, to, name));
}

/** Edges that touch a node, split by the direction data flows. */
export function neighbours(
  graph: Graph,
  nodeId: string,
): { incoming: GraphEdge[]; outgoing: GraphEdge[] } {
  return {
    incoming: graph.edges.filter((e) => e.flowTo === nodeId),
    outgoing: graph.edges.filter((e) => e.flowFrom === nodeId),
  };
}
