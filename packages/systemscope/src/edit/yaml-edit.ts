import { applyOps, EditError, type EditOp, type ManifestPath } from '@systemscope/spec';
import {
  Composer,
  CST,
  type Document,
  isAlias,
  isCollection,
  isScalar,
  type Node,
  Parser,
  parseDocument,
  type Scalar,
} from 'yaml';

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
  const doc = parseDocument(source, { uniqueKeys: true });
  return doc.errors.length > 0 ? undefined : doc.toJS();
}

function sameValue(a: unknown, b: unknown): boolean {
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

  let result = '';
  if (edit.op === 'set' && isScalar(target) && isScalarValue(edit.value)) {
    result = setScalar(parsed, nodes, edit.value);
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
