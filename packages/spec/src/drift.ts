import type { ManifestPath } from './diagnostics.ts';

/** Something to add to a manifest: an entry of a map at `path`, or with `append`, an item of the list at `path`. */
export interface Addition {
  path: ManifestPath;
  value: unknown;
  append?: true;
}

/** Ways the map and the code can disagree. */
export type DriftKind =
  /** A route is in the code but not on the map. */
  | 'endpoint-missing-in-map'
  /** An endpoint is on the map but not in the code. */
  | 'endpoint-missing-in-code'
  /** A part calls another, or an outside service, but the map has no arrow between them. */
  | 'edge-missing-in-map'
  /** A Docker Compose file runs a service the map has no node for. */
  | 'node-missing-in-map'
  /** A node's `code` folder does not exist. */
  | 'code-folder-missing'
  /** Evidence points at a file that is gone. */
  | 'evidence-stale'
  /** The scan cannot check a part: no detector covers it yet. */
  | 'unverifiable';

/** One disagreement between the map and the code. */
export interface DriftItem {
  kind: DriftKind;
  /** Errors fail CI; warnings come from facts that were only inferred; notes inform. */
  severity: 'error' | 'warning' | 'info';
  /** Stable across runs and line changes: what baselines and ignores refer to. */
  fingerprint: string;
  message: string;
  node?: string;
  /** The endpoint's reference on the map. */
  endpoint?: string;
  /** The route in the code. */
  route?: { method: string; path: string; canonical: string };
  /** Where it is: the code for something missing from the map, the manifest otherwise. */
  at?: { file: string; line?: number; column?: number };
  /** What to add to the map, and where. */
  suggestion?: {
    file: string;
    under: string;
    yaml: string;
    /** The same as data, for the map's edit mode: see `additionEdit`. */
    add?: Addition;
  };
}

/** FNV-1a, 64 bits, as hex: a short, stable fingerprint that runs in the browser too. */
export function fingerprint(...parts: string[]): string {
  let hash = 0xcbf29ce484222325n;
  const text = parts.join('\n');
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0').slice(0, 12);
}

const VERBS: Record<string, [string, string]> = {
  // [on a collection, on one item]
  GET: ['list', 'get'],
  POST: ['create', 'create'],
  PUT: ['replace', 'replace'],
  PATCH: ['update', 'update'],
  DELETE: ['delete', 'delete'],
  ALL: ['any', 'any'],
};

/** True for words that name a collection: users, orders, stats, but not status or address. */
const isPlural = (word: string) => /s$/.test(word) && !/(ss|us|is)$/.test(word);

/**
 * An endpoint id for a route, from its path and method: GET /v1/users is `v1.users.list`,
 * GET /v1/users/{id} is `v1.users.get`, GET /health is `health`, POST /auth/login is
 * `auth.login`. Unique among `taken`.
 */
export function endpointId(
  method: string,
  path: string,
  taken: ReadonlySet<string> = new Set(),
): string {
  const segments = path.split('/').filter(Boolean);
  const item = /^\{.*\}$/.test(segments.at(-1) ?? '');
  const words = segments
    .filter((segment) => !/^\{.*\}$/.test(segment))
    .map((segment) =>
      segment
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, ''),
    )
    .filter(Boolean);
  const verb = method.toUpperCase();
  const [collection, one] = VERBS[verb] ?? [method.toLowerCase(), method.toLowerCase()];
  let parts: string[];
  if (words.length === 0) parts = verb === 'GET' ? ['root'] : ['root', collection];
  else if (item) parts = [...words, one];
  else if (isPlural(words.at(-1) ?? '')) parts = [...words, collection];
  // A thing, not a collection: GET /health reads it, POST /auth/login does it.
  else if (verb === 'GET' || verb === 'POST') parts = words;
  else parts = [...words, collection];
  let id = parts.join('.').slice(0, 60);
  if (!/^[a-z]/.test(id)) id = `r${id}`;
  let unique = id;
  for (let n = 2; taken.has(unique); n++) unique = `${id}-${n}`;
  return unique;
}
