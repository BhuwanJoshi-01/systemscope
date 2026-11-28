/**
 * Route normalisation: every framework writes route paths differently
 * (`:id`, `{id}`, `<int:id>`, `[id]`…). The scanner, the drift check, live
 * mode and front-end call matching all compare routes in one canonical form:
 *
 *   - every parameter becomes `{}`             /users/:id        -> /users/{}
 *   - catch-alls become `{*}`                  /files/*          -> /files/{*}
 *   - one leading slash, no trailing slash, no doubled slashes, no query string
 *
 * Optional parts expand into several routes: `/users/:id?` is both `/users`
 * and `/users/{}`.
 */

export type RouteDialect =
  | 'auto'
  | 'express'
  | 'express5'
  | 'openapi'
  | 'flask'
  | 'django'
  | 'nextjs'
  | 'sveltekit'
  | 'remix'
  | 'rails'
  | 'laravel';

export interface NormalizedRoute {
  /** The canonical path, for example /users/{}/orders/{*}. */
  path: string;
  /** Parameter names in order; "*" for unnamed catch-alls. */
  params: string[];
  /** True when the route ends in a catch-all. */
  catchAll: boolean;
}

type Converter = (raw: string) => string[];

const NAME = '[A-Za-z_$][\\w$]*';
// A regex constraint such as (\d+), allowing one level of nested parentheses.
const CONSTRAINT = '(?:\\((?:[^()]|\\([^()]*\\))*\\))?';

/** Express 4 / path-to-regexp 0.1–6, Koa, Hono, Fastify, Rails-like `:name` syntax. */
function fromExpress(raw: string): string[] {
  let variants: string[][] = [[]];
  for (const segment of raw.split('/')) {
    const optional = new RegExp(`^:(${NAME})${CONSTRAINT}\\?$`).exec(segment);
    if (optional) {
      variants = variants.flatMap((v) => [v, [...v, `{${optional[1]}}`]]);
      continue;
    }
    const converted = segment
      .replace(new RegExp(`:(${NAME})${CONSTRAINT}[*+]`, 'g'), (_m, name) => `{*${name}}`)
      .replace(new RegExp(`:(${NAME})${CONSTRAINT}`, 'g'), (_m, name) => `{${name}}`)
      .replace(/^\(\.\*\)$/, '{*}')
      .replace(/^\*$/, '{*}');
    variants = variants.map((v) => [...v, converted]);
  }
  return variants.map((v) => v.join('/'));
}

/**
 * Applies `fn` to the inside of every top-level `{…}` group in a segment,
 * respecting nested braces such as `{id:[0-9]{3}}`.
 */
function mapBraces(segment: string, fn: (inner: string) => string): string {
  let out = '';
  let depth = 0;
  let start = -1;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) out += fn(segment.slice(start + 1, i));
    } else if (depth === 0) {
      out += c;
    }
  }
  if (depth > 0) out += segment.slice(start);
  return out;
}

/** The inside of one brace group in OpenAPI-style syntax, as an intermediate. */
function openApiParam(inner: string): string {
  const body = inner.trim();
  if (body === '$') return ''; // Go 1.22: {$} only marks an exact match
  const splat = /^\*{1,2}([A-Za-z_][\w]*)?$/.exec(body);
  if (splat) return `{*${splat[1] ?? ''}}`; // {*rest} {**rest} {*}
  const ellipsis = /^([A-Za-z_][\w]*)\.\.\.$/.exec(body);
  if (ellipsis) return `{*${ellipsis[1]}}`; // Go 1.22 {path...}
  const colon = body.indexOf(':');
  if (colon !== -1) {
    const name = body.slice(0, colon).replace(/\?$/, '');
    return body.slice(colon + 1) === 'path' ? `{*${name}}` : `{${name}}`; // FastAPI {p:path}; constraints
  }
  return `{${body.replace(/\?$/, '')}}`;
}

/** OpenAPI, Spring, FastAPI, ASP.NET, axum, Go 1.22 net/http, gorilla/mux, chi, Laravel. */
function fromOpenApi(raw: string): string[] {
  let variants: string[][] = [[]];
  for (const segment of raw.split('/')) {
    const optional = /^\{([A-Za-z_][\w]*)(?::[^}]*)?\?\}$/.exec(segment);
    if (optional) {
      variants = variants.flatMap((v) => [v, [...v, `{${optional[1]}}`]]);
      continue;
    }
    let converted = mapBraces(segment, openApiParam);
    if (converted === '**')
      converted = '{*}'; // Spring/Ant: any number of segments
    else if (converted === '*') converted = '{}'; // Spring/Ant: one segment
    variants = variants.map((v) => [...v, converted]);
  }
  return variants.map((v) => v.join('/'));
}

