import {
  canonicalize,
  type Graph,
  type Manifest,
  matchConcrete,
  routeKey,
} from '@systemscope/spec';
import type { AttributeValue, ReceivedSpan, SpanKind } from './otlp.ts';

/**
 * What placing a span needs to know of the rest of its trace: enough to find the server span a
 * call caused, whether it came in the same batch or was kept from an earlier one.
 */
export interface TraceSpan {
  parentSpanId?: string;
  kind: SpanKind;
  /** The `service.name` that sent it. */
  service?: string;
}

/** A received span as trace context for placing the others. */
export function traceSpanOf(span: ReceivedSpan): TraceSpan {
  const service = span.resource['service.name'];
  return {
    ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
    kind: span.kind,
    ...(typeof service === 'string' ? { service } : {}),
  };
}

/** How the part a call went to was worked out, most certain first. */
export type FoundBy = 'peer.service' | 'child span' | 'database' | 'messaging' | 'address';

/** A span placed on the map: who sent it, what it handled, where it went. */
export interface PlacedSpan {
  /** The node whose service sent it. */
  node?: string;
  /** For a server span: the endpoint it answered, as `node.endpoint`. */
  endpoint?: string;
  /** For a call, a message sent or one received: the other part. */
  target?: string;
  foundBy?: FoundBy;
  /** The declared edge between the two parts, when there is one. */
  edge?: string;
  /** Which way data went: along the edge as drawn, or from caller to callee without one. */
  from?: string;
  to?: string;
}

/** OpenTelemetry's database systems, old names and new, as technology ids of the catalog. */
const DATABASES: Record<string, string[]> = {
  postgresql: ['postgresql'],
  mysql: ['mysql', 'mariadb'],
  mariadb: ['mariadb', 'mysql'],
  sqlite: ['sqlite'],
  mongodb: ['mongodb'],
  dynamodb: ['dynamodb'],
  'aws.dynamodb': ['dynamodb'],
  redis: ['redis', 'valkey', 'dragonfly'],
  valkey: ['valkey', 'redis'],
  memcached: ['memcached'],
  elasticsearch: ['elasticsearch', 'opensearch'],
  opensearch: ['opensearch', 'elasticsearch'],
};

/** Messaging systems as technology ids. */
const MESSAGING: Record<string, string[]> = {
  kafka: ['kafka'],
  rabbitmq: ['rabbitmq'],
  aws_sqs: ['sqs'],
  'aws.sqs': ['sqs'],
  nats: ['nats'],
  bullmq: ['bullmq', 'redis'],
};

const DEFAULT_PORTS: Record<string, number> = {
  'http:': 80,
  'https:': 443,
  'postgres:': 5432,
  'postgresql:': 5432,
  'mysql:': 3306,
  'mariadb:': 3306,
  'redis:': 6379,
  'rediss:': 6379,
  'mongodb:': 27017,
  'amqp:': 5672,
  'amqps:': 5671,
  'nats:': 4222,
};

/** This machine, however a span or a manifest writes it. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
const host = (name: string) => {
  const lower = name.trim().toLowerCase().replace(/\.$/, '');
  return LOOPBACK.has(lower) ? '127.0.0.1' : lower.replace(/^\[|\]$/g, '');
};

/**
 * The host and port a URL points at, with the scheme's default port when it has none. A
 * placeholder may hide a password, `postgres://shop:${env:PW}@db:5432`, and the host is still
 * known; a host that comes from a placeholder is not, and is never guessed.
 */
function address(url: string): { host: string; port?: number } | undefined {
  const blanked = url.replace(/\$\{[^}]*\}/g, 'placeholder');
  try {
    const parsed = new URL(blanked);
    if (!parsed.hostname || parsed.hostname.includes('placeholder')) return undefined;
    const port = parsed.port ? Number(parsed.port) : DEFAULT_PORTS[parsed.protocol];
    return { host: host(parsed.hostname), ...(port ? { port } : {}) };
  } catch {
    return undefined;
  }
}

/** Every attribute that placing a span reads; nothing else is needed to place one. */
export const PLACING_ATTRIBUTES: ReadonlySet<string> = new Set([
  'db.system',
  'db.system.name',
  'http.host',
  'http.method',
  'http.request.method',
  'http.route',
  'http.target',
  'http.url',
  'messaging.destination',
  'messaging.destination.name',
  'messaging.system',
  'net.peer.name',
  'net.peer.port',
  'net.sock.peer.addr',
  'network.peer.address',
  'network.peer.port',
  'peer.service',
  'server.address',
  'server.port',
  'url.full',
  'url.path',
]);

/** Text kept for placing: far longer than any host, route or name, short of a flood. */
const PLACING_TEXT = 512;

/**
 * A span cut down to what placing it reads: those attributes, their text cut short, and the
 * service's name. A call kept to be placed later, or looked at for findings, needs no more, and
 * a span can carry megabytes of attributes and names.
 */
