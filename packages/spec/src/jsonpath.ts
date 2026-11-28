/**
 * The small JSON path subset SystemScope supports (see `JSON_PATH_PATTERN`): `$` for the whole
 * body, `.name` for a field, `[0]` for an array item and `["any key"]` for a field with any
 * name. There are no filters and no script expressions, so evaluating a path never runs code.
 */

/** A field name or an array index. */
export type JsonPathStep = string | number;

export class JsonPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonPathError';
  }
}

const NAME_START = /[A-Za-z_$]/;
const NAME_PART = /[\w$-]/;

/** The steps of a path such as `$.items[0]["unit price"]`. */
export function parseJsonPath(path: string): JsonPathStep[] {
  if (!path.startsWith('$')) throw new JsonPathError('A JSON path must start with "$".');
  const steps: JsonPathStep[] = [];
  let i = 1;
  const fail = (what: string): never => {
    throw new JsonPathError(`${what} at position ${i + 1} of ${path}.`);
  };
  while (i < path.length) {
    const char = path[i];
    if (char === '.') {
      i += 1;
      if (!NAME_START.test(path[i] ?? '')) fail('Expected a field name');
      let name = '';
      while (i < path.length && NAME_PART.test(path[i] as string)) name += path[i++];
      steps.push(name);
    } else if (char === '[') {
      i += 1;
      const quote = path[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        let key = '';
        while (i < path.length && path[i] !== quote) {
          if (path[i] === '\\') i += 1;
          if (i >= path.length) break;
          key += path[i++];
        }
        if (path[i] !== quote) fail('Missing closing quote');
        i += 1;
        steps.push(key);
      } else {
        let digits = '';
        while (i < path.length && /\d/.test(path[i] as string)) digits += path[i++];
        if (digits === '') fail('Expected an array index or a quoted name');
        steps.push(Number(digits));
      }
      if (path[i] !== ']') fail('Expected "]"');
      i += 1;
    } else {
      fail(`Unexpected "${char}"`);
    }
  }
  return steps;
}

/** Writes steps back as a path, for messages. */
export function formatJsonPath(steps: readonly JsonPathStep[]): string {
  return `$${steps
    .map((step) =>
      typeof step === 'number'
        ? `[${step}]`
        : /^[A-Za-z_$][\w$-]*$/.test(step)
          ? `.${step}`
          : `[${JSON.stringify(step)}]`,
    )
    .join('')}`;
}

export type JsonPathResult =
  | { found: true; value: unknown }
  /** `missing` is the shortest part of the path that does not exist. */
  | { found: false; missing: string };

/**
 * The value at a path. Only a document's own fields are followed, and arrays answer only to
 * numeric indexes, so `$.items.length` or `$.constructor` find nothing.
 */
export function evaluateJsonPath(document: unknown, path: string): JsonPathResult {
  const steps = parseJsonPath(path);
  let current = document;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] as JsonPathStep;
    if (Array.isArray(current)) {
      if (typeof step === 'number' && step < current.length) {
        current = current[step];
        continue;
      }
    } else if (
      typeof step === 'string' &&
      current !== null &&
      typeof current === 'object' &&
      Object.hasOwn(current, step)
    ) {
      current = (current as Record<string, unknown>)[step];
      continue;
    }
    return { found: false, missing: formatJsonPath(steps.slice(0, i + 1)) };
  }
  return { found: true, value: current };
}
