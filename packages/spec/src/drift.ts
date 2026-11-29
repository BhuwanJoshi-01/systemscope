/** Ways the map and the code can disagree. */
export type DriftKind =
  /** A route is in the code but not on the map. */
  | 'endpoint-missing-in-map'
  /** An endpoint is on the map but not in the code. */
  | 'endpoint-missing-in-code'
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
  suggestion?: { file: string; under: string; yaml: string };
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

/**
 * An endpoint id for a route, from its path and method: GET /v1/users is `v1.users.list`, GET
 * /v1/users/{id} is `v1.users.get`. Unique among `taken`.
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
  const [collection, one] = VERBS[method.toUpperCase()] ?? [
    method.toLowerCase(),
    method.toLowerCase(),
  ];
  let id = [...words, item ? one : collection].join('.').slice(0, 60) || 'root';
  if (!/^[a-z]/.test(id)) id = `r${id}`;
  let unique = id;
  for (let n = 2; taken.has(unique); n++) unique = `${id}-${n}`;
  return unique;
}
