import type { z } from 'zod';
import { type Diagnostic, diagnostic, type ManifestPath } from './diagnostics.ts';
import { JSON_PATH_PATTERN } from './schema/expect.ts';
import { Manifest } from './schema/manifest.ts';
import {
  DURATION_PATTERN,
  ENDPOINT_ID_PATTERN,
  ID_PATTERN,
  PERCENT_PATTERN,
} from './schema/primitives.ts';
import { EDGE_REF_PATTERN, ENDPOINT_REF_PATTERN } from './schema/refs.ts';

type Issue = z.core.$ZodIssue;

/** Plain-language descriptions of the regex patterns used in the schema. */
const FRIENDLY_PATTERNS = new Map<string, string>([
  [
    String(ID_PATTERN),
    'a short id: lowercase letters, digits, "-" and "_", starting with a letter',
  ],
  [String(ENDPOINT_ID_PATTERN), 'an endpoint id: lowercase letters, digits, ".", "-" and "_"'],
  [String(DURATION_PATTERN), 'a duration such as 250ms, 2s or 1m'],
  [String(PERCENT_PATTERN), 'a percentage such as 1%'],
  [String(JSON_PATH_PATTERN), 'a JSON path such as $.items[0].id'],
  [
    String(ENDPOINT_REF_PATTERN),
    'an endpoint reference such as api.orders.get or api:GET /orders/{id}',
  ],
  [String(EDGE_REF_PATTERN), 'an edge such as "api -> db"'],
  [String(/^\/\S*$/), 'a path that starts with "/" and has no spaces'],
  [String(/^[1-5]xx$/), 'a status class such as "2xx"'],
  [String(/^[A-Za-z_][A-Za-z0-9_]*$/), 'a variable name: letters, digits and _'],
]);

const FRIENDLY_TYPES: Record<string, string> = {
  string: 'text',
  number: 'a number',
  int: 'a whole number',
  boolean: 'true or false',
  array: 'a list',
  object: 'a map of keys and values',
  record: 'a map of keys and values',
  null: 'null',
  undefined: 'nothing',
};

function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'object') return 'a map';
  if (typeof value === 'string')
    return `the text "${value.length > 40 ? `${value.slice(0, 37)}…` : value}"`;
  return `${typeof value} ${String(value)}`;
}

/** Every key used by any object in the manifest schema, for "did you mean" hints. */
function collectKeys(
  schema: unknown,
  keys = new Set<string>(),
  seen = new Set<unknown>(),
): Set<string> {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return keys;
  seen.add(schema);
  const def = (schema as { _zod?: { def?: Record<string, unknown> } })._zod?.def;
  if (!def) return keys;
  if (def.type === 'object' && def.shape && typeof def.shape === 'object') {
    for (const [key, value] of Object.entries(def.shape as Record<string, unknown>)) {
      keys.add(key);
      collectKeys(value, keys, seen);
    }
  }
  for (const field of ['innerType', 'element', 'valueType', 'in', 'out'])
    collectKeys(def[field], keys, seen);
  if (Array.isArray(def.options)) for (const option of def.options) collectKeys(option, keys, seen);
  return keys;
}

const KNOWN_KEYS = [...collectKeys(Manifest)];

/** Edit distance where swapping two neighbouring letters counts as one edit (lable -> label). */
function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const row = d[i] as number[];
      const up = d[i - 1] as number[];
      row[j] = Math.min(
        (up[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (up[j - 1] as number) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j] as number, ((d[i - 2] as number[])[j - 2] as number) + 1);
      }
    }
  }
  return (d[a.length] as number[])[b.length] as number;
}

