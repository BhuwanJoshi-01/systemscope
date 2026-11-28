import type { Graph } from '@systemscope/spec';

/** One editable name and value: a path parameter, a query value or a header. */
export interface Row {
  key: string;
  value: string;
}

/** What the Console's form holds. Values may contain placeholders; the runner fills them in. */
export interface Draft {
  /** An endpoint reference, or '' for a free-form call. */
  endpoint: string;
  node: string;
  method: string;
  path: string;
  params: Row[];
  query: Row[];
  headers: Row[];
  /** JSON text, or plain text when a non-JSON content type is set. */
  body: string;
  /** '' for the endpoint's own profile, 'none', or a profile id. */
  auth: string;
}

export const EMPTY_DRAFT: Draft = {
  endpoint: '',
  node: '',
  method: 'GET',
  path: '/',
  params: [],
  query: [],
  headers: [],
  body: '',
  auth: '',
};

const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

const toRows = (record: Readonly<Record<string, unknown>> | undefined): Row[] =>
  Object.entries(record ?? {}).map(([key, value]) => ({ key, value: asText(value) }));

/** Path parameter names in order: `/orders/{id}/items/{item}` gives id and item. */
export function pathParams(path: string): string[] {
  return [...path.matchAll(/\{([^}*]+)\}/g)].map((match) => match[1] as string);
}

/** A draft filled in from an endpoint's examples, with a row for every path parameter. */
export function draftFromEndpoint(graph: Graph, ref: string): Draft | undefined {
  const entry = graph.endpoints.get(ref);
  if (!entry?.endpoint.method || !entry.endpoint.path) return undefined;
  const { endpoint } = entry;
  const params = toRows(endpoint.params);
  for (const name of pathParams(endpoint.path ?? '')) {
    if (!params.some((row) => row.key === name)) params.push({ key: name, value: '' });
  }
  return {
    endpoint: ref,
    node: entry.node,
    method: endpoint.method ?? 'GET',
    path: endpoint.path ?? '/',
    params,
    query: toRows(endpoint.query),
    headers: toRows(endpoint.headers),
    body: endpoint.body === undefined ? '' : JSON.stringify(endpoint.body, null, 2),
    auth: '',
  };
}

const toRecord = (rows: Row[]) =>
  Object.fromEntries(
    rows.filter((row) => row.key.trim() !== '').map((row) => [row.key.trim(), row.value]),
  );

/** The body of `POST /api/requests` for a draft, or what is wrong with the draft. */
export function callPayload(
  draft: Draft,
  env: string,
): { payload: Record<string, unknown> } | { problem: string } {
  let body: unknown;
  if (draft.body.trim() !== '') {
    const type =
      draft.headers.find((row) => row.key.trim().toLowerCase() === 'content-type')?.value ??
      'application/json';
    if (type.toLowerCase().includes('json')) {
      try {
        body = JSON.parse(draft.body);
      } catch (error) {
        return { problem: `The body is not valid JSON: ${(error as Error).message}` };
      }
    } else {
      body = draft.body;
    }
  }
  if (!draft.endpoint) {
    if (!draft.node) return { problem: 'Choose an endpoint, or a service for a free-form call.' };
    if (!draft.path.startsWith('/')) return { problem: 'The path must start with "/".' };
  }
  return {
    payload: {
      env,
      // The form already holds the examples; send exactly what is in it.
      examples: false,
      ...(draft.endpoint
        ? { endpoint: draft.endpoint }
        : { node: draft.node, method: draft.method, path: draft.path }),
      params: toRecord(draft.params),
      query: toRecord(draft.query),
      headers: toRecord(draft.headers),
      ...(body !== undefined ? { body } : {}),
      ...(draft.auth ? { auth: draft.auth } : {}),
    },
  };
}
