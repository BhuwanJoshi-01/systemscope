import { posix } from 'node:path';
import { normalizeRoute, type RouteDialect, type ScanRoute } from '@systemscope/spec';

/**
 * The folders that are projects of one framework: a folder with its config file, or with a
 * package.json that needs one of its packages. File-based routes count only inside them, so a
 * stray `routes/` folder elsewhere is never taken for one.
 */
export class ProjectRoots {
  readonly #config: RegExp;
  readonly #packages: readonly string[];
  readonly #roots = new Set<string>();
  readonly #configs = new Map<string, string>();

  constructor(config: RegExp, packages: readonly string[]) {
    this.#config = config;
    this.#packages = packages;
  }

  /** Whether this file can say a folder is a project. */
  wants(path: string): boolean {
    return this.#config.test(path) || posix.basename(path) === 'package.json';
  }

  /** Reads a config file or package.json; false for any other file. */
  file(path: string, text: string): boolean {
    const dir = posix.dirname(path);
    if (this.#config.test(path)) {
      this.#roots.add(dir);
      this.#configs.set(dir, text);
      return true;
    }
    if (posix.basename(path) !== 'package.json') return false;
    try {
      const json = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
      const needs = (name: string) => json.dependencies?.[name] || json.devDependencies?.[name];
      if (this.#packages.some(needs)) this.#roots.add(dir);
    } catch {
      // Not JSON: nothing to learn.
    }
    return true;
  }

  /** Whether the folder before a routes folder is a project: `` stands for the scan's root. */
  has(prefix: string): boolean {
    return this.#roots.has(prefix === '' ? '.' : prefix);
  }

  /** The project's config file, to read options such as a base path from. */
  config(prefix: string): string | undefined {
    return this.#configs.get(prefix === '' ? '.' : prefix);
  }
}

/** The methods a file exports as handlers (`export async function GET`), with each one's line. */
export function exportedHandlers(
  text: string,
  names: Readonly<Record<string, string>>,
): { method: string; line: number }[] {
  const found = new Map<string, number>();
  const lineAt = (index: number) => text.slice(0, index).split('\n').length;
  const add = (name: string, index: number) => {
    const method = names[name];
    if (method && !found.has(method)) found.set(method, lineAt(index));
  };
  const list = Object.keys(names).join('|');
  // export async function GET(), export const POST = …
  for (const match of text.matchAll(
    new RegExp(
      `^[ \\t]*export\\s+(?:async\\s+)?(?:function\\s*\\*?|const|let|var)\\s+(${list})\\b`,
      'gm',
    ),
  )) {
    add(match[1] ?? '', match.index);
  }
  // export const { GET, POST } = handlers, export { handler as GET, POST } (from …)
  for (const match of text.matchAll(/^[ \t]*export\s+(?:const|let|var)?\s*\{([^}]*)\}/gm)) {
    for (const item of (match[1] ?? '').split(',')) {
      // `handler as GET`, `handlers: { GET`: the name it is exported as comes last.
      const name = /(\w+)\s*$/.exec(item)?.[1];
      if (name) add(name, match.index);
    }
  }
  return [...found].map(([method, line]) => ({ method, line })).sort((a, b) => a.line - b.line);
}

/** The line of a file's default export, or 1. */
export function defaultExportLine(text: string): number {
  const at = /^[ \t]*(?:export\s+default\b|module\.exports\s*=)/m.exec(text)?.index;
  return at === undefined ? 1 : text.slice(0, at).split('\n').length;
}

const OPTIONAL = /^\[\[(\.\.\.)?(\w+)(?:=\w+)?\]\]$/;

/**
 * Folder names as URL paths, one per way the optional ones can be left out: `[[lang]]/about`
 * answers `/about` and `/{lang}/about`. Groups `(admin)` and slots `@modal` take no part.
 */
export function folderPaths(segments: readonly string[]): string[][] {
  let paths: string[][] = [[]];
  for (const segment of segments) {
    if (/^\(.*\)$/.test(segment) || segment.startsWith('@')) continue;
    const optional = OPTIONAL.exec(segment);
    const required = optional ? `[${optional[1] ?? ''}${optional[2]}]` : segment;
    paths = optional
      ? paths.flatMap((path) => [path, [...path, required]])
      : paths.map((path) => [...path, required]);
  }
  return paths;
}

/** `[id]` and `[id=integer]` as `{id}`, `[...rest]` as `{*rest}`. */
function shown(segment: string): string {
  return segment
    .replace(/^\[\.\.\.(\w+)(?:=\w+)?\]$/, '{*$1}')
    .replace(/\[(\w+)(?:=\w+)?\]/g, '{$1}');
}

/** One route for each way a file's path can be written, sorted later with all the others. */
export function fileRoutes(
  segments: readonly string[],
  method: string,
  evidence: string,
  framework: string,
  dialect: RouteDialect,
): ScanRoute[] {
  return folderPaths(segments).map((parts) => {
    const raw = `/${parts.join('/')}`;
    return {
      method,
      path: `/${parts.map(shown).join('/')}`,
      canonical: normalizeRoute(raw, dialect)[0]?.path ?? raw,
      framework,
      evidence,
      confidence: 'confirmed',
    };
  });
}

/** Routes in the order every detector gives them: by path, then method, then where. */
export function sortRoutes(routes: ScanRoute[]): ScanRoute[] {
  return routes.sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) ||
      a.method.localeCompare(b.method) ||
      a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
  );
}

/** A base path as a list of folders: `/shop` is `shop`. */
export function baseSegments(base: string | undefined): string[] {
  return (base ?? '').split('/').filter(Boolean);
}