/** The closest known key to a misspelled one, if it is close enough to be a typo. */
export function suggestKey(
  key: string,
  candidates: readonly string[] = KNOWN_KEYS,
): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  const lower = key.toLowerCase();
  for (const candidate of candidates) {
    if (candidate === key) return undefined; // the key is valid; nothing to suggest
    const distance = editDistance(lower, candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  const allowed = key.length <= 4 ? 1 : key.length <= 8 ? 2 : 3;
  return best !== undefined && bestDistance <= allowed ? best : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function branchScore(issues: readonly Issue[]): number {
  let score = 0;
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') score += issue.keys.length;
    else if (issue.code === 'invalid_type' && issue.path.length === 0) score += 5;
    else if (issue.code === 'invalid_union') score += 2;
    else score += 1;
  }
  return score;
}

function quote(values: readonly unknown[]): string {
  return values.map((v) => JSON.stringify(v)).join(', ');
}

/** Turns zod issues into SystemScope diagnostics with plain-language messages. */
export function issuesToDiagnostics(
  issues: readonly Issue[],
  base: ManifestPath = [],
): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const issue of issues) {
    const path: ManifestPath = [...base, ...(issue.path as ManifestPath)];
    const last = path[path.length - 1];
    const input = (issue as { input?: unknown }).input;
    const hasInput = input !== undefined;
    switch (issue.code) {
      case 'unrecognized_keys':
        for (const key of issue.keys) {
          const suggestion = suggestKey(key);
          const owner = isPlainObject(input) ? input : undefined;
          // `label: a, b, c` inside { … } turns b and c into keys with no value.
          const commaTrap = owner !== undefined && owner[key] === null;
          const hint = commaTrap
            ? `"${key}" has no value. If it was part of a longer text inside { … }, put quotes around the whole text, because commas split { … } maps.${suggestion ? ` Otherwise, did you mean "${suggestion}"?` : ''}`
            : suggestion
              ? `Did you mean "${suggestion}"?`
              : 'Check the spelling, or remove it.';
          out.push(diagnostic('SS101', [...path, key], `Unknown key "${key}".`, { hint }));
        }
        break;
      case 'invalid_type':
        if (!hasInput) {
          out.push(
            diagnostic('SS103', path, `"${String(last)}" is required.`, {
              hint: `Add it: ${FRIENDLY_TYPES[issue.expected] ?? issue.expected}.`,
            }),
          );
        } else {
          out.push(
            diagnostic(
              'SS104',
              path,
              `Expected ${FRIENDLY_TYPES[issue.expected] ?? issue.expected}, got ${describeValue(input)}.`,
            ),
          );
        }
        break;
      case 'invalid_value':
        out.push(
          diagnostic(
            'SS102',
            path,
            issue.values.length === 1
              ? `Must be ${quote(issue.values)}${hasInput ? `, not ${JSON.stringify(input)}` : ''}.`
              : `${hasInput ? `${JSON.stringify(input)} is not allowed here. ` : ''}Use one of: ${quote(issue.values)}.`,
          ),
        );
        break;
      case 'invalid_format': {
        const friendly =
          issue.format === 'regex' && issue.pattern
            ? FRIENDLY_PATTERNS.get(issue.pattern)
            : undefined;
        out.push(
          diagnostic(
            'SS102',
            path,
            friendly
              ? `${hasInput ? `${JSON.stringify(input)} is not valid: it` : 'It'} must be ${friendly}.`
              : issue.message,
          ),
        );
        break;
      }
      case 'too_small':
        out.push(
          diagnostic(
            'SS102',
            path,
            issue.origin === 'string' && Number(issue.minimum) === 1
              ? 'Cannot be empty.'
              : issue.origin === 'array'
                ? `Needs at least ${issue.minimum} item${Number(issue.minimum) === 1 ? '' : 's'}.`
                : `Must be at least ${issue.minimum}.`,
          ),
        );
        break;
      case 'too_big':
        out.push(
          diagnostic(
            'SS102',
            path,
            issue.origin === 'array'
              ? `Allows at most ${issue.maximum} items.`
              : `Must be at most ${issue.maximum}.`,
          ),
        );
        break;
      case 'invalid_key':
        out.push(
          diagnostic('SS102', path, `The key "${String(last)}" is not valid.`, {
            hint: issuesToDiagnostics(issue.issues)
              .map((d) => d.message.replace(/^It must/, 'It must'))
              .join(' '),
          }),
        );
        break;
      case 'invalid_union': {
        const note = (issue as { note?: string }).note;
        const options = (issue as { options?: unknown[] }).options;
        if (note === 'No matching discriminator' && options) {
          const key = (issue as { discriminator?: string }).discriminator ?? String(last);
          const value =
            input && typeof input === 'object' && !Array.isArray(input)
              ? (input as Record<string, unknown>)[key]
              : input;
          out.push(
            diagnostic(
              'SS102',
              path,
              `${value !== undefined ? `${JSON.stringify(value)} is not a known ${key}. ` : ''}Use one of: ${quote(options)}.`,
            ),
          );
          break;
        }
        const branches = issue.errors;
        if (branches.length === 0) {
          out.push(diagnostic('SS102', path, issue.message));
          break;
        }
        const best = branches.reduce((a, b) => (branchScore(b) < branchScore(a) ? b : a));
        out.push(...issuesToDiagnostics(best, path));
        break;
      }
      default:
        out.push(diagnostic('SS102', path, issue.message));
    }
  }
  return out;
}

/** Parses with a schema and returns either the data or diagnostics. */
export function parseWithDiagnostics<T extends z.ZodType>(
  schema: T,
  input: unknown,
): { data: z.output<T>; diagnostics: [] } | { data: undefined; diagnostics: Diagnostic[] } {
  const result = schema.safeParse(input, { reportInput: true });
  if (result.success) return { data: result.data, diagnostics: [] };
  return { data: undefined, diagnostics: issuesToDiagnostics(result.error.issues) };
}
