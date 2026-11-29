import { posix } from 'node:path';
import { normalizeRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import type { Detector, ScannedFile } from './scan.ts';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];
const METHOD = METHODS.join('|');

/** App Router handlers (`app/**\/route.ts`) and Pages Router API routes (`pages/api/**`). */
const APP_ROUTE = /^(.*?)(?:^|\/)(?:src\/)?app\/(?:(.*)\/)?route\.[cm]?[jt]sx?$/;
const PAGES_API = /^(.*?)(?:^|\/)(?:src\/)?pages\/(api\/.+)\.[cm]?[jt]sx?$/;
const NEXT_CONFIG = /(?:^|\/)next\.config\.[cm]?[jt]s$/;

/** The HTTP methods a route handler file exports, with the line of each. */
export function exportedMethods(text: string): { method: string; line: number }[] {
  const found = new Map<string, number>();
  const lineAt = (index: number) => text.slice(0, index).split('\n').length;
  const add = (method: string, index: number) => {
    if (METHODS.includes(method) && !found.has(method)) found.set(method, lineAt(index));
  };
  // export async function GET(), export const POST = …
  for (const match of text.matchAll(
    new RegExp(
      `^[ \\t]*export\\s+(?:async\\s+)?(?:function\\s*\\*?|const|let|var)\\s+(${METHOD})\\b`,
      'gm',
    ),
  )) {
    add(match[1] ?? '', match.index);
  }
  // export const { GET, POST } = handlers (NextAuth), export { handler as GET, POST } (from …)
  for (const match of text.matchAll(/^[ \t]*export\s+(?:const|let|var)?\s*\{([^}]*)\}/gm)) {
    for (const item of (match[1] ?? '').split(',')) {
      // `handler as GET`, `handlers: { GET`: the name it is exported as comes last.
      const name = /(\w+)\s*$/.exec(item)?.[1];
      if (name) add(name, match.index);
    }
  }
  return [...found].map(([method, line]) => ({ method, line })).sort((a, b) => a.line - b.line);
}

/** A file path's segments as a URL path: `[id]` is `{id}`, `[...rest]` and `[[...rest]]` are `{*rest}`. */
function displayPath(segments: readonly string[]): string {
  const shown = segments
    .filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'))
    .map((s) =>
      s
        .replace(/^\[\[\.\.\.(\w+)\]\]$/, '{*$1}')
        .replace(/^\[\.\.\.(\w+)\]$/, '{*$1}')
        .replace(/^\[\[(\w+)\]\]$/, '{$1}')
        .replace(/\[(\w+)\]/g, '{$1}'),
    );
  return `/${shown.join('/')}`;
}

/**
 * Finds Next.js API routes from the files themselves: App Router handlers, whose exported
 * functions name their methods, and Pages Router API routes, which answer every method.
 * Only inside a Next.js project: a folder with `next.config.*` or a package.json that needs `next`.
 */
export class NextRoutesDetector implements Detector {
  readonly #roots = new Set<string>();
  readonly #basePaths = new Map<string, string>();
  readonly #handlers: { path: string; methods: { method: string; line: number }[] }[] = [];
  readonly #pages: { path: string; line: number }[] = [];

  wants(path: string, language: Language | undefined): boolean {
    if (isTestPath(path)) return false;
    if (NEXT_CONFIG.test(path) || posix.basename(path) === 'package.json') return true;
    const code = language?.id === 'typescript' || language?.id === 'javascript';
    return code && (APP_ROUTE.test(path) || PAGES_API.test(path));
  }

  file({ path, text }: ScannedFile): void {
    const dir = posix.dirname(path);
    if (NEXT_CONFIG.test(path)) {
      this.#roots.add(dir);
      const basePath = /\bbasePath\s*:\s*(['"`])(\/[^'"`]*)\1/.exec(text)?.[2];
      if (basePath) this.#basePaths.set(dir, basePath);
    } else if (posix.basename(path) === 'package.json') {
      try {
        const json = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
        if (json.dependencies?.next || json.devDependencies?.next) this.#roots.add(dir);
      } catch {
        // Not JSON: nothing to learn.
      }
    } else if (APP_ROUTE.test(path)) {
      this.#handlers.push({ path, methods: exportedMethods(text) });
    } else {
      // The handler is the default export.
      const at = /^[ \t]*(?:export\s+default\b|module\.exports\s*=)/m.exec(text)?.index;
      const line = at === undefined ? 1 : text.slice(0, at).split('\n').length;
      this.#pages.push({ path, line });
    }
  }

  routes(): ScanRoute[] {
    const found: ScanRoute[] = [];
    const rootOf = (prefix: string) => (prefix === '' ? '.' : prefix);
    const emit = (root: string, segments: string[], method: string, evidence: string) => {
      const base = this.#basePaths.get(root);
      const all = base ? [...base.split('/').filter(Boolean), ...segments] : segments;
      const raw = `/${all.join('/')}`;
      const variants = normalizeRoute(raw, 'nextjs');
      for (const [index, variant] of variants.entries()) {
        // An optional catch-all `[[...slug]]` also answers without it: two routes.
        const shown = displayPath(variants.length > 1 && index === 0 ? all.slice(0, -1) : all);
        found.push({
          method,
          path: shown,
          canonical: variant.path,
          framework: 'nextjs',
          evidence,
          confidence: 'confirmed',
        });
      }
    };
    for (const handler of this.#handlers) {
      const match = APP_ROUTE.exec(handler.path);
      const root = rootOf(match?.[1] ?? '');
      if (!this.#roots.has(root)) continue;
      const segments = (match?.[2] ?? '').split('/').filter(Boolean);
      // A folder starting with `_` is private: nothing in it is a route.
      if (segments.some((s) => s.startsWith('_'))) continue;
      for (const { method, line } of handler.methods) {
        emit(root, segments, method, `${handler.path}:${line}`);
      }
    }
    for (const { path: page, line } of this.#pages) {
      const match = PAGES_API.exec(page);
      const root = rootOf(match?.[1] ?? '');
      if (!this.#roots.has(root)) continue;
      const segments = (match?.[2] ?? '').split('/');
      if (segments.at(-1) === 'index') segments.pop();
      emit(root, segments, 'ALL', `${page}:${line}`);
    }
    return found.sort(
      (a, b) =>
        a.canonical.localeCompare(b.canonical) ||
        a.method.localeCompare(b.method) ||
        a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
    );
  }
}
