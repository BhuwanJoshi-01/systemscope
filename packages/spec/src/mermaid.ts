import { techName } from './catalog.ts';
import type { Graph, GraphEdge, GraphGroup, GraphNode } from './graph.ts';
import type { Protocol } from './schema/edge.ts';
import type { NodeKind } from './schema/node.ts';

export interface MermaidOptions {
  /** A title above the chart: the system's name. */
  title?: string;
  /** Each part's tech under its name. On unless set to false. */
  tech?: boolean;
  /** Which way the chart reads: left to right as the map does, or top to bottom. */
  direction?: 'LR' | 'TB';
}

/** Protocol names as people write them, for the labels on arrows. */
const PROTOCOL_NAMES: Record<Protocol, string> = {
  http: 'HTTP',
  graphql: 'GraphQL',
  grpc: 'gRPC',
  websocket: 'WebSocket',
  sse: 'SSE',
  sql: 'SQL',
  redis: 'Redis',
  mongodb: 'MongoDB',
  amqp: 'AMQP',
  kafka: 'Kafka',
  nats: 'NATS',
  sqs: 'SQS',
  s3: 'S3',
  smtp: 'SMTP',
  event: 'event',
  file: 'file',
  tcp: 'TCP',
};

/**
 * Mermaid's shape for each kind of part: rounded ends where people come in, a hexagon for a
 * gateway, boxes for what runs, cylinders for what keeps data, a flag for queues and streams.
 */
const SHAPES: Record<NodeKind, readonly [open: string, close: string]> = {
  frontend: ['([', '])'],
  mobile: ['([', '])'],
  gateway: ['{{', '}}'],
  service: ['[', ']'],
  worker: ['[', ']'],
  job: ['[', ']'],
  function: ['[', ']'],
  other: ['[', ']'],
  database: ['[(', ')]'],
  cache: ['[(', ')]'],
  storage: ['[(', ')]'],
  search: ['[(', ')]'],
  queue: ['>', ']'],
  stream: ['>', ']'],
  email: ['[', ']'],
  external: ['[', ']'],
};

/**
 * Text for inside a quoted Mermaid label. Characters Mermaid would read as syntax or markup
 * become its entity codes, and line breaks become spaces.
 */
export function mermaidText(text: string): string {
  return (
    text
      // First, so the codes added below are not escaped again.
      .replace(/#/g, '#35;')
      .replace(/"/g, '#34;')
      .replace(/&/g, '#38;')
      .replace(/</g, '#60;')
      .replace(/>/g, '#62;')
      .replace(/`/g, '#96;')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Mermaid ids for manifest ids. A prefix keeps ids such as `end` from being read as syntax, and
 * `-` becomes `_`; when two ids would then meet, the later one gets a number.
 */
function idsFor(prefix: string, ids: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const id of ids) {
    const base = `${prefix}${id.replace(/-/g, '_')}`;
    let name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
    taken.add(name);
    out.set(id, name);
  }
  return out;
}

function edgeLabel(edge: GraphEdge): string {
  const what = edge.label ?? edge.edge.topic;
  return what ? `${PROTOCOL_NAMES[edge.protocol]}: ${what}` : PROTOCOL_NAMES[edge.protocol];
}

/**
 * The map as a Mermaid flowchart: every part in its group, with the protocol on every arrow.
 * Arrows point the way data flows, so a queue points at the worker that takes its jobs, and
 * asynchronous ones are dotted. GitHub and most documentation sites draw it.
 */
export function mermaidFlowchart(graph: Graph, options: MermaidOptions = {}): string {
  const nodeIds = idsFor('n_', graph.nodes.keys());
  const groupIds = idsFor('g_', graph.groups.keys());
  const lines: string[] = [];
  if (options.title) lines.push('---', `title: ${JSON.stringify(options.title)}`, '---');
  lines.push(`flowchart ${options.direction ?? 'LR'}`);

  const nodeLine = (node: GraphNode, indent: string): string => {
    const [open, close] = SHAPES[node.kind];
    // Tech that only repeats the part's name ("Redis" for a part called Redis) is left out.
    const tech =
      options.tech === false
        ? []
        : (node.node.tech ?? [])
            .map(techName)
            .filter((name) => name.toLowerCase() !== node.label.toLowerCase());
    const label =
      tech.length > 0
        ? `${mermaidText(node.label)}<br/>${mermaidText(tech.join(', '))}`
        : mermaidText(node.label);
    return `${indent}${nodeIds.get(node.id)}${open}"${label}"${close}`;
  };

  // A group with no parts in it, however deep, is left out: Mermaid would draw an empty frame.
  const holdsParts = (group: GraphGroup, seen: Set<string>): boolean => {
    if (seen.has(group.id)) return false;
    seen.add(group.id);
    return (
      group.nodes.some((id) => graph.nodes.has(id)) ||
      group.groups.some((id) => {
        const child = graph.groups.get(id);
        return child !== undefined && holdsParts(child, seen);
      })
    );
  };
  const drawn = new Set<string>();
  const drawGroup = (group: GraphGroup, indent: string): void => {
    if (drawn.has(group.id) || !holdsParts(group, new Set())) return;
    drawn.add(group.id);
    lines.push(`${indent}subgraph ${groupIds.get(group.id)}["${mermaidText(group.label)}"]`);
    for (const id of group.groups) {
      const child = graph.groups.get(id);
      if (child) drawGroup(child, `${indent}  `);
    }
    for (const id of group.nodes) {
      const node = graph.nodes.get(id);
      if (node) lines.push(nodeLine(node, `${indent}  `));
    }
    lines.push(`${indent}end`);
  };

  const groups = [...graph.groups.values()];
  for (const group of groups) {
    if (!group.parent || !graph.groups.has(group.parent)) drawGroup(group, '  ');
  }
  // Groups nested in a loop have no top: the validator reports the loop, and they are drawn
  // at the top so none of their parts go missing.
  for (const group of groups) drawGroup(group, '  ');
  for (const node of graph.nodes.values()) {
    if (!node.group || !graph.groups.has(node.group)) lines.push(nodeLine(node, '  '));
  }

  for (const edge of graph.edges) {
    const from = nodeIds.get(edge.flowFrom);
    const to = nodeIds.get(edge.flowTo);
    // An arrow to a part that does not exist is a validation error; it is left out here.
    if (!from || !to) continue;
    const arrow = edge.async ? '-.->' : '-->';
    lines.push(`  ${from} ${arrow}|"${mermaidText(edgeLabel(edge))}"| ${to}`);
  }

  const outside = [...graph.nodes.values()].filter((node) => node.layer === 'external');
  if (outside.length > 0) {
    // Outside services are dashed, as on the map.
    lines.push('  classDef outside stroke-dasharray: 5 4');
    lines.push(`  class ${outside.map((node) => nodeIds.get(node.id)).join(',')} outside`);
  }
  return `${lines.join('\n')}\n`;
}
