import type { ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import {
  baseSegments,
  defaultExportLine,
  exportedHandlers,
  fileRoutes,
  ProjectRoots,
  sortRoutes,
} from './routes-files.ts';
import type { Detector, ScannedFile } from './scan.ts';

const METHODS: Record<string, string> = {
  GET: 'GET',
  HEAD: 'HEAD',
  POST: 'POST',
  PUT: 'PUT',
  DELETE: 'DELETE',
  PATCH: 'PATCH',
  OPTIONS: 'OPTIONS',
};

/** App Router handlers (`app/**\/route.ts`) and Pages Router API routes (`pages/api/**`). */
const APP_ROUTE = /^(.*?)(?:^|\/)(?:src\/)?app\/(?:(.*)\/)?route\.[cm]?[jt]sx?$/;
const PAGES_API = /^(.*?)(?:^|\/)(?:src\/)?pages\/(api\/.+)\.[cm]?[jt]sx?$/;

/** The HTTP methods a route handler file exports, with the line of each. */
export function exportedMethods(text: string): { method: string; line: number }[] {
  return exportedHandlers(text, METHODS);
}

/**
 * Finds Next.js API routes from the files themselves: App Router handlers, whose exported
 * functions name their methods, and Pages Router API routes, which answer every method.
 * Only inside a Next.js project: a folder with `next.config.*` or a package.json that needs `next`.
 */
export class NextRoutesDetector implements Detector {
  readonly #roots = new ProjectRoots(/(?:^|\/)next\.config\.[cm]?[jt]s$/, ['next']);
  readonly #handlers: { path: string; methods: { method: string; line: number }[] }[] = [];
  readonly #pages: { path: string; line: number }[] = [];

  wants(path: string, language: Language | undefined): boolean {
    if (isTestPath(path)) return false;
    if (this.#roots.wants(path)) return true;
    const code = language?.id === 'typescript' || language?.id === 'javascript';
    return code && (APP_ROUTE.test(path) || PAGES_API.test(path));
  }

  file({ path, text }: ScannedFile): void {
    if (this.#roots.file(path, text)) return;
    if (APP_ROUTE.test(path)) this.#handlers.push({ path, methods: exportedMethods(text) });
    else this.#pages.push({ path, line: defaultExportLine(text) });
  }

  routes(): ScanRoute[] {
    const found: ScanRoute[] = [];
    const base = (root: string) =>
      baseSegments(
        /\bbasePath\s*:\s*(['"`])(\/[^'"`]*)\1/.exec(this.#roots.config(root) ?? '')?.[2],
      );
    for (const handler of this.#handlers) {
      const match = APP_ROUTE.exec(handler.path);
      const root = match?.[1] ?? '';
      if (!this.#roots.has(root)) continue;
      const segments = (match?.[2] ?? '').split('/').filter(Boolean);
      // A folder starting with `_` is private: nothing in it is a route.
      if (segments.some((s) => s.startsWith('_'))) continue;
      for (const { method, line } of handler.methods) {
        const at = `${handler.path}:${line}`;
        found.push(...fileRoutes([...base(root), ...segments], method, at, 'nextjs', 'nextjs'));
      }
    }
    for (const { path, line } of this.#pages) {
      const match = PAGES_API.exec(path);
      const root = match?.[1] ?? '';
      if (!this.#roots.has(root)) continue;
      const segments = (match?.[2] ?? '').split('/');
      if (segments.at(-1) === 'index') segments.pop();
      const at = `${path}:${line}`;
      found.push(...fileRoutes([...base(root), ...segments], 'ALL', at, 'nextjs', 'nextjs'));
    }
    return sortRoutes(found);
  }
}