export function forPlacing(span: ReceivedSpan): ReceivedSpan {
  const cut = (value: string) =>
    value.length > PLACING_TEXT ? value.slice(0, PLACING_TEXT) : value;
  const attributes = Object.create(null) as Record<string, AttributeValue>;
  for (const key of PLACING_ATTRIBUTES) {
    const value = span.attributes[key];
    if (value !== undefined) attributes[key] = typeof value === 'string' ? cut(value) : value;
  }
  const service = span.resource['service.name'];
  const resource = Object.create(null) as Record<string, AttributeValue>;
  if (typeof service === 'string') resource['service.name'] = cut(service);
  const { statusMessage: _left, ...rest } = span;
  return { ...rest, name: cut(span.name), attributes, resource };
}

/** The first of these attributes that is a non-empty string. */
function text(attributes: Record<string, AttributeValue>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

/** The first of these attributes that is a whole number, written as a number or as digits. */
function integer(
  attributes: Record<string, AttributeValue>,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'number' && Number.isInteger(value)) return value;
    if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  }
  return undefined;
}

/**
 * Puts spans on the map. Built once per manifest; every lookup is a map read. Handles both
 * generations of OpenTelemetry attribute names: `http.request.method` and `http.method`,
 * `server.address` and `net.peer.name`, `db.system.name` and `db.system`, and so on.
 */
export class LiveMap {
  readonly #graph: Graph;
  /** Service names and node ids, lower-cased, to node ids. */
  readonly #services = new Map<string, string>();
  /** "host:port" to the node there. */
  readonly #ports = new Map<string, string>();
  /** A host name to every node seen at it, for hosts that name one part only. */
  readonly #hosts = new Map<string, Set<string>>();
  readonly #tech = new Map<string, string[]>();
  readonly #topics = new Map<string, string>();

  constructor(manifest: Manifest, graph: Graph) {
    this.#graph = graph;
    const at = (name: string, node: string) => {
      const nodes = this.#hosts.get(name) ?? new Set<string>();
      nodes.add(node);
      this.#hosts.set(name, nodes);
    };
    for (const [id, entry] of graph.nodes) {
      this.#services.set(id.toLowerCase(), id);
      for (const tech of entry.node.tech ?? []) {
        this.#tech.set(tech, [...(this.#tech.get(tech) ?? []), id]);
      }
      for (const topic of entry.node.topics ?? []) this.#topics.set(topic, id);
      for (const name of entry.node.hosts ?? []) at(host(name), id);
    }
    // A service name given on purpose wins over a node id that happens to match it.
    for (const [id, entry] of graph.nodes) {
      const service = entry.node.otel?.serviceName;
      if (service) this.#services.set(service.toLowerCase(), id);
    }
    for (const environment of Object.values(manifest.environments ?? {})) {
      for (const [node, url] of [
        ...Object.entries(environment.urls ?? {}),
        ...Object.entries(environment.connections ?? {}),
      ]) {
        const found = typeof url === 'string' ? address(url) : undefined;
        if (!found) continue;
        if (found.port && !this.#ports.has(`${found.host}:${found.port}`)) {
          this.#ports.set(`${found.host}:${found.port}`, node);
        }
        if (found.host !== '127.0.0.1') at(found.host, node);
      }
    }
  }

  /** The node a service is, by its `otel.serviceName` or its id. */
  nodeOf(service: string | undefined): string | undefined {
    return service ? this.#services.get(service.toLowerCase()) : undefined;
  }

