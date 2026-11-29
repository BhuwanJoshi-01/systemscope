import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { neutralizeJvm } from './routes-jvm.ts';
import type { Detector, ScannedFile } from './scan.ts';

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

/** What a block of Ktor's routing DSL holds. */
type Item =
  | { kind: 'verb'; method: string; path: string; at: number }
  | { kind: 'route'; path: string; items: Item[] }
  | { kind: 'block'; items: Item[] }
  | { kind: 'use'; name: string };

/** A Kotlin file's routing: its `routing { }` blocks and its `fun Route.name()` functions. */
interface KtorFile {
  path: string;
  lines: number[];
  roots: Item[][];
  functions: Map<string, Item[]>;
}

/** Where a string literal that starts at `at` ends: plain, escaped, and `"""raw"""` alike. */
function skipString(src: string, at: number): number {
  if (src.startsWith('"""', at)) {
    const end = src.indexOf('"""', at + 3);
    return end === -1 ? src.length : end + 3;
  }
  for (let i = at + 1; i < src.length; i++) {
    if (src[i] === '\\') i += 1;
    else if (src[i] === '"' || src[i] === '\n') return i + 1;
  }
  return src.length;
}

const ROUTE =
  /^(route|get|post|put|patch|delete|head|options)\s*\(\s*"([^"]*)"\s*(?:,[^(){}"]*)?\)\s*\{/;
const BARE_VERB = /^(get|post|put|patch|delete|head|options)\s*(?:\(\s*\))?\s*\{/;
const USE = /^([a-z]\w*)\s*\(\s*\)/;

/** Reads the block that starts after its `{` at `at`, to its matching `}`. */
function readBlock(src: string, at: number, depth = 0): { items: Item[]; end: number } {
  const items: Item[] = [];
  let i = at;
  while (i < src.length) {
    const char = src[i] as string;
    if (char === '"') {
      i = skipString(src, i);
      continue;
    }
    if (char === '}') return { items, end: i + 1 };
    if (char === '{') {
      // A block of its own: a lambda, `authenticate { }`… it keeps the path around it.
      const inner = readBlock(src, i + 1, depth + 1);
      if (depth < 64) items.push({ kind: 'block', items: inner.items });
      i = inner.end;
      continue;
    }
    const startsWord = /[a-z]/.test(char) && (i === 0 || !/[\w.]/.test(src[i - 1] as string));
    if (startsWord) {
      const rest = src.slice(i, i + 400);
      const route = ROUTE.exec(rest);
      if (route?.[1]) {
        const inner = readBlock(src, i + route[0].length, depth + 1);
        if (route[1] === 'route')
          items.push({ kind: 'route', path: route[2] ?? '', items: inner.items });
        else
          items.push({ kind: 'verb', method: route[1].toUpperCase(), path: route[2] ?? '', at: i });
        i = inner.end;
        continue;
      }
      const bare = BARE_VERB.exec(rest);
      if (bare?.[1] && VERBS.has(bare[1])) {
        const inner = readBlock(src, i + bare[0].length, depth + 1);
        items.push({ kind: 'verb', method: bare[1].toUpperCase(), path: '', at: i });
        i = inner.end;
        continue;
      }
      const use = USE.exec(rest);
      if (use?.[1]) {
        items.push({ kind: 'use', name: use[1] });
        i += use[0].length;
        continue;
      }
    }
    i += 1;
  }
  return { items, end: src.length };
}

/** Finds a file's `routing { }` blocks and `fun Route.name(…) { }` functions. */
export function summarizeKtor(path: string, raw: string): KtorFile {
  const src = neutralizeJvm(raw);
  const lines = [0];
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) === 10) lines.push(i + 1);
  const roots: Item[][] = [];
  const functions = new Map<string, Item[]>();
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '"') {
      i = skipString(src, i) - 1;
      continue;
    }
    if (i > 0 && /[\w.]/.test(src[i - 1] as string)) continue;
    const rest = src.slice(i, i + 300);
    const routing = /^routing\s*\{/.exec(rest);
    if (routing) {
      const block = readBlock(src, i + routing[0].length);
      roots.push(block.items);
      i = block.end - 1;
      continue;
    }
    const fn = /^fun\s+Route\.([a-z]\w*)\s*\([^)]*\)\s*(?::\s*\w+\s*)?\{/.exec(rest);
    if (fn?.[1]) {
      const block = readBlock(src, i + fn[0].length);
      functions.set(fn[1], block.items);
      i = block.end - 1;
    }
  }
  return { path, lines, roots, functions };
}

/** Ktor's parameters as the manifest writes them: `{id?}` is `{id}`, a tailcard `{*rest}`. */
export function displayKtorPath(path: string): string {
  return (path || '/')
    .replace(/\{\.\.\.\}/g, '{*rest}')
    .replace(/\{(\w+)\.\.\.\}/g, '{*$1}')
    .replace(/\{(\w+)\?\}/g, '{$1}');
}

/** Every file's routes, through `route(…)` blocks and calls to route functions in any file. */
export function resolveKtorRoutes(files: readonly KtorFile[]): ScanRoute[] {
  const functions = new Map<string, { file: KtorFile; items: Item[] }>();
  for (const file of files) {
    for (const [name, items] of file.functions) functions.set(name, { file, items });
  }
  const found: ScanRoute[] = [];
  const reached = new Set<string>();
  const walk = (
    items: readonly Item[],
    prefix: string,
    file: KtorFile,
    seen: ReadonlySet<string>,
    note?: string,
  ) => {
    for (const item of items) {
      if (item.kind === 'verb') {
        const full = joinRoute(prefix, item.path);
        const shown = displayKtorPath(full);
        let line = 1;
        while (line < file.lines.length && (file.lines[line] as number) <= item.at) line += 1;
        found.push({
          method: item.method,
          path: shown,
          canonical: canonicalize(shown, 'openapi'),
          framework: 'ktor',
          evidence: `${file.path}:${line}`,
          confidence: note ? 'inferred' : 'confirmed',
          ...(note ? { note } : {}),
        });
      } else if (item.kind === 'route') {
        walk(item.items, joinRoute(prefix, item.path), file, seen, note);
      } else if (item.kind === 'block') {
        walk(item.items, prefix, file, seen, note);
      } else {
        const called = functions.get(item.name);
        if (!called || seen.has(item.name)) continue;
        reached.add(item.name);
        walk(called.items, prefix, called.file, new Set(seen).add(item.name), note);
      }
    }
  };
  for (const file of files) for (const root of file.roots) walk(root, '', file, new Set());
  // Route functions nothing calls from routing: their routes, without a prefix, as a guess.
  for (const [name, { file, items }] of functions) {
    if (reached.has(name)) continue;
    walk(
      items,
      '',
      file,
      new Set([name]),
      'Its route function is not called from routing anywhere the scan could follow.',
    );
  }
  const unique = new Map(
    found.map((route) => [`${route.method} ${route.canonical} ${route.evidence}`, route]),
  );
  return [...unique.values()].sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) ||
      a.method.localeCompare(b.method) ||
      a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
  );
}

/** Finds Ktor routes in Kotlin files that use its routing DSL. */
export class KtorRoutesDetector implements Detector {
  readonly #files: KtorFile[] = [];

  wants(path: string, _language: Language | undefined): boolean {
    return /\.kts?$/.test(path) && !isTestPath(path);
  }

  file({ path, text }: ScannedFile): void {
    if (!/\brouting\s*\{|\bfun\s+Route\./.test(text)) return;
    this.#files.push(summarizeKtor(path, text));
  }

  routes(): ScanRoute[] {
    return resolveKtorRoutes(this.#files);
  }
}
