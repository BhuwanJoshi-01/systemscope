import type { ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { defaultExportLine, fileRoutes, ProjectRoots, sortRoutes } from './routes-files.ts';
import type { Detector, ScannedFile } from './scan.ts';

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

/** Nitro's server routes: `server/api/**` under `/api`, `server/routes/**` at the root. */
const SERVER_ROUTE = /^(.*?)(?:^|\/)server\/(api|routes)\/(.+)\.[cm]?[jt]s$/;

/**
 * Finds Nuxt server routes. A file's name is its path, and a method suffix
 * (`users.get.ts`) limits it to that method; without one it answers every method.
 * `index` is the folder's own path; `[id]` and `[...slug]` are parameters.
 */
export class NuxtRoutesDetector implements Detector {
  readonly #roots = new ProjectRoots(/(?:^|\/)nuxt\.config\.[cm]?[jt]s$/, ['nuxt']);
  readonly #files: { path: string; line: number }[] = [];

  wants(path: string, language: Language | undefined): boolean {
    if (isTestPath(path)) return false;
    if (this.#roots.wants(path)) return true;
    const code = language?.id === 'typescript' || language?.id === 'javascript';
    return code && SERVER_ROUTE.test(path);
  }

  file({ path, text }: ScannedFile): void {
    if (this.#roots.file(path, text)) return;
    this.#files.push({ path, line: defaultExportLine(text) });
  }

  routes(): ScanRoute[] {
    const found: ScanRoute[] = [];
    for (const { path, line } of this.#files) {
      const match = SERVER_ROUTE.exec(path);
      const root = match?.[1] ?? '';
      if (!this.#roots.has(root)) continue;
      const segments = (match?.[3] ?? '').split('/');
      const last = segments.pop() ?? '';
      // users.get → users, answering GET; index → the folder itself.
      const parts = last.split('.');
      const suffix = parts.length > 1 ? parts.at(-1)?.toLowerCase() : undefined;
      const method = suffix && METHODS.has(suffix) ? suffix.toUpperCase() : 'ALL';
      const name = method === 'ALL' ? last : parts.slice(0, -1).join('.');
      if (name !== 'index') segments.push(name);
      if (match?.[2] === 'api') segments.unshift('api');
      found.push(...fileRoutes(segments, method, `${path}:${line}`, 'nuxt', 'nextjs'));
    }
    return sortRoutes(found);
  }
}
