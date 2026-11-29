import type { Redactor } from '../secrets/redact.ts';
import type { AttributeValue } from './otlp.ts';

/**
 * The span attributes live mode keeps: what places a span on the map, and what helps read it.
 * Everything else stays out of memory, the page and the event stream: SQL text, full URLs with
 * their query strings, headers, bodies, user ids. Both generations of OpenTelemetry names are
 * listed. A manifest can add names with `live.attributes`.
 */
export const KEPT_ATTRIBUTES: ReadonlySet<string> = new Set([
  // HTTP
  'http.request.method',
  'http.method',
  'http.route',
  'http.response.status_code',
  'http.status_code',
  'url.path',
  'url.scheme',
  'http.target',
  'http.scheme',
  // Where a call went
  'server.address',
  'server.port',
  'net.peer.name',
  'net.peer.port',
  'network.peer.address',
  'network.peer.port',
  'network.protocol.name',
  'network.protocol.version',
  'peer.service',
  // Databases: which one and what kind of operation, never the query itself
  'db.system',
  'db.system.name',
  'db.name',
  'db.namespace',
  'db.operation',
  'db.operation.name',
  'db.collection.name',
  'db.sql.table',
  // Messaging
  'messaging.system',
  'messaging.destination.name',
  'messaging.destination',
  'messaging.operation',
  'messaging.operation.type',
  'messaging.operation.name',
  // RPC
  'rpc.system',
  'rpc.service',
  'rpc.method',
  'rpc.grpc.status_code',
  // Errors
  'error.type',
]);

/** Longest text kept from one attribute. */
export const MAX_TEXT = 256;

/** Text as live mode keeps it: secrets the runner knows hidden first, then cut to 256. */
export function cleanText(value: string, redactor?: Redactor): string {
  const hidden = redactor ? redactor.string(value) : value;
  return hidden.length > MAX_TEXT ? `${hidden.slice(0, MAX_TEXT)}…` : hidden;
}

export type KeptAttributes = Record<string, string | number | boolean>;

/**
 * Only the attributes worth keeping, each a plain value: secrets the runner knows are hidden
 * first, then long text is cut. A full URL is never kept; its path and host are.
 */
export function keepAttributes(
  attributes: Readonly<Record<string, AttributeValue>>,
  extra: ReadonlySet<string> = new Set(),
  redactor?: Redactor,
): KeptAttributes {
  const clean = (value: string) => cleanText(value, redactor);
  const out = Object.create(null) as KeptAttributes;
  for (const [key, value] of Object.entries(attributes)) {
    if (!KEPT_ATTRIBUTES.has(key) && !extra.has(key)) continue;
    // A name added in the manifest that sounds like a secret stays out all the same.
    if (redactor?.isSecretKey(key)) continue;
    if (typeof value === 'string') out[key] = clean(value);
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
  }
  // http.target is the path with its query string; the query can carry tokens.
  const target = out['http.target'];
  if (typeof target === 'string') out['http.target'] = target.split('?')[0] ?? '';
  const full = attributes['url.full'] ?? attributes['http.url'];
  if (typeof full === 'string') {
    try {
      const url = new URL(full);
      out['url.path'] ??= clean(url.pathname);
      out['server.address'] ??= clean(url.hostname);
      if (url.port) out['server.port'] ??= Number(url.port);
    } catch {
      // Not a URL: nothing to take from it.
    }
  }
  return out;
}
