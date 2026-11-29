import { posix } from 'node:path';
import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import type { Detector, ScannedFile } from './scan.ts';

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options']);
/** What `Route::resource('photos', …)` makes; an API resource has no create or edit. */
const RESOURCE: [string, string, string][] = [
  ['index', 'GET', ''],
  ['create', 'GET', '/create'],
  ['store', 'POST', ''],
  ['show', 'GET', '/{x}'],
  ['edit', 'GET', '/{x}/edit'],
  ['update', 'PUT', '/{x}'],
  ['update', 'PATCH', '/{x}'],
  ['destroy', 'DELETE', '/{x}'],
];

/** PHP source with comments blanked out, keeping every offset and line break. */
export function neutralizePhp(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    const next = text.charAt(i + 1);
    if ((char === '/' && next === '/') || (char === '#' && next !== '[')) {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (char === '"' || char === "'") {
      const end = quoteEnd(text, i);
      out += text.slice(i, end + 1);
      i = end + 1;
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

function quoteEnd(text: string, start: number): number {
  const quote = text.charAt(start);
  let i = start + 1;
  while (i < text.length && text.charAt(i) !== quote) i += text.charAt(i) === '\\' ? 2 : 1;
  return i;
}

function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = quoteEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

function split(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = quoteEnd(text, i);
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

/** A PHP string literal's text: `'/users'`, `"/users"`. */
function phpString(expr: string | undefined): string | undefined {
  const match = /^(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\$]|\\.)*)")$/.exec((expr ?? '').trim());
  return match ? (match[1] ?? match[2]) : undefined;
}

/** An array of strings: `['index', 'show']`, `array('index')`. */
function phpStrings(expr: string | undefined): string[] | undefined {
  const match = /^(?:\[([\s\S]*)\]|array\s*\(([\s\S]*)\))$/.exec((expr ?? '').trim());
  if (!match)
    return expr === undefined ? undefined : [phpString(expr)].filter((s): s is string => !!s);
  return split(match[1] ?? match[2] ?? '')
    .map(phpString)
    .filter((s): s is string => s !== undefined);
}

/** `photos` → `photo`: Laravel names a resource's parameter after its singular. */
function singular(name: string): string {
  if (/ies$/.test(name)) return `${name.slice(0, -3)}y`;
  if (/(ss|us)$/.test(name)) return name;
  if (/(ches|shes|xes|ses)$/.test(name)) return name.slice(0, -2);
  return name.replace(/s$/, '').replace(/-/g, '_');
}

interface Call {
  name: string;
  args: string;
  start: number;
}

/**
 * Reads the routes of one Laravel routes file, at a prefix: `Route::` chains, groups with their
 * closures or files, resources, and the files it requires.
 */
export function laravelRoutes(
  path: string,
  raw: string,
  prefix: string,
  files: ReadonlyMap<string, string>,
  seen: ReadonlySet<string> = new Set(),
  /** Every routes file read on the way, filled in for the caller. */
  visited?: Set<string>,
): ScanRoute[] {
  visited?.add(path);
  const text = neutralizePhp(raw);
  const found: ScanRoute[] = [];
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = (index: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const emit = (method: string, full: string, index: number) => {
    // `{month?}` is optional: the route answers with it and without it.
    let variants = [''];
    for (const segment of full.split('/').filter(Boolean)) {
      const optional = /^\{(\w+)\?\}$/.exec(segment);
      variants = optional
        ? variants.flatMap((v) => [v, `${v}/{${optional[1]}}`])
        : variants.map((v) => `${v}/${segment}`);
    }
    for (const variant of variants) {
      const shown = variant || '/';
      found.push({
        method,
        path: shown,
        canonical: canonicalize(shown, 'laravel'),
        framework: 'laravel',
        evidence: `${path}:${lineOf(index)}`,
        confidence: 'confirmed',
      });
    }
  };
  /** The file `__DIR__.'/auth.php'` or `base_path('routes/admin.php')` names. */
  const fileOf = (expr: string): string | undefined => {
    const dir = /__DIR__\s*\.\s*(['"])([^'"]+)\1/.exec(expr)?.[2];
    if (dir) return posix.normalize(posix.join(posix.dirname(path), dir));
    const base = /base_path\s*\(\s*(['"])([^'"]+)\1\s*\)/.exec(expr)?.[2];
    if (base) {
      const root = path.replace(/(?:^|\/)(?:routes|bootstrap|app\/Providers)\/.*$/, '');
      return posix.normalize(root ? posix.join(root, base) : base);
    }
    return undefined;
  };
  const include = (file: string | undefined, at: string) => {
    if (!file || seen.has(file)) return;
    const content = files.get(file);
    if (content !== undefined) {
      found.push(...laravelRoutes(file, content, at, files, new Set(seen).add(path), visited));
    }
  };

  const walk = (start: number, end: number, base: string) => {
    let at = start;
    while (at < end) {
      const route = text.indexOf('Route::', at);
      const required = /\brequire(?:_once)?\s*\(?\s*__DIR__\s*\.\s*(['"])([^'"]+)\1/g;
      required.lastIndex = at;
      const require = required.exec(text);
      if (require && require.index < end && (route === -1 || require.index < route)) {
        include(posix.normalize(posix.join(posix.dirname(path), require[2] ?? '')), base);
        at = require.index + require[0].length;
        continue;
      }
      if (route === -1 || route >= end) return;
      // The chain: Route::prefix('x')->middleware('y')->group(…), Route::get(…)->name(…).
      const calls: Call[] = [];
      let index = route + 'Route::'.length;
      for (;;) {
        const name = /^\s*([A-Za-z_]\w*)\s*\(/.exec(text.slice(index, index + 80));
        if (!name?.[1]) break;
        const open = index + name[0].length - 1;
        const close = closing(text, open);
        calls.push({ name: name[1], args: text.slice(open + 1, close), start: index });
        index = close + 1;
        const arrow = /^\s*->/.exec(text.slice(index, index + 400));
        if (!arrow) break;
        index += arrow[0].length;
      }
      at = index;
      const named = (call: string) => calls.find((c) => c.name === call);
      let here = base;
      for (const call of calls) {
        if (call.name === 'prefix') here = joinRoute(here, phpString(split(call.args)[0]) ?? '');
      }
      const action = calls.find((c) =>
        [
          ...VERBS,
          'any',
          'match',
          'view',
          'redirect',
          'permanentRedirect',
          'group',
          'resource',
          'apiResource',
          'resources',
          'apiResources',
        ].includes(c.name),
      );
      if (!action) continue;
      const args = split(action.args);
      if (VERBS.has(action.name) || action.name === 'any') {
        const uri = phpString(args[0]);
        if (uri !== undefined)
          emit(
            action.name === 'any' ? 'ALL' : action.name.toUpperCase(),
            joinRoute(here, uri),
            route,
          );
      } else if (action.name === 'match') {
        const uri = phpString(args[1]);
        for (const method of phpStrings(args[0]) ?? []) {
          if (uri !== undefined) emit(method.toUpperCase(), joinRoute(here, uri), route);
        }
      } else if (action.name === 'view') {
        const uri = phpString(args[0]);
        if (uri !== undefined) emit('GET', joinRoute(here, uri), route);
      } else if (action.name === 'redirect' || action.name === 'permanentRedirect') {
        const uri = phpString(args[0]);
        if (uri !== undefined) emit('ALL', joinRoute(here, uri), route);
      } else if (action.name === 'group') {
        // Route::group(['prefix' => 'admin'], function () {…}) or ->group(function () {…}).
        const options = args.length > 1 ? args[0] : undefined;
        const optionPrefix = options
          ? /['"]prefix['"]\s*=>\s*(['"])([^'"]*)\1/.exec(options)?.[2]
          : undefined;
        const inner = joinRoute(here, optionPrefix ?? '');
        const body = args.at(-1) ?? '';
        const closure =
          /^(?:static\s+)?(?:function\s*\([^)]*\)\s*(?:use\s*\([^)]*\)\s*)?\{|fn\s*\([^)]*\)\s*=>)/.exec(
            body,
          );
        if (closure) {
          const bodyStart = text.indexOf(body, action.start) + closure[0].length - 1;
          walk(bodyStart, closing(text, bodyStart), inner);
        } else include(fileOf(body), inner);
      } else {
        // resource('photos', …), apiResource('photos.comments', …), resources([…]).
        const api = action.name.startsWith('api');
        const many = action.name.endsWith('s');
        const names = many
          ? [...(args[0] ?? '').matchAll(/(['"])([^'"]+)\1\s*=>/g)].map((m) => m[2] ?? '')
          : [phpString(args[0]) ?? ''];
        const only = phpStrings(named('only')?.args);
        const except = phpStrings(named('except')?.args) ?? [];
        for (const name of names.filter(Boolean)) {
          // `photos.comments` nests: /photos/{photo}/comments/{comment}.
          const parts = name.split('.');
          const last = parts.pop() ?? '';
          const parent = parts.map((p) => `${p}/{${singular(p)}}`).join('/');
          const resource = joinRoute(here, parent, last);
          for (const [action, method, suffix] of RESOURCE) {
            if (api && (action === 'create' || action === 'edit')) continue;
            if (only && !only.includes(action)) continue;
            if (except.includes(action)) continue;
            emit(method, resource + suffix.replace('{x}', `{${singular(last)}}`), route);
          }
        }
      }
    }
  };
  walk(0, text.length, prefix);
  return found;
}

/** Finds Laravel routes: web routes, API routes under their prefix, and the files they include. */
export class LaravelRoutesDetector implements Detector {
  readonly #files = new Map<string, string>();
  readonly #apps = new Set<string>();

  wants(path: string, language: Language | undefined): boolean {
    if (isTestPath(path)) return false;
    if (posix.basename(path) === 'artisan') return true;
    return (
      language?.id === 'php' &&
      (/(?:^|\/)routes\/[\w/-]+\.php$/.test(path) ||
        /(?:^|\/)bootstrap\/app\.php$/.test(path) ||
        /(?:^|\/)app\/Providers\/RouteServiceProvider\.php$/.test(path))
    );
  }

  file({ path, text }: ScannedFile): void {
    if (posix.basename(path) === 'artisan') {
      this.#apps.add(posix.dirname(path) === '.' ? '' : posix.dirname(path));
      return;
    }
    this.#files.set(path, text);
  }

  routes(): ScanRoute[] {
    const found: ScanRoute[] = [];
    for (const app of this.#apps) {
      const at = (rest: string) => (app ? `${app}/${rest}` : rest);
      const bootstrap = neutralizePhp(this.#files.get(at('bootstrap/app.php')) ?? '');
      const provider = neutralizePhp(
        this.#files.get(at('app/Providers/RouteServiceProvider.php')) ?? '',
      );
      // Laravel 11: withRouting(api: …, apiPrefix: 'api/v1', health: '/up'); before it, the provider's prefix.
      const apiPrefix =
        /\bapiPrefix\s*:\s*(['"])([^'"]*)\1/.exec(bootstrap)?.[2] ??
        /prefix\s*\(\s*(['"])([^'"]*)\1\s*\)[^;]*base_path\s*\(\s*['"]routes\/api\.php['"]/.exec(
          provider,
        )?.[2] ??
        'api';
      const health = /\bhealth\s*:\s*(['"])([^'"]+)\1/.exec(bootstrap);
      if (health?.[2]) {
        const line = bootstrap.slice(0, health.index).split('\n').length;
        found.push({
          method: 'GET',
          path: joinRoute(health[2]),
          canonical: canonicalize(joinRoute(health[2]), 'laravel'),
          framework: 'laravel',
          evidence: `${at('bootstrap/app.php')}:${line}`,
          confidence: 'confirmed',
        });
      }
      // Routes the app loads itself, in withRouting(using: …) or the provider's routes(…): its
      // `->group(base_path('routes/x.php'))` calls bring in each file at its prefix.
      const visited = new Set<string>();
      for (const entry of [at('bootstrap/app.php'), at('app/Providers/RouteServiceProvider.php')]) {
        const raw = this.#files.get(entry);
        if (raw === undefined || (entry.endsWith('app.php') && !/\busing\s*:/.test(bootstrap)))
          continue;
        const loaded = laravelRoutes(entry, raw, '', this.#files, new Set(), visited);
        found.push(...loaded.filter((route) => !route.evidence.startsWith(`${entry}:`)));
      }
      for (const [name, prefix] of [
        ['web', ''],
        ['api', apiPrefix],
      ] as const) {
        const file = at(`routes/${name}.php`);
        const text = this.#files.get(file);
        if (text !== undefined && !visited.has(file)) {
          found.push(...laravelRoutes(file, text, joinRoute(prefix), this.#files));
        }
      }
    }
    return found.sort(
      (a, b) =>
        a.canonical.localeCompare(b.canonical) ||
        a.method.localeCompare(b.method) ||
        a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
    );
  }
}
