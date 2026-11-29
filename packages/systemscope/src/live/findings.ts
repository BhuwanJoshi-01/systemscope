import {
  type Addition,
  endpointId,
  type Graph,
  type LiveFinding,
  type Protocol,
} from '@systemscope/spec';
import type { PlacedSpan } from './map.ts';
import type { AttributeValue, ReceivedSpan } from './otlp.ts';

/** Most findings kept; past that, the ones seen least recently go. */
const MAX_FINDINGS = 200;
/** A finding not seen again for this long is forgotten, like the spans that showed it. */
const FORGET_MS = 15 * 60_000;

const text = (attributes: Record<string, AttributeValue>, ...keys: string[]) => {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
};

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

/** How two parts talked, as the manifest names protocols, from what the span says. */
export function protocolOf(span: ReceivedSpan): Protocol {
  const { attributes } = span;
  const db = text(attributes, 'db.system.name', 'db.system')?.toLowerCase();
  if (db) {
    if (['redis', 'valkey', 'dragonfly'].includes(db)) return 'redis';
    if (db === 'mongodb') return 'mongodb';
    return 'sql';
  }
  const messaging = text(attributes, 'messaging.system')?.toLowerCase();
  if (messaging) {
    if (messaging === 'kafka') return 'kafka';
    if (messaging === 'rabbitmq') return 'amqp';
    if (messaging === 'nats') return 'nats';
    if (messaging === 'aws_sqs' || messaging === 'aws.sqs') return 'sqs';
    return 'event';
  }
  if (text(attributes, 'rpc.system')?.toLowerCase() === 'grpc') return 'grpc';
  if (text(attributes, 'rpc.service') === 'S3') return 's3';
  if (text(attributes, 'network.protocol.name')?.toLowerCase() === 'smtp') return 'smtp';
  return 'http';
}

/**
 * A route as the manifest writes paths: `/products/:id`, `<int:id>` or `[id]` become `{id}`.
 * The bracketed forms go first: `<int:id>` holds a `:id` of its own.
 */
export function manifestPath(route: string): string {
  return route
    .replace(/<(?:[^:>]+:)?([A-Za-z_][\w]*)>/g, '{$1}')
    .replace(/\[\[?\.{0,3}([A-Za-z_][\w]*)\]?\]/g, '{$1}')
    .replace(/:([A-Za-z_][\w]*)\??/g, '{$1}');
}

