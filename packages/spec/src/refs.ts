import { HTTP_METHODS, type HttpMethod } from './schema/endpoint.ts';
import { EDGE_REF_PATTERN, ENDPOINT_REF_PATTERN } from './schema/refs.ts';

/** `api.auth.login`: an endpoint picked by its id. */
export interface EndpointRefById {
  kind: 'id';
  node: string;
  endpoint: string;
}

/** `api:GET /orders/{id}`: an endpoint picked by method and path. */
export interface EndpointRefByRoute {
  kind: 'route';
  node: string;
  method: HttpMethod;
  path: string;
}

export type ParsedEndpointRef = EndpointRefById | EndpointRefByRoute;

/** Parses an endpoint reference, or returns undefined when it is malformed. */
export function parseEndpointRef(ref: string): ParsedEndpointRef | undefined {
  if (!ENDPOINT_REF_PATTERN.test(ref)) return undefined;
  const colon = ref.indexOf(':');
  const dot = ref.indexOf('.');
  if (colon !== -1 && (dot === -1 || colon < dot)) {
    const node = ref.slice(0, colon);
    const rest = ref.slice(colon + 1);
    const space = rest.indexOf(' ');
    const method = rest.slice(0, space) as HttpMethod;
    if (!HTTP_METHODS.includes(method)) return undefined;
    return { kind: 'route', node, method, path: rest.slice(space + 1) };
  }
  return { kind: 'id', node: ref.slice(0, dot), endpoint: ref.slice(dot + 1) };
}

export function formatEndpointRef(ref: ParsedEndpointRef): string {
  return ref.kind === 'id'
    ? `${ref.node}.${ref.endpoint}`
    : `${ref.node}:${ref.method} ${ref.path}`;
}

export interface ParsedEdgeRef {
  from: string;
  to: string;
  name?: string;
}

/** Parses `from -> to` or `from -> to#name`, or returns undefined when malformed. */
export function parseEdgeRef(ref: string): ParsedEdgeRef | undefined {
  if (!EDGE_REF_PATTERN.test(ref)) return undefined;
  const [left, right] = ref.split('->').map((part) => part.trim()) as [string, string];
  const hash = right.indexOf('#');
  return hash === -1
    ? { from: left, to: right }
    : { from: left, to: right.slice(0, hash), name: right.slice(hash + 1) };
}

/** The canonical id of an edge: `from->to`, plus `#name` when it has one. */
export function edgeId(from: string, to: string, name?: string): string {
  return name ? `${from}->${to}#${name}` : `${from}->${to}`;
}
