import type { EditOp, Graph, GraphNode, Protocol } from '@systemscope/spec';

/** A free id for a new part: `new-part`, then `new-part-2` and so on. */
export function newPartId(graph: Graph): string {
  if (!graph.nodes.has('new-part')) return 'new-part';
  let n = 2;
  while (graph.nodes.has(`new-part-${n}`)) n++;
  return `new-part-${n}`;
}

/** A new service, named so the person renames it, and its id. */
export function addPart(graph: Graph): { id: string; edit: EditOp } {
  const id = newPartId(graph);
  return {
    id,
    edit: { op: 'set', path: ['nodes', id], value: { kind: 'service', label: 'New part' } },
  };
}

const BY_TECH: [RegExp, Protocol][] = [
  [/^(postgresql|mysql|mariadb|sqlite|mssql|oracle|cockroachdb)$/, 'sql'],
  [/^(redis|valkey|bullmq)$/, 'redis'],
  [/^mongodb$/, 'mongodb'],
  [/^(kafka|redpanda)$/, 'kafka'],
  [/^rabbitmq$/, 'amqp'],
  [/^nats$/, 'nats'],
  [/^sqs$/, 'sqs'],
  [/^(s3|minio|seaweedfs|gcs)$/, 's3'],
  [/^smtp$/, 'smtp'],
];

/** The protocol an arrow to a part most likely speaks: from its technology, else from its kind. */
export function protocolFor(target: GraphNode): Protocol {
  for (const tech of target.node.tech ?? []) {
    for (const [pattern, protocol] of BY_TECH) if (pattern.test(tech)) return protocol;
  }
  switch (target.kind) {
    case 'database':
      return 'sql';
    case 'cache':
      return 'redis';
    case 'storage':
      return 's3';
    case 'email':
      return 'smtp';
    default:
      return 'http';
  }
}

/** An arrow from one part to another, unless it is there already or points at itself. */
export function connect(graph: Graph, from: string, to: string): EditOp | undefined {
  const target = graph.nodes.get(to);
  if (!target || !graph.nodes.has(from) || from === to) return undefined;
  if (graph.edges.some((edge) => edge.from === from && edge.to === to)) return undefined;
  return {
    op: 'append',
    path: ['nodes', from, 'uses'],
    value: { to, protocol: protocolFor(target) },
  };
}

/** How many arrows a part declares in its `uses`. */
const usesOf = (graph: Graph, id: string) => graph.nodes.get(id)?.node.uses?.length ?? 0;

/**
 * Removing a part takes the arrows to it along. A part left with no arrows loses its `uses`
 * altogether rather than keep an empty list; otherwise arrows are removed from the end of each
 * list, so the positions of the ones before them stay right.
 */
export function deletePart(graph: Graph, id: string): EditOp[] {
  if (!graph.nodes.has(id)) return [];
  const byPart = new Map<string, number[]>();
  for (const edge of graph.edges) {
    if (edge.to !== id || edge.from === id) continue;
    byPart.set(edge.from, [...(byPart.get(edge.from) ?? []), edge.index]);
  }
  const arrows = [...byPart]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([from, indexes]): EditOp[] =>
      indexes.length === usesOf(graph, from)
        ? [{ op: 'remove', path: ['nodes', from, 'uses'] }]
        : [...indexes]
            .sort((a, b) => b - a)
            .map((index) => ({ op: 'remove', path: ['nodes', from, 'uses', index] })),
    );
  return [...arrows, { op: 'remove', path: ['nodes', id] }];
}

/** Removing an arrow: its entry in the `uses` of the part that declares it, or the whole list. */
export function deleteArrow(graph: Graph, edgeId: string): EditOp[] {
  const edge = graph.edgesById.get(edgeId);
  if (!edge) return [];
  if (usesOf(graph, edge.from) === 1) return [{ op: 'remove', path: ['nodes', edge.from, 'uses'] }];
  return [{ op: 'remove', path: ['nodes', edge.from, 'uses', edge.index] }];
}