/** Flask / Werkzeug: `<id>`, `<int:id>`, `<path:p>` (catch-all). Also Django `path()` routes. */
function fromFlask(raw: string): string[] {
  return [
    raw.replace(/<(?:([A-Za-z_][\w]*):)?([A-Za-z_][\w]*)>/g, (_m, converter, name) =>
      converter === 'path' ? `{*${name}}` : `{${name}}`,
    ),
  ];
}

/** Django: `path('users/<int:pk>/')` like Flask, plus `re_path(r'^users/(?P<pk>\d+)/$')` regexes. */
function fromDjango(raw: string): string[] {
  let path = raw;
  if (path.startsWith('^') || path.endsWith('$') || path.includes('(?P<')) {
    path = path
      .replace(/^\^/, '')
      .replace(/\$$/, '')
      .replace(/\(\?P<([A-Za-z_]\w*)>(?:[^()]|\([^()]*\))*\)/g, (_m, name) => `{${name}}`)
      .replace(/\((?!\?)(?:[^()]|\([^()]*\))*\)/g, '{}')
      .replace(/\\(.)/g, '$1');
  }
  return fromFlask(path);
}

/** Expands segments that may be absent into every combination. */
function expandSegments(segments: (string | { optional: string })[]): string[] {
  let variants: string[][] = [[]];
  for (const segment of segments) {
    if (typeof segment === 'string') variants = variants.map((v) => [...v, segment]);
    else variants = variants.flatMap((v) => [v, [...v, segment.optional]]);
  }
  return variants.map((v) => v.join('/'));
}

/** Next.js app/pages routers and SvelteKit: `[id]`, `[...slug]`, `[[...slug]]`, `(group)`, `@slot`. */
function fromBrackets(raw: string): string[] {
  const segments: (string | { optional: string })[] = [];
  for (const segment of raw.split('/')) {
    if (/^\(.*\)$/.test(segment) || segment.startsWith('@')) continue; // route groups, parallel slots
    const optionalCatchAll = /^\[\[\.\.\.([A-Za-z_][\w]*)(?:=[\w]+)?\]\]$/.exec(segment);
    if (optionalCatchAll) {
      segments.push({ optional: `{*${optionalCatchAll[1]}}` });
      continue;
    }
    const optional = /^\[\[([A-Za-z_][\w]*)(?:=[\w]+)?\]\]$/.exec(segment);
    if (optional) {
      segments.push({ optional: `{${optional[1]}}` });
      continue;
    }
    segments.push(
      segment
        .replace(/\[\.\.\.([A-Za-z_][\w]*)(?:=[\w]+)?\]/g, (_m, name) => `{*${name}}`)
        .replace(/\[([A-Za-z_][\w]*)(?:=[\w]+)?\]/g, (_m, name) => `{${name}}`),
    );
  }
  return expandSegments(segments);
}

/** Remix / React Router file routes: `$id`, `$` (splat), `($lang)` optional, `_layout`, `_index`, `name_`. */
function fromRemix(raw: string): string[] {
  const segments: (string | { optional: string })[] = [];
  for (const segment of raw.split('/')) {
    if (segment.startsWith('_')) continue; // pathless layouts and _index
    const optional =
      /^\(\$([A-Za-z_][\w]*)\)$/.exec(segment) ?? /^\(([^$()][^()]*)\)$/.exec(segment);
    if (optional) {
      segments.push({
        optional: segment.startsWith('($') ? `{${optional[1]}}` : (optional[1] as string),
      });
      continue;
    }
    if (segment === '$') {
      segments.push('{*}');
      continue;
    }
    segments.push(
      segment.replace(/_$/, '').replace(/^\$([A-Za-z_][\w]*)$/, (_m, name) => `{${name}}`),
    );
  }
  return expandSegments(segments);
}

/**
 * Expands optional groups delimited by `open`/`close` (nested allowed) into
 * every combination: `/users{/:id}` -> `/users`, `/users/:id`.
 */