  /** The node at an address: by host and port, by a host only one part uses, or by its id. */
  #atAddress(name: string, port: number | undefined): string | undefined {
    const where = host(name);
    if (port !== undefined) {
      const exact = this.#ports.get(`${where}:${port}`);
      if (exact) return exact;
    }
    const nodes = this.#hosts.get(where);
    if (nodes?.size === 1) return [...nodes][0];
    // In Docker Compose and Kubernetes networks, a part's name is its host name.
    return this.#graph.nodes.has(where) ? where : undefined;
  }

  /** The address a call went to, from whichever attributes the exporter wrote. */
  #callAddress(
    attributes: Record<string, AttributeValue>,
  ): { host: string; port?: number } | undefined {
    const name = text(
      attributes,
      'server.address',
      'net.peer.name',
      'network.peer.address',
      'net.sock.peer.addr',
    );
    if (name) {
      const port = integer(attributes, 'server.port', 'net.peer.port', 'network.peer.port');
      return { host: name, ...(port !== undefined ? { port } : {}) };
    }
    const url = text(attributes, 'url.full', 'http.url');
    if (url) return address(url);
    const header = text(attributes, 'http.host');
    return header ? address(`http://${header}`) : undefined;
  }

  /** The one node, other than the caller, with one of these technologies. */
  #onlyWith(techs: readonly string[] | undefined, caller: string | undefined): string | undefined {
    if (!techs) return undefined;
    for (const tech of techs) {
      const nodes = (this.#tech.get(tech) ?? []).filter((node) => node !== caller);
      if (nodes.length === 1) return nodes[0];
      if (nodes.length > 1) return undefined;
    }
    return undefined;
  }

  /** The endpoint a server span answered: by its route, or else its concrete path. */
  endpointOf(node: string, attributes: Record<string, AttributeValue>): string | undefined {
    const method = text(attributes, 'http.request.method', 'http.method')?.toUpperCase();
    if (!method) return undefined;
    const route = text(attributes, 'http.route');
    if (route) {
      const found = this.#graph.routes.get(`${node}:${routeKey(method, canonicalize(route))}`);
      if (found) return found.ref;
    }
    const path = text(attributes, 'url.path', 'http.target')?.split('?')[0];
    if (!path) return undefined;
    for (const id of this.#graph.nodes.get(node)?.endpointIds ?? []) {
      const entry = this.#graph.endpoints.get(`${node}.${id}`);
      if (!entry?.routeKey) continue;
      const [verb, pattern] = entry.routeKey.split(' ') as [string, string];
      if (verb === method && matchConcrete(pattern, path)) return entry.ref;
    }
    return undefined;
  }

  /**
   * The part a call, a message sent or a message received went to. In order: the exporter's
   * `peer.service`; the server span the call caused, in the same trace; the database or
   * messaging system with its address or topic; then the address against every environment's
   * URLs and the hosts of external parts.
   */
  #target(
    span: ReceivedSpan,
    node: string | undefined,
    trace: Iterable<TraceSpan>,
  ): { target: string; foundBy: FoundBy } | undefined {
    const { attributes } = span;
    const peer = this.nodeOf(text(attributes, 'peer.service'));
    if (peer && peer !== node) return { target: peer, foundBy: 'peer.service' };

    // A call is answered by the server span it caused. A message is not: it goes to a queue,
    // and whoever takes it from there is a hop of its own, from the queue.
    if (span.kind === 'client') {
      for (const child of trace) {
        if (child.parentSpanId !== span.spanId) continue;
        if (child.kind !== 'server') continue;
        const callee = this.nodeOf(child.service);
        if (callee && callee !== node) return { target: callee, foundBy: 'child span' };
      }
    }

    const at = this.#callAddress(attributes);
    const db = text(attributes, 'db.system.name', 'db.system');
    if (db) {
      const target =
        (at ? this.#atAddress(at.host, at.port) : undefined) ??
        this.#onlyWith(DATABASES[db.toLowerCase()], node);
      if (target && target !== node) return { target, foundBy: 'database' };
    }

    const messaging = text(attributes, 'messaging.system');
    if (messaging) {
      const topic = text(attributes, 'messaging.destination.name', 'messaging.destination');
      const target =
        (topic ? this.#topics.get(topic) : undefined) ??
        this.#onlyWith(MESSAGING[messaging.toLowerCase()], node);
      if (target && target !== node) return { target, foundBy: 'messaging' };
    }

    if (at) {
      const target = this.#atAddress(at.host, at.port);
      if (target && target !== node) return { target, foundBy: 'address' };
    }
    return undefined;
  }

  /** The declared edge between two parts, either way round, the way the caller uses it first. */
  #edgeBetween(caller: string, other: string) {
    const edges = this.#graph.edges;
    return (
      edges.find((edge) => edge.from === caller && edge.to === other) ??
      edges.find((edge) => edge.from === other && edge.to === caller)
    );
  }

  /** Places one span, looking at the rest of its trace for the server span a call caused. */
  place(span: ReceivedSpan, trace: Iterable<TraceSpan> = []): PlacedSpan {
    const node = this.nodeOf(text(span.resource, 'service.name'));
    const placed: PlacedSpan = node ? { node } : {};
    if (span.kind === 'server' && node) {
      const endpoint = this.endpointOf(node, span.attributes);
      if (endpoint) placed.endpoint = endpoint;
      return placed;
    }
    if (span.kind !== 'client' && span.kind !== 'producer' && span.kind !== 'consumer') {
      return placed;
    }
    const found = this.#target(span, node, trace);
    if (!found) return placed;
    placed.target = found.target;
    placed.foundBy = found.foundBy;
    // A message received travels from the queue to the one receiving it.
    const [from, to] = span.kind === 'consumer' ? [found.target, node] : [node, found.target];
    const edge = node ? this.#edgeBetween(node, found.target) : undefined;
    if (edge) {
      placed.edge = edge.id;
      placed.from = edge.flowFrom;
      placed.to = edge.flowTo;
    } else if (from && to) {
      placed.from = from;
      placed.to = to;
    }
    return placed;
  }
}
