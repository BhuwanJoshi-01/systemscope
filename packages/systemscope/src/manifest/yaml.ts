import { type Diagnostic, diagnostic, type ManifestPath } from '@systemscope/spec';
import { type Document, isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';

/** A parsed YAML file that can map manifest paths back to line and column. */
export interface YamlFile {
  /** Absolute path of the file. */
  path: string;
  source: string;
  doc: Document.Parsed;
  lineCounter: LineCounter;
  /** The plain JavaScript value, or undefined when the file has syntax errors. */
  value: unknown;
  /** Syntax and duplicate-key problems. */
  diagnostics: Diagnostic[];
}

export interface Position {
  line: number;
  column: number;
}

/** Syntax errors shown per file; the rest are summarised in one line. */
export const MAX_SYNTAX_ERRORS = 3;

/** Parses YAML text. Never throws: problems become diagnostics. */
export function parseYaml(path: string, source: string): YamlFile {
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, { lineCounter, prettyErrors: false, uniqueKeys: true });
  const diagnostics: Diagnostic[] = [];
  // One YAML mistake often produces a cascade of follow-on errors. Show the
  // first error of each line, at most MAX_SYNTAX_ERRORS of them.
  const seenLines = new Set<number>();
  let hidden = 0;
  for (const error of doc.errors) {
    const { line, col } = lineCounter.linePos(error.pos[0]);
    const duplicate = error.code === 'DUPLICATE_KEY';
    if (!duplicate && seenLines.has(line)) continue;
    if (!duplicate && seenLines.size >= MAX_SYNTAX_ERRORS) {
      hidden += 1;
      continue;
    }
    if (!duplicate) seenLines.add(line);
    const message = error.message.split('\n')[0] ?? error.message;
    diagnostics.push({
      ...diagnostic(
        duplicate ? 'SS105' : 'SS100',
        [],
        duplicate
          ? message.replace(/^Map keys must be unique/, 'This key appears twice in the same map')
          : message,
        {
          hint: duplicate
            ? 'Keep one of the two keys.'
            : 'Check indentation, colons and quotes on this line. Inside { … }, quote values that contain { } : , or #.',
        },
      ),
      file: path,
      line,
      column: col,
    });
  }
  if (hidden > 0) {
    diagnostics.push({
      ...diagnostic('SS100', [], `${hidden} more YAML errors are hidden.`, {
        severity: 'info',
        hint: 'They usually disappear once the first error is fixed.',
      }),
      file: path,
    });
  }
  let value: unknown;
  if (diagnostics.length === 0) {
    try {
      value = doc.toJS({ maxAliasCount: 100 });
    } catch (error) {
      // Anchors used over and over again build a value far bigger than the file: the YAML
      // library stops, and so does loading, with a problem to fix rather than a crash.
      const bomb = /alias count/i.test((error as Error).message);
      diagnostics.push({
        ...diagnostic(
          'SS100',
          [],
          bomb
            ? 'This YAML uses its anchors (*name) so often that it would expand to a huge value.'
            : `This YAML could not be read: ${(error as Error).message}`,
          { hint: 'Repeat the values instead, or use each anchor only a few times.' },
        ),
        file: path,
      });
    }
  }
  return { path, source, doc, lineCounter, value, diagnostics };
}

function keyOf(node: unknown): unknown {
  return isScalar(node) ? node.value : node;
}

/**
 * Finds where a manifest path is written in the file. Walks as deep as the
 * path exists; for a missing key it returns the position of its parent.
 * With `key: true` the position of the last key itself is returned, which is
 * where an "unknown key" problem belongs.
 */
export function locate(
  file: YamlFile,
  path: ManifestPath,
  options: { key?: boolean } = {},
): Position | undefined {
  let node: unknown = file.doc.contents;
  let range: readonly number[] | null | undefined = (node as { range?: number[] } | null)?.range;
  for (let i = 0; i < path.length; i++) {
    const segment = path[i];
    if (isMap(node)) {
      const pair = node.items.find((item) => String(keyOf(item.key)) === String(segment));
      if (!pair) break;
      const keyRange = (pair.key as { range?: number[] } | null)?.range;
      if (i === path.length - 1 && options.key) {
        range = keyRange ?? range;
        break;
      }
      node = pair.value;
      range = (pair.value as { range?: number[] } | null)?.range ?? keyRange ?? range;
    } else if (isSeq(node) && typeof segment === 'number') {
      const item = node.items[segment];
      if (item === undefined) break;
      node = item;
      range = (item as { range?: number[] } | null)?.range ?? range;
    } else {
      break;
    }
  }
  if (!range) return undefined;
  const { line, col } = file.lineCounter.linePos(range[0] ?? 0);
  return { line, column: col };
}

/** Diagnostics whose position belongs to the key rather than the value. */
const KEY_CODES = new Set(['SS101', 'SS112', 'SS113']);

/** Adds file, line and column to a diagnostic, using its path inside this file. */
export function attachPosition(
  d: Diagnostic,
  file: YamlFile,
  pathInFile: ManifestPath = d.path,
): Diagnostic {
  const position = locate(file, pathInFile, { key: KEY_CODES.has(d.code) });
  return { ...d, file: file.path, ...(position ?? {}) };
}