/** A node id the manifest takes, from a name, not one the map already has. */
function freeId(name: string, graph: Graph): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .replace(/-+$/g, '')
      .slice(0, 50) || 'service';
  let id = base;
  for (let n = 2; graph.nodes.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** `api.stripe.com` is `stripe`: the name under the top-level domain. */
const hostName = (host: string) => {
  const labels = host.split('.').filter(Boolean);
  return labels.length >= 2 ? (labels.at(-2) ?? host) : host;
};

const flow = (value: Record<string, string>) =>
  `{ ${Object.entries(value)
    .map(([key, item]) => `${key}: ${/^[\w./-]+$/.test(item) ? item : JSON.stringify(item)}`)
    .join(', ')} }`;

interface Kept {
  finding: LiveFinding;
  at: number;
}

/**
 * What live traffic shows that the map does not have: a service with no part, a call between
 * parts with no edge, a route with no endpoint, a host no part has. Each comes with the line to
 * add, as the drift check's do. Counted as spans arrive, kept in memory only.
 */
export class LiveFindings {
  readonly #kept = new Map<string, Kept>();
  readonly #now: () => number;
  readonly #file: () => string;

  constructor(options: { manifestFile: () => string; now?: () => number }) {
    this.#file = options.manifestFile;
    this.#now = options.now ?? Date.now;
  }

  #note(key: string, make: () => Omit<LiveFinding, 'key' | 'count' | 'lastAt'>): void {
    const now = this.#now();
    const kept = this.#kept.get(key);
    if (kept) {
      this.#kept.delete(key);
      kept.finding.count++;
      kept.finding.lastAt = new Date(now).toISOString();
      kept.at = now;
      this.#kept.set(key, kept);
      return;
    }
    this.#kept.set(key, {
      finding: { key, ...make(), count: 1, lastAt: new Date(now).toISOString() },
      at: now,
    });
    while (this.#kept.size > MAX_FINDINGS) {
      const oldest = this.#kept.keys().next().value;
      if (oldest === undefined) break;
      this.#kept.delete(oldest);
    }
  }

  #suggestion(under: string, yaml: string, add: Addition): NonNullable<LiveFinding['suggestion']> {
    return { file: this.#file(), under, yaml, add };
  }

  /** Looks at one placed span for anything the map lacks. */
  record(span: ReceivedSpan, placed: PlacedSpan, graph: Graph): void {
    const service = span.resource['service.name'];
    if (!placed.node && typeof service === 'string' && service !== 'unknown_service') {
      this.#note(`service:${service}`, () => {
        const id = freeId(service, graph);
        const value = { kind: 'service', otel: { serviceName: service } };
        return {
          kind: 'service',
          label: service,
          message: `${service} sends spans, but no part of the map is that service.`,
          suggestion: this.#suggestion(
            'nodes',
            `${id}: { kind: service, otel: ${flow({ serviceName: service })} }`,
            { path: ['nodes', id], value },
          ),
        };
      });
    }

    if (placed.node && placed.target && !placed.edge) {
      // A message received is the receiver's: it subscribes to the queue.
      const consumer = span.kind === 'consumer';
      const owner = placed.node;
      const to = placed.target;
      const protocol = protocolOf(span);
      const mode = consumer ? 'subscribe' : span.kind === 'producer' ? 'publish' : undefined;
      this.#note(`edge:${owner}->${to}`, () => {
        const value: Record<string, string> = { to, protocol, ...(mode ? { mode } : {}) };
        return {
          kind: 'edge',
          label: consumer ? `${to} → ${owner}` : `${owner} → ${to}`,
          node: owner,
          message: `${owner} ${consumer ? 'takes messages from' : 'calls'} ${to}, but the map has no arrow between them.`,
          suggestion: this.#suggestion(`nodes.${owner}.uses`, `- ${flow(value)}`, {
            path: ['nodes', owner, 'uses'],
            value,
            append: true,
          }),
        };
      });
    }

    if (span.kind === 'server' && placed.node && !placed.endpoint) {
      const method = text(span.attributes, 'http.request.method', 'http.method')?.toUpperCase();
      const route = text(span.attributes, 'http.route');
      const node = placed.node;
      if (method && route) {
        const path = manifestPath(route);
        this.#note(`endpoint:${node}:${method} ${path}`, () => {
          const taken = new Set(graph.nodes.get(node)?.endpointIds ?? []);
          const id = endpointId(method, path, taken);
          return {
            kind: 'endpoint',
            label: `${method} ${path}`,
            node,
            message: `${node} answered ${method} ${path}, which is not one of its endpoints.`,
            suggestion: this.#suggestion(
              `nodes.${node}.endpoints`,
              `${id}: ${flow({ method, path })}`,
              { path: ['nodes', node, 'endpoints', id], value: { method, path } },
            ),
          };
        });
      }
    }

    if ((span.kind === 'client' || span.kind === 'producer') && placed.node && !placed.target) {
      const host = hostOf(span.attributes);
      if (host && !LOOPBACK.has(host)) {
        this.#note(`host:${host}`, () => {
          const id = freeId(hostName(host), graph);
          return {
            kind: 'host',
            label: host,
            ...(placed.node ? { node: placed.node } : {}),
            message: `${placed.node} calls ${host}, which no part of the map is.`,
            suggestion: this.#suggestion('nodes', `${id}: { kind: external, hosts: [${host}] }`, {
              path: ['nodes', id],
              value: { kind: 'external', hosts: [host] },
            }),
          };
        });
      }
    }
  }

  /** What the map lacks, seen most often first. */
  list(): LiveFinding[] {
    const oldest = this.#now() - FORGET_MS;
    for (const [key, kept] of this.#kept) {
      if (kept.at >= oldest) break;
      this.#kept.delete(key);
    }
    return [...this.#kept.values()]
      .map((kept) => kept.finding)
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  }

  clear(): void {
    this.#kept.clear();
  }
}

/** The host a call went to, from whichever attributes say it. */
function hostOf(attributes: Record<string, AttributeValue>): string | undefined {
  const named = text(attributes, 'server.address', 'net.peer.name');
  if (named) return named.toLowerCase();
  const url = text(attributes, 'url.full', 'http.url');
  if (!url) return undefined;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}
