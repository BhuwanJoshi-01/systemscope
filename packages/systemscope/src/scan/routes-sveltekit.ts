import type { ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import {
  baseSegments,
  exportedHandlers,
  fileRoutes,
  ProjectRoots,
  sortRoutes,
} from './routes-files.ts';
import type { Detector, ScannedFile } from './scan.ts';

/** The handlers a `+server.ts` exports; `fallback` answers every method the others do not. */
const HANDLERS: Record<string, string> = {
  GET: 'GET',
  HEAD: 'HEAD',
  POST: 'POST',
  PUT: 'PUT',
  DELETE: 'DELETE',
  PATCH: 'PATCH',
  OPTIONS: 'OPTIONS',
  fallback: 'ALL',
};

const SERVER_ROUTE = /^(.*?)(?:^|\/)src\/routes\/(?:(.*)\/)?\+server\.[jt]s$/;

/**
 * Finds SvelteKit API endpoints: `src/routes/**\/+server.ts`, by the handlers each exports.
 * `[id]`, `[id=matcher]`, `[...rest]` and `[[optional]]` folders are parameters; `(group)`
 * folders are not part of the path; `kit.paths.base` goes in front.
 */
export class SvelteKitRoutesDetector implements Detector {
  readonly #roots = new ProjectRoots(/(?:^|\/)svelte\.config\.[cm]?[jt]s$/, ['@sveltejs/kit']);
  readonly #endpoints: { path: string; handlers: { method: string; line: number }[] }[] = [];

  wants(path: string, language: Language | undefined): boolean {
    if (isTestPath(path)) return false;
    if (this.#roots.wants(path)) return true;
    const code = language?.id === 'typescript' || language?.id === 'javascript';
    return code && SERVER_ROUTE.test(path);
  }

  file({ path, text }: ScannedFile): void {
    if (this.#roots.file(path, text)) return;
    this.#endpoints.push({ path, handlers: exportedHandlers(text, HANDLERS) });
  }

  routes(): ScanRoute[] {
    const found: ScanRoute[] = [];
    for (const endpoint of this.#endpoints) {
      const match = SERVER_ROUTE.exec(endpoint.path);
      const root = match?.[1] ?? '';
      if (!this.#roots.has(root)) continue;
      const config = this.#roots.config(root) ?? '';
      const base = /\bpaths\s*:\s*\{[^}]*\bbase\s*:\s*(['"`])(\/[^'"`]*)\1/.exec(config)?.[2];
      const segments = [...baseSegments(base), ...(match?.[2] ?? '').split('/').filter(Boolean)];
      for (const { method, line } of endpoint.handlers) {
        const at = `${endpoint.path}:${line}`;
        found.push(...fileRoutes(segments, method, at, 'sveltekit', 'sveltekit'));
      }
    }
    return sortRoutes(found);
  }
}
