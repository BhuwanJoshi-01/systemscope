import {
  type Graph,
  isMutating,
  type Manifest,
  resolveEndpointRef,
  suggestKey,
} from '@systemscope/spec';
import type { HttpRequest } from '../http/client.ts';
import { VERSION } from '../version.ts';

/** A call someone wants to make: an endpoint from the manifest, or any path of a node. */
export interface CallSpec {
  /** An endpoint reference: `api.orders.get` or `api:GET /orders/{id}`. */
  endpoint?: string;
  /** For a free-form call: the node, method and path. */
  node?: string;
  method?: string;
  path?: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
  body?: unknown;
  /** An auth profile id, or "none"; overrides the endpoint's own. */
  auth?: string;
  /** Fill in anything not given from the endpoint's examples. Default true. */
  examples?: boolean;
}

/** The parts of a request, still with placeholders in them. */
export interface CallParts {
  base: string;
  path: string;
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  body?: unknown;
}

export interface PlannedCall {
  node: string;
  /** The endpoint's reference, when the call is to a known endpoint. */
  endpoint?: string;
  method: string;
  /** How the call is shown: "POST /orders". */
  label: string;
  mutating: boolean;
  /** The auth profile to apply, if any. */
  auth?: string;
  parts: CallParts;
}

/** A call that cannot be made as asked; the message says what to change. */
export class CallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CallError';
  }
}

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/** Checks a call against the manifest and fills in defaults. Nothing is rendered or sent. */
export function planCall(
  graph: Graph,
  manifest: Manifest,
  envId: string,
  spec: CallSpec,
): PlannedCall {
  const environment = manifest.environments?.[envId];
  if (!environment) {
    const known = Object.keys(manifest.environments ?? {});
    const hint = suggestKey(envId, known);
    throw new CallError(
      `There is no environment ${envId}.${hint ? ` Did you mean ${hint}?` : known.length ? ` Choose one of: ${known.join(', ')}.` : ''}`,
    );
  }
  const useExamples = spec.examples !== false;

  let node: string;
  let method: string;
  let path: string;
  let endpointRef: string | undefined;
  let mutating: boolean;
  let auth: string | undefined;
  let examples: Pick<CallParts, 'params' | 'query' | 'headers'> & { body?: unknown } = {
    params: {},
    query: {},
    headers: {},
  };

  if (spec.endpoint) {
    const found = resolveEndpointRef(graph, spec.endpoint);
    if (!found) {
      const hint = suggestKey(spec.endpoint, [...graph.endpoints.keys()]);
      throw new CallError(
        `There is no endpoint ${spec.endpoint}.${hint ? ` Did you mean ${hint}?` : ''}`,
      );
    }
    const { endpoint } = found;
    if (!endpoint.method || !endpoint.path) {
      throw new CallError(
        `${found.ref} is a ${endpoint.operation ? 'GraphQL operation' : 'WebSocket or SSE channel'}; only HTTP endpoints can be called for now.`,
      );
    }
    node = found.node;
    method = endpoint.method;
    path = endpoint.path;
    endpointRef = found.ref;
    mutating = isMutating(endpoint);
    auth = endpoint.auth;
    if (useExamples) {
      examples = {
        params: { ...(endpoint.params ?? {}) },
        query: { ...(endpoint.query ?? {}) },
        headers: { ...(endpoint.headers ?? {}) },
        ...(endpoint.body !== undefined ? { body: endpoint.body } : {}),
      };
    }
  } else {
    if (!spec.node || !graph.nodes.has(spec.node)) {
      throw new CallError(
        spec.node ? `There is no node ${spec.node}.` : 'Say which endpoint to call, or which node.',
      );
    }
    node = spec.node;
    method = (spec.method ?? 'GET').toUpperCase();
    path = spec.path ?? '/';
    if (!path.startsWith('/')) throw new CallError(`The path must start with "/": ${path}`);
    mutating = !SAFE_METHODS.includes(method);
  }

  const base = environment.urls?.[node];
  if (!base) {
    throw new CallError(
      `${node} has no URL in ${envId}. Add one under environments.${envId}.urls.`,
    );
  }
  const chosenAuth = spec.auth ?? auth;
  const body = spec.body !== undefined ? spec.body : examples.body;
  return {
    node,
    ...(endpointRef ? { endpoint: endpointRef } : {}),
    method,
    label: `${method} ${path}`,
    mutating,
    ...(chosenAuth && chosenAuth !== 'none' ? { auth: chosenAuth } : {}),
    parts: {
      base,
      path,
      params: { ...examples.params, ...(spec.params ?? {}) },
      query: { ...examples.query, ...(spec.query ?? {}) },
      headers: { ...examples.headers, ...(spec.headers ?? {}) },
      ...(body !== undefined ? { body } : {}),
    },
  };
}

const text = (value: unknown) =>
  typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);

/**
 * Builds the HTTP request from rendered parts: path parameters are URL-encoded, the query is
 * added, and objects become JSON bodies.
 */
export function assembleRequest(method: string, parts: CallParts): HttpRequest {
  const missing: string[] = [];
  const path = parts.path.replace(/\{([^}]+)\}/g, (_whole, name: string) => {
    const value = parts.params[name];
    if (value === undefined || value === null || value === '') {
      missing.push(name);
      return '';
    }
    return encodeURIComponent(text(value));
  });
  if (missing.length > 0) {
    throw new CallError(`The path ${parts.path} needs ${missing.join(' and ')}.`);
  }

  const url = new URL(`${parts.base.replace(/\/+$/, '')}${path}`);
  for (const [key, value] of Object.entries(parts.query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined && item !== null) url.searchParams.append(key, text(item));
    }
  }

  const headers: Record<string, string> = {
    accept: 'application/json',
    'user-agent': `SystemScope/${VERSION}`,
  };
  for (const [name, value] of Object.entries(parts.headers))
    headers[name.toLowerCase()] = text(value);

  let body: string | undefined;
  if (parts.body !== undefined && parts.body !== null) {
    if (typeof parts.body === 'string') body = parts.body;
    else {
      body = JSON.stringify(parts.body);
      headers['content-type'] ??= 'application/json';
    }
  }
  return { method, url: url.href, headers, ...(body !== undefined ? { body } : {}) };
}