function expandGroups(raw: string, open: string, close: string): string[] {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\') {
      i += 1;
      continue;
    }
    if (c === open) {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === close && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        const before = raw.slice(0, start);
        const inners = expandGroups(raw.slice(start + 1, i), open, close);
        const rests = expandGroups(raw.slice(i + 1), open, close);
        const out: string[] = [];
        for (const rest of rests) {
          out.push(before + rest);
          for (const inner of inners) out.push(before + inner + rest);
        }
        return out;
      }
    }
  }
  return [raw];
}

/** Express 5 / path-to-regexp v8: `:id`, `*name` wildcards and `{…}` optional groups. */
function fromExpress5(raw: string): string[] {
  return expandGroups(raw, '{', '}').map((variant) =>
    variant
      // Escaped literal braces are percent-encoded, because canonical paths use {} for parameters.
      .replace(/\\\{/g, '%7B')
      .replace(/\\\}/g, '%7D')
      .replace(/\*([A-Za-z_$][\w$]*)/g, (_m, name) => `{*${name}}`)
      .replace(/:([A-Za-z_$][\w$]*)/g, (_m, name) => `{${name}}`)
      .replace(/\\(.)/g, '$1'),
  );
}

/** Rails: `:id`, `*path` globs and `(…)` optional groups such as `(.:format)`. */
function fromRails(raw: string): string[] {
  return expandGroups(raw, '(', ')').flatMap((variant) =>
    fromExpress(variant.replace(/\*([A-Za-z_][\w]*)/g, (_m, name) => `{*${name}}`)),
  );
}

const CONVERTERS: Partial<Record<Exclude<RouteDialect, 'auto'>, Converter>> = {
  express: fromExpress,
  express5: fromExpress5,
  rails: fromRails,
  openapi: fromOpenApi,
  laravel: fromOpenApi,
  flask: fromFlask,
  django: fromDjango,
  nextjs: fromBrackets,
  sveltekit: fromBrackets,
  remix: fromRemix,
};

/** Guesses the dialect from the syntax of the path. */
export function detectDialect(raw: string): Exclude<RouteDialect, 'auto'> {
  if (/<[^>]+>/.test(raw)) return 'flask';
  if (/\[[^\]]+\]/.test(raw)) return 'nextjs';
  if (/\{[^}]*:[A-Za-z_$*]/.test(raw) && /\{\/|\{\./.test(raw)) return 'express5';
  if (/\{[^}]+\}/.test(raw)) return 'openapi';
  if (/(^|\/)\$/.test(raw)) return 'remix';
  return 'express';
}

/** Cleans slashes and the query string, and turns {name} / {*name} into {} / {*}. */
export function canonicalPath(intermediate: string): NormalizedRoute {
  let path = intermediate.split(/[?#]/)[0] ?? '';
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/\/{2,}/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  const params: string[] = [];
  let catchAll = false;
  // One pass, so parameter names stay in the order they appear.
  path = path.replace(/\{(\*?)([^{}]*)\}/g, (_m, star: string, name: string) => {
    if (star) {
      params.push(name || '*');
      catchAll = true;
      return '{*}';
    }
    params.push(name);
    return '{}';
  });
  return { path, params, catchAll };
}

/**
 * Normalises a route path. Returns one or more routes (optional parts
 * expand); duplicates are removed.
 */
export function normalizeRoute(raw: string, dialect: RouteDialect = 'auto'): NormalizedRoute[] {
  const chosen = dialect === 'auto' ? detectDialect(raw) : dialect;
  const convert = CONVERTERS[chosen] ?? fromExpress;
  const seen = new Set<string>();
  const routes: NormalizedRoute[] = [];
  for (const intermediate of convert(raw.trim())) {
    const route = canonicalPath(intermediate);
    if (!seen.has(route.path)) {
      seen.add(route.path);
      routes.push(route);
    }
  }
  return routes;
}

/** The first (most complete) canonical form of a path. */
export function canonicalize(raw: string, dialect: RouteDialect = 'auto'): string {
  const routes = normalizeRoute(raw, dialect);
  return (routes[routes.length - 1] ?? { path: '/' }).path;
}

/** Joins a mount prefix and a route path: ('/v1', 'auth/login') -> '/v1/auth/login'. */
export function joinRoute(...parts: string[]): string {
  const joined = parts
    .map((part) => part.trim())
    .filter((part) => part !== '' && part !== '/')
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
  return `/${joined}`;
}

/** A stable key for a route: "GET /users/{}". Used by drift and stats. */
export function routeKey(method: string, canonical: string): string {
  return `${method.toUpperCase()} ${canonical}`;
}
