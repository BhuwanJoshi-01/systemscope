import { applyOps, EditError, type EditOp, type ManifestPath } from '@systemscope/spec';
import {
  Composer,
  CST,
  type Document,
  isAlias,
  isCollection,
  isMap,
  isScalar,
  isSeq,
  type Node,
  Parser,
  parseDocument,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml';
import {
  entryLines,
  indentUnit,
  itemLines,
  plainSafe,
  renderFlow,
  renderKey,
  renderScalar,
} from './yaml-render.ts';

/** A YAML file parsed so that its text can be changed piece by piece. */
interface Parsed {
  source: string;
  tokens: CST.Token[];
  doc: Document.Parsed;
}

function parse(source: string): Parsed {
  const tokens = [...new Parser().parse(source)];
  const docs = [...new Composer({ keepSourceTokens: true }).compose(tokens)];
  const doc = docs[0];
  if (!doc) throw new Error('The file is empty.');
  if (docs.length > 1) throw new Error('The file holds more than one YAML document.');
  if (doc.errors.length > 0)
    throw new Error(`The file is not valid YAML: ${doc.errors[0]?.message}`);
  return { source, tokens, doc };
}

/** The plain value of a YAML text, or undefined when it does not parse. */
function readBack(source: string): unknown {
  try {
    const doc = parseDocument(source, { uniqueKeys: true });
    return doc.errors.length > 0 ? undefined : doc.toJS();
  } catch {
    // An alias whose anchor is gone, for one, only fails when the value is built.
    return undefined;
  }
}

/** True when two plain values hold the same data, whatever the order of their keys. */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/** Keys in order, so two maps with the same entries compare equal. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sorted(item)]),
    );
  }
  return value;
}

const shown = (path: ManifestPath) => path.map(String).join('.');

/**
 * The nodes along a path, from the document's top down to the one at the path (or as far as the
 * path exists). An alias on the way is refused: changing it would change every place it is used.
 */
function walk(doc: Document.Parsed, path: ManifestPath): (Node | undefined)[] {
  const nodes: (Node | undefined)[] = [doc.contents ?? undefined];
  let here: unknown = doc.contents;
  for (const step of path) {
    if (isAlias(here)) {
      throw new EditError(
        `${shown(path)} is written with an alias (*${here.source}). Change it by hand, so every place that uses it changes on purpose.`,
        path,
      );
    }
    here = isCollection(here) ? here.get(step, true) : undefined;
    nodes.push(here as Node | undefined);
    if (here === undefined) break;
  }
  if (isAlias(here)) {
    throw new EditError(
      `${shown(path)} is written with an alias (*${here.source}). Change it by hand, so every place that uses it changes on purpose.`,
      path,
    );
  }
  return nodes;
}

/** True when a scalar sits inside `{ }` or `[ ]`, where commas and brackets need quotes. */
function inFlow(nodes: readonly (Node | undefined)[]): boolean {
  return nodes.slice(0, -1).some((node) => isCollection(node) && node.flow === true);
}

function isScalarValue(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

/** How a scalar is written: its YAML type and its text, keeping the old quoting when it can. */
function scalarStyle(
  value: string | number | boolean | null,
  old: Scalar,
  flow: boolean,
): { type: Scalar.Type; text: string } {
  if (typeof value !== 'string') {
    return { type: 'PLAIN', text: value === null ? 'null' : String(value) };
  }
  if (old.type === 'QUOTE_DOUBLE' || old.type === 'QUOTE_SINGLE') {
    // Single quotes cannot hold a line break; double quotes can hold anything.
    return { type: /[\r\n]/.test(value) ? 'QUOTE_DOUBLE' : old.type, text: value };
  }
  return { type: plainSafe(value, flow) ? 'PLAIN' : 'QUOTE_DOUBLE', text: value };
}

/** Changes a scalar in place: its quotes, its comment and every other byte of the file stay. */
function setScalar(parsed: Parsed, nodes: (Node | undefined)[], value: unknown): string {
  const node = nodes.at(-1) as Scalar;
  if (!isScalarValue(value) || !node.srcToken) return '';
  if (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED') return '';
  const { type, text } = scalarStyle(value, node, inFlow(nodes));
  CST.setScalarValue(node.srcToken, text, { type, inFlow: inFlow(nodes) });
  return parsed.tokens.map((token) => CST.stringify(token)).join('');
}

const lineBreak = (source: string) => (source.includes('\r\n') ? '\r\n' : '\n');

/** How far into its line an offset is. */
const columnAt = (source: string, offset: number) =>
  offset - (source.lastIndexOf('\n', offset - 1) + 1);

/** Where the line after a node starts: at its end when the node took its own line break. */
function nextLineStart(source: string, end: number): number {
  if (end > 0 && source[end - 1] === '\n') return end;
  const newline = source.indexOf('\n', end);
  return newline === -1 ? source.length : newline + 1;
}

const splice = (source: string, start: number, end: number, text: string) =>
  source.slice(0, start) + text + source.slice(end);

/** Whole lines put in at a line start, with the file's line breaks. A missing final one stays missing. */
function insertLines(source: string, at: number, lines: string[]): string {
  const nl = lineBreak(source);
  if (at === source.length && source !== '' && !source.endsWith('\n')) {
    return source + nl + lines.join(nl);
  }
  return splice(source, at, at, lines.map((line) => line + nl).join(''));
}

const rangeOf = (node: unknown) => (node as Node).range as [number, number, number];

/** The shape of a value, so a new one follows siblings like it: a list of maps follows lists of maps. */
function shapeOf(value: unknown): string {
  if (isCollection(value)) {
    if (isMap(value)) return 'map';
    return value.items.every((item) => isScalar(item)) ? 'scalars' : 'list';
  }
  if (Array.isArray(value)) {
    return value.every((item) => item === null || typeof item !== 'object') ? 'scalars' : 'list';
  }
  return value !== null && typeof value === 'object' ? 'map' : 'scalar';
}

/** Whether the siblings shaped like a new value are mostly written on one line or in blocks. */
function siblingStyle(collection: YAMLMap | YAMLSeq, like: unknown): 'flow' | 'block' | undefined {
  const shape = shapeOf(like);
  let flow = 0;
  let block = 0;
  for (const item of collection.items) {
    const value = isMap(collection) ? (item as YAMLMap['items'][number]).value : item;
    if (isCollection(value) && shapeOf(value) === shape) {
      if (value.flow) flow++;
      else block++;
    }
  }
  return flow > block ? 'flow' : block > flow ? 'block' : undefined;
}

/** The key that holds a node in a block map, if one does. */
function keyOf(owner: Node | undefined, node: Node): Node | undefined {
  if (!isMap(owner) || owner.flow) return undefined;
  return owner.items.find((pair) => pair.value === node)?.key as Node | undefined;
}

/** Replaces an empty `{}` or `[]` that a block map holds with block lines under its key. */
function openUp(
  source: string,
  empty: Node,
  key: Node,
  lines: (indent: number) => string[],
): string {
  const nl = lineBreak(source);
  const indent = columnAt(source, rangeOf(key)[0]) + indentUnit(source);
  const colon = source.indexOf(':', rangeOf(key)[1]);
  return splice(source, colon + 1, rangeOf(empty)[1], nl + lines(indent).join(nl));
}

/** Adds a key to the map that holds the path's last step. */
function addKey(source: string, nodes: (Node | undefined)[], key: string, value: unknown): string {
  const parent = nodes.at(-2);
  if (!isMap(parent)) return '';
  const unit = indentUnit(source);
  const last = parent.items.at(-1);
  if (parent.flow) {
    const entry = `${renderKey(key)}: ${renderFlow(value)}`;
    if (last) {
      const end = rangeOf(last.value ?? last.key)[1];
      return splice(source, end, end, `, ${entry}`);
    }
    const holder = keyOf(nodes.at(-3), parent);
    if (holder)
      return openUp(source, parent, holder, (indent) =>
        entryLines(key, value, indent, unit, undefined),
      );
    return splice(source, rangeOf(parent)[0], rangeOf(parent)[1], `{ ${entry} }`);
  }
  if (!last) return '';
  const indent = columnAt(source, rangeOf(parent.items[0]?.key)[0]);
  const at = nextLineStart(source, rangeOf(last.value ?? last.key)[2]);
  return insertLines(source, at, entryLines(key, value, indent, unit, siblingStyle(parent, value)));
}

/** Adds an item at the end of a list. */
function appendItem(source: string, nodes: (Node | undefined)[], value: unknown): string {
  const list = nodes.at(-1);
  if (!isSeq(list)) return '';
  const unit = indentUnit(source);
  const last = list.items.at(-1);
  if (list.flow) {
    if (last) {
      const end = rangeOf(last)[1];
      return splice(source, end, end, `, ${renderFlow(value)}`);
    }
    const holder = keyOf(nodes.at(-2), list);
    if (holder)
      return openUp(source, list, holder, (indent) => itemLines(value, indent, unit, undefined));
    return splice(source, rangeOf(list)[0], rangeOf(list)[1], `[${renderFlow(value)}]`);
  }
  if (!last) return '';
  const indent = columnAt(source, rangeOf(list)[0]);
  const at = nextLineStart(source, rangeOf(last)[2]);
  return insertLines(source, at, itemLines(value, indent, unit, siblingStyle(list, value)));
}

/** Gives a value to a key that has none yet: `owner:` becomes `owner: team-a`. */
function fillEmpty(source: string, nodes: (Node | undefined)[], value: unknown): string {
  const empty = nodes.at(-1);
  if (!isScalar(empty) || empty.value !== null || rangeOf(empty)[0] !== rangeOf(empty)[1])
    return '';
  const key = keyOf(nodes.at(-2), empty);
  if (!key) return '';
  const unit = indentUnit(source);
  const indent = columnAt(source, rangeOf(key)[0]);
  const [first = '', ...rest] = entryLines('k', value, indent, unit, undefined);
  const nl = lineBreak(source);
  const at = rangeOf(empty)[0];
  // `k:` stands in for the key: only what follows the colon is new.
  const tail = first.slice(first.indexOf(':') + 1);
  return splice(source, at, at, [tail, ...rest].join(nl));
}

/** Where a node's text ends: after its last character that is not white space. */
function contentEnd(source: string, node: Node): number {
  const [start, end] = rangeOf(node);
  let at = end;
  while (at > start && /\s/.test(source[at - 1] ?? '')) at--;
  return at;
}

/** The end of the line an offset is on, before its line break. */
function lineEnd(source: string, offset: number): number {
  const newline = source.indexOf('\n', offset);
  if (newline === -1) return source.length;
  return source[newline - 1] === '\r' ? newline - 1 : newline;
}

const lineStart = (source: string, offset: number) => source.lastIndexOf('\n', offset - 1) + 1;

/** Where the text after a key's colon starts. */
const afterColon = (source: string, key: Node) => source.indexOf(':', rangeOf(key)[1]) + 1;

/** Where a block list item's dash is. */
const dashOf = (source: string, item: Node) => source.lastIndexOf('-', rangeOf(item)[0]);

const isBlockScalar = (node: Node) =>
  isScalar(node) && (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED');

/** Replaces a value with any other: a collection, or a collection with a scalar. */
function replaceValue(source: string, nodes: (Node | undefined)[], value: unknown): string {
  const target = nodes.at(-1) as Node;
  const holder = nodes.at(-2);
  if (inFlow(nodes)) {
    return splice(source, rangeOf(target)[0], rangeOf(target)[1], renderFlow(value));
  }
  const unit = indentUnit(source);
  const nl = lineBreak(source);
  const style = isCollection(target) ? (target.flow ? 'flow' : 'block') : undefined;
  const end = lineEnd(source, contentEnd(source, target));
  const key = keyOf(holder, target);
  if (key) {
    const [first = '', ...rest] = entryLines(
      'k',
      value,
      columnAt(source, rangeOf(key)[0]),
      unit,
      style,
    );
    // `k:` stands in for the key: only what follows the colon is new.
    const tail = first.slice(first.indexOf(':') + 1);
    return splice(source, afterColon(source, key), end, [tail, ...rest].join(nl));
  }
  if (isSeq(holder) && !holder.flow) {
    const dash = dashOf(source, target);
    const [first = '', ...rest] = itemLines(value, columnAt(source, dash), unit, style);
    return splice(source, dash, end, [first.trimStart(), ...rest].join(nl));
  }
  return '';
}

/** Writes a block scalar (`|`) again, so a long text keeps its lines. */
function setBlockScalar(source: string, nodes: (Node | undefined)[], value: unknown): string {
  const target = nodes.at(-1) as Node;
  const key = keyOf(nodes.at(-2), target);
  // A first line that starts with a space would need an indent indicator: quoted is safer.
  if (typeof value !== 'string' || !key || /^[ \t]/.test(value)) return '';
  const nl = lineBreak(source);
  const indent = ' '.repeat(columnAt(source, rangeOf(key)[0]) + indentUnit(source));
  const body = value.replace(/\n+$/, '');
  const breaks = value.length - body.length;
  const chomp = breaks === 0 ? '-' : breaks === 1 ? '' : '+';
  const lines = body.split('\n').map((line) => (line === '' ? '' : indent + line));
  const extra = Array.from({ length: Math.max(0, breaks - 1) }, () => '');
  const end = lineEnd(source, contentEnd(source, target));
  return splice(
    source,
    afterColon(source, key),
    end,
    ` |${chomp}${nl}${[...lines, ...extra].join(nl)}`,
  );
}

/** Removes a key from its map, or an item from its list. */
function removeEntry(source: string, nodes: (Node | undefined)[]): string {
  const target = nodes.at(-1);
  const parent = nodes.at(-2);
  if (target === undefined || !isCollection(parent)) return '';
  const pairs = isMap(parent) ? parent.items : undefined;
  const index = pairs
    ? pairs.findIndex((pair) => pair.value === target)
    : (parent.items as unknown[]).indexOf(target);
  if (index === -1) return '';
  const empty = isMap(parent) ? '{}' : '[]';
  const startOf = (i: number) => rangeOf(pairs ? pairs[i]?.key : parent.items[i])[0];
  const endOf = (i: number) =>
    rangeOf(pairs ? (pairs[i]?.value ?? pairs[i]?.key) : parent.items[i])[1];

  if (parent.flow) {
    if (parent.items.length === 1)
      return splice(source, rangeOf(parent)[0], rangeOf(parent)[1], empty);
    // The entry and one comma go: the one before it, or for the first entry the one after it.
    return index > 0
      ? splice(source, endOf(index - 1), endOf(index), '')
      : splice(source, startOf(0), startOf(1), '');
  }
  if (parent.items.length === 1) {
    // The last entry: the map or list stays, empty, where it was.
    const holder = nodes.at(-3);
    const end = lineEnd(source, contentEnd(source, parent));
    const key = keyOf(holder, parent);
    if (key) return splice(source, afterColon(source, key), end, ` ${empty}`);
    if (isSeq(holder) && !holder.flow) return splice(source, rangeOf(parent)[0], end, empty);
    return '';
  }
  const start = pairs ? startOf(index) : dashOf(source, target);
  const from = lineStart(source, start);
  let to = nextLineStart(source, rangeOf(target)[2]);
  if (source.slice(from, start).trim() === '') {
    // The last line of a file with no final line break: the break before it goes instead.
    if (to === source.length && !source.endsWith('\n')) {
      const before = from - lineBreak(source).length;
      return before >= 0 ? source.slice(0, before) : '';
    }
    return splice(source, from, to, '');
  }
  // The first entry of a list item shares the dash's line: the next entry moves up to the dash.
  if (pairs && index === 0) {
    to = startOf(1);
    return splice(source, start, to, '');
  }
  return '';
}

/**
 * Applies one edit to the text of one YAML file and returns the new text. Only the lines the edit
 * is about change: comments, quotes, blank lines, line endings and key order stay as they were.
 * The result is read back before it is returned: if it does not hold exactly the edited value,
 * this throws rather than return a file that says something else.
 */
export function editYaml(source: string, edit: EditOp): string {
  const parsed = parse(source);
  const before = parsed.doc.toJS();
  const expected = applyOps(before, [edit]);
  const nodes = walk(parsed.doc, edit.path);
  const target = nodes.length === edit.path.length + 1 ? nodes.at(-1) : undefined;

  const key = edit.path.at(-1);
  const scalarEdit = edit.op === 'set' && isScalar(target) && isScalarValue(edit.value);
  let result = '';
  if (edit.op === 'remove') {
    result = removeEntry(source, nodes);
  } else if (edit.op === 'append') {
    if (target !== undefined) result = appendItem(source, nodes, edit.value);
    else if (typeof key === 'string') result = addKey(source, nodes, key, [edit.value]);
  } else if (target === undefined) {
    if (typeof key === 'string') result = addKey(source, nodes, key, edit.value);
  } else if (
    isScalar(target) &&
    target.value === null &&
    rangeOf(target)[0] === rangeOf(target)[1]
  ) {
    result = fillEmpty(source, nodes, edit.value);
  } else if (scalarEdit && isBlockScalar(target)) {
    result = setBlockScalar(source, nodes, edit.value) || replaceValue(source, nodes, edit.value);
  } else if (scalarEdit) {
    result = setScalar(parsed, nodes, edit.value);
  } else {
    result = replaceValue(source, nodes, edit.value);
  }
  if (result === '') {
    throw new EditError(
      `${shown(edit.path)}: this kind of change cannot be written yet.`,
      edit.path,
    );
  }
  if (!sameValue(readBack(result), expected)) {
    throw new Error(
      `${shown(edit.path)}: the change could not be written without changing something else.`,
    );
  }
  return result;
}
