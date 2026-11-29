import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { statementsOf } from './routes-rails.ts';
import type { Detector, ScannedFile } from './scan.ts';

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']);

/** What `resources "/users", UserController` makes, by action, and without the id: singletons. */
const ACTIONS: [string, string, string, string][] = [
  // action, method, path with an id, path of a singleton
  ['index', 'GET', '', ''],
  ['edit', 'GET', '/:id/edit', '/edit'],
  ['new', 'GET', '/new', '/new'],
  ['show', 'GET', '/:id', ''],
  ['create', 'POST', '', ''],
  ['update', 'PATCH', '/:id', ''],
  ['update', 'PUT', '/:id', ''],
  ['delete', 'DELETE', '/:id', ''],
];

/** A block of the router: the path its routes sit under, and whether it can hold routes. */
interface Frame {
  prefix: string;
  /** `pipeline … do`: plugs, never routes. */
  quiet?: boolean;
}

/** Splits arguments at top-level commas. */
function args(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = '';
    } else if (char === '"') quote = char;
    else if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = text.slice(from).trim();
  if (last) parts.push(last);
  return parts;
}

/** A plain string: `"/users"`. Anything built at runtime is not one. */
const string = (expr: string | undefined) => /^"([^"#]*)"$/.exec((expr ?? '').trim())?.[1];

/** A keyword option: `only: [:index, :show]`, `as: :admin`. */
function option(parts: readonly string[], name: string): string | undefined {
  for (const part of parts) {
    const match = new RegExp(`^${name}:\\s*([\\s\\S]+)$`).exec(part);
    if (match) return match[1]?.trim();
  }
  return undefined;
}

/** `[:index, :show]` as words. */
function atoms(expr: string | undefined): string[] | undefined {
  if (expr === undefined) return undefined;
  const list = /^\[([\s\S]*)\]$/.exec(expr.trim());
  return (list ? args(list[1] ?? '') : [expr]).map((atom) => atom.replace(/^:/, '').trim());
}

/** `UserController` → `user`, for the `:user_id` of nested resources. */
function resourceName(controller: string | undefined, path: string): string {
  const fromController = /(\w+?)Controller$/.exec((controller ?? '').split('.').pop() ?? '')?.[1];
  if (fromController) return fromController.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const last = path.split('/').filter(Boolean).pop() ?? 'item';
  return last.replace(/ies$/, 'y').replace(/s$/, '');
}

/**
 * Reads Phoenix routes from a router: verbs, `live`, `forward`, `scope` with its path (nested,
 * and as `path:`), and `resources` with `only`, `except`, `singleton` and nesting. Pipelines hold
 * plugs, not routes. A path built at runtime is not guessed.
 */
export function phoenixRoutes(file: string, text: string): ScanRoute[] {
  const found: ScanRoute[] = [];
  const emit = (method: string, path: string, line: number) => {
    const shown = path.replace(/:([A-Za-z_]\w*)/g, '{$1}').replace(/\*([A-Za-z_]\w*)/g, '{*$1}');
    found.push({
      method,
      path: shown,
      // Phoenix paths read as Rails's do: `:id`, and `*glob` for the rest of the path.
      canonical: canonicalize(path, 'rails'),
      framework: 'phoenix',
      evidence: `${file}:${line}`,
      confidence: 'confirmed',
    });
  };
  const stack: Frame[] = [{ prefix: '' }];
  for (const statement of statementsOf(file, text)) {
    const frame = stack.at(-1) ?? { prefix: '' };
    if (/^end\b/.test(statement.text)) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const match = /^([a-z_]+)\b\s*\(?\s*([\s\S]*?)\s*\)?\s*(\bdo)?\s*$/.exec(statement.text);
    const keyword = match?.[1];
    const opens = Boolean(match?.[3]);
    if (!match || !keyword) {
      if (/\bdo\s*$/.test(statement.text)) stack.push(frame);
      continue;
    }
    const parts = args(match[2] ?? '');
    if (keyword === 'pipeline') {
      if (opens) stack.push({ ...frame, quiet: true });
      continue;
    }
    if (keyword === 'scope') {
      const path = string(parts[0]) ?? string(option(parts, 'path'));
      if (opens)
        stack.push({ prefix: path === undefined ? frame.prefix : joinRoute(frame.prefix, path) });
      continue;
    }
    if (frame.quiet) {
      if (opens) stack.push(frame);
      continue;
    }
    if (VERBS.has(keyword) || keyword === 'live') {
      const path = string(parts[0]);
      if (path !== undefined) {
        emit(
          keyword === 'live' ? 'GET' : keyword.toUpperCase(),
          joinRoute(frame.prefix, path),
          statement.line,
        );
      }
      if (opens) stack.push(frame);
      continue;
    }
    if (keyword === 'forward') {
      const path = string(parts[0]);
      if (path !== undefined) emit('ALL', joinRoute(frame.prefix, path), statement.line);
      continue;
    }
    if (keyword === 'resources') {
      const path = string(parts[0]);
      if (path === undefined) {
        if (opens) stack.push(frame);
        continue;
      }
      const base = joinRoute(frame.prefix, path);
      const singleton = option(parts, 'singleton') === 'true';
      const only = atoms(option(parts, 'only'));
      const except = atoms(option(parts, 'except')) ?? [];
      const seen = new Set<string>();
      for (const [action, method, withId, alone] of ACTIONS) {
        if (singleton && action === 'index') continue;
        if ((only && !only.includes(action)) || except.includes(action)) continue;
        const route = `${method} ${base}${singleton ? alone : withId}`;
        if (seen.has(route)) continue;
        seen.add(route);
        emit(method, `${base}${singleton ? alone : withId}`, statement.line);
      }
      if (opens) {
        const name = resourceName(parts[1], path);
        stack.push({ prefix: singleton ? base : `${base}/:${name}_id` });
      }
      continue;
    }
    // if, unless, case and anything else that opens a block adds no path.
    if (opens) stack.push(frame);
  }
  return found;
}

/** A Phoenix router: a file named router.ex that uses the router. */
const ROUTER = /(?:^|\/)router\.ex$/;

/** Finds Phoenix routes in each app's router. */
export class PhoenixRoutesDetector implements Detector {
  readonly #found: ScanRoute[] = [];

  wants(path: string, _language: Language | undefined): boolean {
    return !isTestPath(path) && ROUTER.test(path);
  }

  file({ path, text }: ScannedFile): void {
    if (!/\buse\s+(?:Phoenix\.Router\b|[\w.]+,\s*:router\b)/.test(text)) return;
    this.#found.push(...phoenixRoutes(path, text));
  }

  routes(): ScanRoute[] {
    return [...this.#found].sort(
      (a, b) =>
        a.canonical.localeCompare(b.canonical) ||
        a.method.localeCompare(b.method) ||
        a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
    );
  }
}
