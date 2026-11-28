/**
 * The `${…}` placeholder language used across the manifest.
 *
 * Secret sources (resolved only by the runner, never shown in the UI):
 *   ${env:NAME}                 a variable from the process environment or a .env file
 *   ${file:path#/json/pointer}  a field of a JSON file (or the whole file without a pointer)
 *   ${totp:env:NAME}            a current one-time code from a TOTP secret (also totp:file:…)
 * Plain values:
 *   ${vars.name}                a value from `vars` (manifest or environment)
 *   ${steps.order.id}           a value extracted by an earlier flow step
 *   ${token}                    a value extracted by the current auth or flow
 *   ${uuid()} ${now()} ${timestamp()} ${randomEmail()}
 * Write $${ for a literal "${".
 */

export type FileSource = { kind: 'file'; path: string; pointer?: string };

export type SecretSource =
  | { kind: 'env'; name: string }
  | FileSource
  | { kind: 'totp'; secret: { kind: 'env'; name: string } | FileSource };

export type TemplateFn = 'uuid' | 'now' | 'timestamp' | 'randomEmail';

export type Placeholder =
  | { type: 'secret'; source: SecretSource; raw: string }
  | { type: 'vars'; name: string; raw: string }
  | { type: 'step'; step: string; name: string; raw: string }
  | { type: 'var'; name: string; raw: string }
  | { type: 'fn'; fn: TemplateFn; raw: string };

export type TemplateToken = { type: 'text'; value: string } | Placeholder;

