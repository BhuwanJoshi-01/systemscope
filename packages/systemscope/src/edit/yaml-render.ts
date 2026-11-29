import { parseDocument } from 'yaml';

/**
 * How new values are written into a manifest: the house style `init --scan` and the examples use.
 * Small things stay on one line (`tech: [typescript, express]`, `- { to: api, protocol: http }`),
 * bigger ones open into block style, and nothing is quoted unless it would read back differently.
 */

type Style = 'flow' | 'block' | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isCollection = (value: unknown) => Array.isArray(value) || isRecord(value);
const isEmpty = (value: unknown) =>
  Array.isArray(value) ? value.length === 0 : isRecord(value) && Object.keys(value).length === 0;

/** True when the string reads back as itself without quotes, in a block or flow context. */
export function plainSafe(text: string, flow: boolean): boolean {
  if (text === '' || text !== text.trim() || /[\r\n]/.test(text)) return false;
  const doc = parseDocument(flow ? `k: [${text}]` : `k: ${text}`);
  if (doc.errors.length > 0 || doc.warnings.length > 0) return false;
  const value = doc.toJS() as { k: unknown };
  return flow
    ? Array.isArray(value.k) && value.k.length === 1 && value.k[0] === text
    : value.k === text;
}

/** A map key: plain when it is a simple name, quoted otherwise. */
export function renderKey(key: string): string {
  return /^[A-Za-z_$][\w$./-]*$/.test(key) && plainSafe(key, true) ? key : JSON.stringify(key);
}

/**
 * A scalar: plain when it reads back as itself, double-quoted otherwise. Inside `{ }` and `[ ]` a
 * string with a colon is quoted too, as manifests write evidence and URLs there.
 */
export function renderScalar(value: unknown, flow: boolean): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') {
    return plainSafe(value, flow) && !(flow && value.includes(':')) ? value : JSON.stringify(value);
  }
  return String(value);
}

/** Small enough for one line: scalars, and lists or maps of scalars and lists of scalars. */
export function flat(value: unknown): boolean {
  const simple = (item: unknown) =>
    !isCollection(item) || (Array.isArray(item) && item.every((inner) => !isCollection(inner)));
  if (Array.isArray(value)) return value.every((item) => !isCollection(item));
  if (isRecord(value)) return Object.values(value).every(simple);
  return true;
}

/** A value on one line: `{ method: GET, path: "/users/{id}" }`, `[typescript, express]`. */
export function renderFlow(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(renderFlow).join(', ')}]`;
  if (isRecord(value)) {
    const entries = Object.entries(value).map(
      ([key, item]) => `${renderKey(key)}: ${renderFlow(item)}`,
    );
    return entries.length === 0 ? '{}' : `{ ${entries.join(', ')} }`;
  }
  return renderScalar(value, true);
}

/** Whether a value goes on its key's line or under it, given the style of the entries around it. */
function oneLine(value: unknown, style: Style): boolean {
  if (!isCollection(value) || isEmpty(value)) return true;
  return style === 'flow' || (style === undefined && flat(value));
}

/** The lines of `key: value` at an indent: on one line, or the key with the value under it. */
export function entryLines(
  key: string,
  value: unknown,
  indent: number,
  unit: number,
  style: Style,
): string[] {
  const head = `${' '.repeat(indent)}${renderKey(key)}:`;
  if (oneLine(value, style)) return [`${head} ${renderFlow(value)}`];
  return [head, ...blockLines(value, indent + unit, unit)];
}

/** The lines of a list item at an indent: `- { to: api }`, or a block that starts on the dash. */
export function itemLines(value: unknown, indent: number, unit: number, style: Style): string[] {
  const dash = `${' '.repeat(indent)}- `;
  if (oneLine(value, style)) return [`${dash}${renderFlow(value)}`];
  const [first = '', ...rest] = blockLines(value, indent + 2, unit);
  return [`${dash}${first.slice(indent + 2)}`, ...rest];
}

/** The lines of a map or list in block style at an indent. */
export function blockLines(value: unknown, indent: number, unit: number): string[] {
  if (Array.isArray(value))
    return value.flatMap((item) => itemLines(item, indent, unit, undefined));
  if (isRecord(value)) {
    return Object.entries(value).flatMap(([key, item]) =>
      entryLines(key, item, indent, unit, undefined),
    );
  }
  return [`${' '.repeat(indent)}${renderScalar(value, false)}`];
}

/** The file's indent step: how far the first nested entry sits from the key above it. */
export function indentUnit(source: string): number {
  let opener: number | undefined;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (opener !== undefined && indent > opener) return indent - opener;
    opener = line.trimEnd().endsWith(':') ? indent : undefined;
  }
  return 2;
}
