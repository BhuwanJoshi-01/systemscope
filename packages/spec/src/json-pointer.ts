/**
 * RFC 6901 JSON pointers, such as `/users/0/email`: the part after `#` in
 * `${file:secrets.json#/users/0/email}` and in OpenAPI `$ref`s.
 */

export class JsonPointerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonPointerError';
  }
}

/** The keys a pointer walks through. `~1` stands for `/` and `~0` for `~`. */
export function parseJsonPointer(pointer: string): string[] {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) {
    throw new JsonPointerError('A JSON pointer must be empty or start with "/".');
  }
  return pointer
    .slice(1)
    .split('/')
    .map((token) => {
      if (/~(?![01])/.test(token)) {
        throw new JsonPointerError('In a JSON pointer, "~" must be followed by 0 or 1.');
      }
      return token.replace(/~1/g, '/').replace(/~0/g, '~');
    });
}

/** Writes keys back as a pointer, escaping `~` and `/`. */
export function formatJsonPointer(tokens: readonly string[]): string {
  return tokens.map((token) => `/${token.replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

export type JsonPointerResult =
  | { found: true; value: unknown }
  /** `missing` is the shortest part of the pointer that does not exist. */
  | { found: false; missing: string };

const ARRAY_INDEX = /^(0|[1-9][0-9]*)$/;

/**
 * The value a pointer refers to. Only a document's own keys are followed, so pointers such as
 * `/__proto__/x` or `/a/constructor` can never reach JavaScript internals.
 */
export function resolveJsonPointer(document: unknown, pointer: string): JsonPointerResult {
  const tokens = parseJsonPointer(pointer);
  let current = document;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as string;
    if (Array.isArray(current) && ARRAY_INDEX.test(token) && Number(token) < current.length) {
      current = current[Number(token)];
    } else if (
      current !== null &&
      typeof current === 'object' &&
      !Array.isArray(current) &&
      Object.hasOwn(current, token)
    ) {
      current = (current as Record<string, unknown>)[token];
    } else {
      return { found: false, missing: formatJsonPointer(tokens.slice(0, i + 1)) };
    }
  }
  return { found: true, value: current };
}