export class TemplateError extends Error {
  readonly index: number;
  constructor(message: string, index: number) {
    super(message);
    this.name = 'TemplateError';
    this.index = index;
  }
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ID = /^[a-z][a-z0-9_-]{0,62}$/;
const FNS: readonly TemplateFn[] = ['uuid', 'now', 'timestamp', 'randomEmail'];

function parseFileSource(spec: string, raw: string, at: number): FileSource {
  const hash = spec.indexOf('#');
  const path = hash === -1 ? spec : spec.slice(0, hash);
  if (!path) throw new TemplateError(`Missing file path in ${raw}`, at);
  if (hash === -1) return { kind: 'file', path };
  const pointer = spec.slice(hash + 1);
  if (pointer !== '' && !pointer.startsWith('/')) {
    throw new TemplateError(`A JSON pointer must start with "/" in ${raw}`, at);
  }
  return { kind: 'file', path, pointer };
}

function parsePlaceholder(body: string, raw: string, at: number): Placeholder {
  const expr = body.trim();
  if (!expr) throw new TemplateError('Empty placeholder', at);
  if (expr.startsWith('env:')) {
    const name = expr.slice(4);
    if (!NAME.test(name)) throw new TemplateError(`Bad environment variable name in ${raw}`, at);
    return { type: 'secret', source: { kind: 'env', name }, raw };
  }
  if (expr.startsWith('file:')) {
    return { type: 'secret', source: parseFileSource(expr.slice(5), raw, at), raw };
  }
  if (expr.startsWith('totp:')) {
    const inner = expr.slice(5);
    if (inner.startsWith('env:') && NAME.test(inner.slice(4))) {
      const secret = { kind: 'env' as const, name: inner.slice(4) };
      return { type: 'secret', source: { kind: 'totp', secret }, raw };
    }
    if (inner.startsWith('file:')) {
      const secret = parseFileSource(inner.slice(5), raw, at);
      return { type: 'secret', source: { kind: 'totp', secret }, raw };
    }
    throw new TemplateError(`totp needs env:NAME or file:path#/pointer in ${raw}`, at);
  }
  if (expr.endsWith('()')) {
    const fn = expr.slice(0, -2) as TemplateFn;
    if (!FNS.includes(fn)) throw new TemplateError(`Unknown function ${fn}() in ${raw}`, at);
    return { type: 'fn', fn, raw };
  }
  const parts = expr.split('.');
  if (parts[0] === 'vars') {
    const name = parts[1] ?? '';
    if (parts.length !== 2 || !NAME.test(name)) {
      throw new TemplateError(`Use the form vars.<name> in ${raw}`, at);
    }
    return { type: 'vars', name, raw };
  }
  if (parts[0] === 'steps') {
    const step = parts[1] ?? '';
    const name = parts[2] ?? '';
    if (parts.length !== 3 || !ID.test(step) || !NAME.test(name)) {
      throw new TemplateError(`Use the form steps.<step id>.<name> in ${raw}`, at);
    }
    return { type: 'step', step, name, raw };
  }
  if (parts.length === 1 && NAME.test(expr)) return { type: 'var', name: expr, raw };
  throw new TemplateError(`Unknown placeholder ${raw}`, at);
}

/** Splits a string into text and placeholders. Throws TemplateError on malformed input. */
export function parseTemplate(input: string): TemplateToken[] {
  const tokens: TemplateToken[] = [];
  let text = '';
  let i = 0;
  while (i < input.length) {
    if (input.startsWith('$${', i)) {
      text += '${';
      i += 3;
      continue;
    }
    if (input.startsWith('${', i)) {
      const end = input.indexOf('}', i + 2);
      if (end === -1) throw new TemplateError('Unclosed placeholder: missing "}"', i);
      if (text) tokens.push({ type: 'text', value: text });
      text = '';
      const raw = input.slice(i, end + 1);
      tokens.push(parsePlaceholder(input.slice(i + 2, end), raw, i));
      i = end + 1;
      continue;
    }
    text += input[i];
    i += 1;
  }
  if (text) tokens.push({ type: 'text', value: text });
  return tokens;
}

/** True when the string contains at least one placeholder (escapes do not count). */
export function hasPlaceholders(input: string): boolean {
  return parseTemplate(input).some((t) => t.type !== 'text');
}

/** Resolves one placeholder to a value. */
export type Resolver = (placeholder: Placeholder) => unknown;

/**
 * Renders a template. A string that is exactly one placeholder keeps the
 * resolved value's type (number, boolean, object); otherwise the parts are
 * joined as text.
 */
export function renderTemplate(input: string, resolve: Resolver): unknown {
  const tokens = parseTemplate(input);
  const only = tokens[0];
  if (tokens.length === 1 && only && only.type !== 'text') return resolve(only);
  return tokens
    .map((t) => {
      if (t.type === 'text') return t.value;
      const value = resolve(t);
      if (typeof value === 'object' && value !== null) return JSON.stringify(value);
      return String(value ?? '');
    })
    .join('');
}

/** Renders every string inside a JSON-like value. */
export function renderDeep(value: unknown, resolve: Resolver): unknown {
  if (typeof value === 'string') return renderTemplate(value, resolve);
  if (Array.isArray(value)) return value.map((item) => renderDeep(item, resolve));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renderDeep(item, resolve)]),
    );
  }
  return value;
}

export interface FoundPlaceholder {
  path: (string | number)[];
  placeholder: Placeholder;
}

/**
 * Every placeholder used anywhere inside a JSON-like value, with the path
 * where it appears. Malformed strings are reported through `onError`.
 */
export function collectPlaceholders(
  value: unknown,
  onError?: (path: (string | number)[], error: TemplateError) => void,
  path: (string | number)[] = [],
): FoundPlaceholder[] {
  if (typeof value === 'string') {
    try {
      return parseTemplate(value)
        .filter((t): t is Placeholder => t.type !== 'text')
        .map((placeholder) => ({ path, placeholder }));
    } catch (error) {
      if (error instanceof TemplateError) onError?.(path, error);
      return [];
    }
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => collectPlaceholders(item, onError, [...path, i]));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) =>
      collectPlaceholders(item, onError, [...path, key]),
    );
  }
  return [];
}

/** True for placeholders whose value must never leave the runner. */
export function isSecret(placeholder: Placeholder): boolean {
  return placeholder.type === 'secret';
}
