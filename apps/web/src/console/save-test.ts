import type { Draft } from './draft.ts';

/** Header names whose values are secrets: they never go into the manifest. */
const SECRET_HEADER = /authorization|cookie|token|secret|api[-_]?key|password|session/i;

export type TestKind = 'contract' | 'latency';

export interface SavedTest {
  id: string;
  test: Record<string, unknown>;
  /** Headers that were left out because they carry secrets. */
  dropped: string[];
}

const rows = (list: Draft['params']) =>
  Object.fromEntries(
    list.filter((row) => row.key.trim() !== '').map((row) => [row.key.trim(), row.value]),
  );

/** A test id from an endpoint reference: `api.orders.get` makes `api-orders-get-latency`. */
function testId(endpoint: string, kind: TestKind, taken: ReadonlySet<string>): string {
  const base = `${endpoint.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}-${kind}`
    .replace(/^[^a-z]+/, '')
    .slice(0, 56);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/**
 * The test a Console call becomes: the same endpoint, called with what was entered, in the
 * environment it was sent to. Headers that carry secrets are left out: a test signs in with an
 * auth profile instead.
 */
export function testFromDraft(
  draft: Draft,
  kind: TestKind,
  env: string,
  taken: ReadonlySet<string>,
): SavedTest | { problem: string } {
  if (!draft.endpoint) {
    return { problem: 'Only a call to an endpoint on the map can become a test.' };
  }
  const headers = rows(draft.headers);
  const dropped = Object.keys(headers).filter((name) => SECRET_HEADER.test(name));
  for (const name of dropped) delete headers[name];
  let body: unknown;
  if (draft.body.trim() !== '') {
    try {
      body = JSON.parse(draft.body);
    } catch {
      body = draft.body;
    }
  }
  const params = rows(draft.params);
  const query = rows(draft.query);
  const test: Record<string, unknown> = {
    type: kind,
    target: draft.endpoint,
    env: [env],
    ...(draft.auth ? { auth: draft.auth } : {}),
    ...(Object.keys(params).length > 0 ? { params } : {}),
    ...(Object.keys(query).length > 0 ? { query } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(body !== undefined ? { body } : {}),
  };
  return { id: testId(draft.endpoint, kind, taken), test, dropped };
}
