import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { ORPHAN } from './routes-js.ts';
import type { Detector, ScannedFile } from './scan.ts';

type Framework = 'axum' | 'actix';
const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace', 'connect'];

/** Rust source with comments blanked out (nested block comments too), strings and lines kept. */
/**
 * What follows a function's last statement, as the detector has always read it: the body less a
 * final `;` and the space around it. Worked out by hand: the pattern that did this tried every
 * way to split a long run of spaces, so its time grew with the cube of the run.
 */
export function tailOf(body: string): string {
  let end = body.length;
  while (end > 0 && /\s/.test(body[end - 1] as string)) end -= 1;
  if (end > 0 && body[end - 1] === ';') {
    end -= 1;
    while (end > 0 && /\s/.test(body[end - 1] as string)) end -= 1;
  }
  return body.slice(0, end).trim();
}

export function neutralizeRust(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    const next = text.charAt(i + 1);
    if (char === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (char === '/' && next === '*') {
      let depth = 0;
      let j = i;
      while (j < text.length) {
        if (text.startsWith('/*', j)) {
          depth += 1;
          j += 2;
        } else if (text.startsWith('*/', j)) {
          depth -= 1;
          j += 2;
          if (depth === 0) break;
        } else j += 1;
      }
      out += text.slice(i, j).replace(/[^\n]/g, ' ');
      i = j;
    } else if (
      char === '"' ||
      (char === 'r' && /^r#*"/.test(text.slice(i, i + 8)) && !/\w/.test(text.charAt(i - 1)))
    ) {
      const end = literalEnd(text, i);
      out += text.slice(i, end + 1);
      i = end + 1;
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

/** The end of a string at `start`: plain `"…"` or raw `r#"…"#`. */
function literalEnd(text: string, start: number): number {
  const raw = /^r(#*)"/.exec(text.slice(start, start + 10));
  if (raw) {
    const close = `"${raw[1] ?? ''}`;
    const end = text.indexOf(close, start + raw[0].length);
    return end === -1 ? text.length : end + close.length - 1;
  }
  let i = start + 1;
  while (i < text.length && text.charAt(i) !== '"') i += text.charAt(i) === '\\' ? 2 : 1;
  return i;
}

function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i);
    if (
      char === '"' ||
      (char === 'r' && /^r#*"/.test(text.slice(i, i + 8)) && !/\w/.test(text.charAt(i - 1)))
    ) {
      i = literalEnd(text, i);
    } else if (char === '(' || char === '[' || char === '{') depth += 1;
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
    if (char === '"') i = literalEnd(text, i);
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

/** A Rust string literal's text: `"/users"`, `r"/users"`. */
function rustString(expr: string | undefined): string | undefined {
  const match = /^(?:"((?:[^"\\]|\\.)*)"|r(#*)"([\s\S]*?)"\2)$/.exec((expr ?? '').trim());
  return match ? (match[1] ?? match[3]) : undefined;
}

/** Something a router holds: a route, or another router under a prefix. */
type Child =
  | { kind: 'chain'; key: string }
  | { kind: 'name'; name: string; at: number }
  | { kind: 'handler'; name: string };

interface RustRouter {
  framework: Framework;
  file: string;
  /** Inside a function (or a closure, for actix's `App::new()`): where to look names up. */
  at: number;
  /** An `App::new()` or a router handed to `axum::serve`: an app. */
  app: boolean;
  routes: { methods: string[]; path: string; line: number }[];
  children: { prefix: string; child: Child; line: number }[];
}

export interface RustFile {
  path: string;
  routers: Map<string, RustRouter>;
  /** Functions, with what they return when it is a router chain or name. */
  functions: { name: string; start: number; end: number; returns?: Child; config?: string }[];
  /** `let api = Router::new()…;`, by function. */
  bindings: { name: string; at: number; child: Child }[];
  /** actix handlers: `#[get("/x")] async fn x()`. */
  handlers: Map<string, { methods: string[]; path: string; line: number }>;
  /** Chains used inside another, or as a binding or return value: not apps by themselves. */
  used: Set<string>;
}

/** Reads one Rust file: axum and actix routers, their chains, handlers and functions. */
export function summarizeRust(path: string, raw: string): RustFile {
  const text = neutralizeRust(raw);
  const file: RustFile = {
    path,
    routers: new Map(),
    functions: [],
    bindings: [],
    handlers: new Map(),
    used: new Set(),
  };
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

  // actix handlers: #[get("/x")] or #[route("/x", method = "GET", method = "HEAD")] above a fn.
  for (const match of text.matchAll(
    /#\[\s*(?:actix_web::)?(get|post|put|patch|delete|head|options|trace|connect|route)\s*\(([^\]]*)\)\s*\][\s\S]*?\bfn\s+(\w+)/g,
  )) {
    const args = split(match[2] ?? '');
    const route = rustString(args[0]);
    if (route === undefined) continue;
    const methods =
      match[1] === 'route'
        ? [...(match[2] ?? '').matchAll(/method\s*=\s*"(\w+)"/g)].map((m) =>
            (m[1] ?? '').toUpperCase(),
          )
        : [(match[1] ?? '').toUpperCase()];
    file.handlers.set(match[3] ?? '', { methods, path: route, line: lineOf(match.index) });
  }

  // Functions and their bodies.
  for (const match of text.matchAll(/\bfn\s+(\w+)\s*(?:<[^>]*>)?\s*\(/g)) {
    const paramsOpen = match.index + match[0].length - 1;
    const paramsClose = closing(text, paramsOpen);
    const open = text.indexOf('{', paramsClose);
    const semicolon = text.indexOf(';', paramsClose);
    if (open === -1 || (semicolon !== -1 && semicolon < open)) continue;
    const params = text.slice(paramsOpen + 1, paramsClose);
    const config = /(\w+)\s*:\s*&mut\s+(?:web::)?ServiceConfig/.exec(params)?.[1];
    file.functions.push({
      name: match[1] ?? '',
      start: open,
      end: closing(text, open),
      ...(config ? { config } : {}),
    });
  }
  const functionAt = (index: number) =>
    file.functions
      .filter((f) => f.start <= index && index <= f.end)
      .sort((a, b) => b.start - a.start)[0];

  /** Reads `.name(args)` calls from `index` on, across lines. */
  const callsFrom = (index: number) => {
    const calls: { name: string; args: string[]; at: number }[] = [];
    let at = index;
    for (;;) {
      const next = /^\s*\.\s*(\w+)\s*(?:::<[^>]*>)?\s*\(/.exec(text.slice(at, at + 400));
      if (!next?.[1]) break;
      const open = at + next[0].length - 1;
      const close = closing(text, open);
      calls.push({
        name: next[1],
        args: split(text.slice(open + 1, close)),
        at: at + next[0].indexOf(next[1]),
      });
      at = close + 1;
    }
    return { calls, end: at };
  };
  /** A router built from `start`: `Router::new()…`, `App::new()…`, `web::scope("/x")…`. */
  const chainAt = (start: number, framework: Framework, prefix: string, app: boolean): string => {
    const key = `${path}@${start}`;
    if (file.routers.has(key)) return key;
    const router: RustRouter = { framework, file: path, at: start, app, routes: [], children: [] };
    file.routers.set(key, router);
    const head =
      /^[\w:<>\s]*?(?:::new\s*\(\s*\)|::scope\s*\(([^)]*)\)|::resource\s*\(([^)]*)\))/.exec(
        text.slice(start, start + 200),
      );
    const { calls } = callsFrom(start + (head?.[0].length ?? 0));
    const resource = head?.[2] !== undefined ? rustString(head[2]) : undefined;
    if (resource !== undefined) {
      // web::resource("/x").route(web::get().to(h)) / .get(h) / .to(h).
      for (const call of calls) {
        const methods =
          call.name === 'route'
            ? methodsOf(call.args[0] ?? '', framework)
            : call.name === 'to'
              ? ['ALL']
              : VERBS.includes(call.name)
                ? [call.name.toUpperCase()]
                : [];
        if (methods.length > 0)
          router.routes.push({ methods, path: resource, line: lineOf(call.at) });
      }
      return key;
    }
    for (const call of calls) {
      const line = lineOf(call.at);
      if (call.name === 'route' || call.name === 'route_service') {
        // axum: .route("/x", get(h).post(h2)); actix: .route("/x", web::get().to(h)).
        const route = rustString(call.args[0]);
        const methods =
          call.name === 'route_service' ? ['ALL'] : methodsOf(call.args[1] ?? '', framework);
        if (route !== undefined && methods.length > 0)
          router.routes.push({ methods, path: route, line });
      } else if (call.name === 'nest' || call.name === 'nest_service' || call.name === 'merge') {
        const nested = call.name === 'merge' ? call.args[0] : call.args[1];
        const child = childOf(nested ?? '', call.at, framework);
        const route = call.name === 'merge' ? '' : rustString(call.args[0]);
        if (child && route !== undefined) router.children.push({ prefix: route, child, line });
      } else if (call.name === 'service') {
        const child = childOf(call.args[0] ?? '', call.at, framework);
        if (child) router.children.push({ prefix: '', child, line });
      } else if (call.name === 'configure') {
        const name = /(\w+)\s*$/.exec(call.args[0] ?? '')?.[1];
        if (name)
          router.children.push({ prefix: '', child: { kind: 'name', name, at: call.at }, line });
      }
    }
    void prefix;
    return key;
  };
  /** A child router as an argument names it: a chain, a call `routes()`, a name, a handler. */
  const childOf = (expr: string, at: number, framework: Framework): Child | undefined => {
    const index = text.indexOf(expr, at);
    const trimmed = expr.trim();
    const made =
      /^(?:axum::)?Router\s*(?:::<[^>]*>)?\s*::\s*new\b|^(?:actix_web::)?web::(?:scope|resource)\b/.exec(
        trimmed,
      );
    if (made && index !== -1) {
      const key = chainAt(index + (expr.length - expr.trimStart().length), framework, '', false);
      file.used.add(key);
      return { kind: 'chain', key };
    }
    const call = /^((?:\w+::)*)(\w+)\s*\(\s*\)$/.exec(trimmed);
    if (call?.[2]) return { kind: 'name', name: call[2], at };
    const name = /^(?:\w+::)*(\w+)$/.exec(trimmed)?.[1];
    if (!name) return undefined;
    return framework === 'actix' && /^[a-z_]/.test(name)
      ? { kind: 'handler', name }
      : { kind: 'name', name, at };
  };

  // Every chain that starts a router.
  for (const match of text.matchAll(/(?:axum::)?\bRouter\s*(?:::<[^>]*>)?\s*::\s*new\s*\(\s*\)/g)) {
    chainAt(match.index, 'axum', '', false);
  }
  for (const match of text.matchAll(/(?:actix_web::)?\bApp\s*::\s*new\s*\(\s*\)/g)) {
    chainAt(match.index, 'actix', '', true);
  }
  for (const match of text.matchAll(/(?:actix_web::)?\bweb\s*::\s*(?:scope|resource)\s*\(/g)) {
    chainAt(match.index, 'actix', '', false);
  }
  // A ServiceConfig function: cfg.service(…).route(…) on its parameter.
  for (const fn of file.functions) {
    if (!fn.config) continue;
    const key = `${path}@cfg@${fn.start}`;
    const router: RustRouter = {
      framework: 'actix',
      file: path,
      at: fn.start,
      app: false,
      routes: [],
      children: [],
    };
    file.routers.set(key, router);
    for (const match of text
      .slice(fn.start, fn.end)
      .matchAll(new RegExp(`\\b${fn.config}\\b`, 'g'))) {
      const { calls } = callsFrom(fn.start + match.index + fn.config.length);
      for (const call of calls) {
        const line = lineOf(call.at);
        if (call.name === 'route') {
          const route = rustString(call.args[0]);
          const methods = methodsOf(call.args[1] ?? '', 'actix');
          if (route !== undefined && methods.length > 0)
            router.routes.push({ methods, path: route, line });
        } else if (call.name === 'service') {
          const child = childOf(call.args[0] ?? '', call.at, 'actix');
          if (child) router.children.push({ prefix: '', child, line });
        }
      }
    }
    fn.returns = { kind: 'chain', key };
  }
  // Scope prefixes: web::scope("/api") is the router of its own chain, under its prefix.
  // A snapshot: the routers added here start at the same place and must not be read again.
  for (const [key, router] of [...file.routers]) {
    if (key.includes('#') || key.includes('@cfg@')) continue;
    const scope = /^(?:actix_web::)?web\s*::\s*scope\s*\(([^)]*)\)/.exec(
      text.slice(router.at, router.at + 200),
    );
    const prefix = scope ? rustString(scope[1]) : undefined;
    if (prefix !== undefined) {
      const inner = `${key}#scope`;
      file.routers.set(inner, { ...router, app: false });
      router.routes = [];
      router.children = [{ prefix, child: { kind: 'chain', key: inner }, line: lineOf(router.at) }];
      file.used.add(inner);
    }
  }

  // let api = Router::new()…; and what functions return.
  for (const match of text.matchAll(/\blet\s+(?:mut\s+)?(\w+)\s*(?::\s*[\w:<>]+\s*)?=\s*/g)) {
    const at = match.index + match[0].length;
    const key = [...file.routers.keys()].find((k) => k === `${path}@${at}`);
    if (key) {
      file.used.add(key);
      file.bindings.push({ name: match[1] ?? '', at, child: { kind: 'chain', key } });
    }
  }
  for (const fn of file.functions) {
    if (fn.returns) continue;
    // The tail expression or `return x`: a chain in the body, or a name bound to one.
    const body = text.slice(fn.start + 1, fn.end).trimEnd();
    const tail = tailOf(body);
    const chain = [...file.routers.keys()].find((k) => {
      const at = Number(k.slice(k.lastIndexOf('@') + 1));
      return (
        k.startsWith(`${path}@`) &&
        !k.includes('#') &&
        !k.includes('@cfg@') &&
        at > fn.start &&
        at < fn.end &&
        tail.length > 0 &&
        text.indexOf(tail, fn.start) <= at
      );
    });
    const name = /^(\w+)$/.exec(tail)?.[1];
    if (chain && !name) {
      fn.returns = { kind: 'chain', key: chain };
      file.used.add(chain);
    } else if (name) fn.returns = { kind: 'name', name, at: fn.end - 1 };
  }
  // A router handed to axum::serve(listener, app) is the app.
  for (const match of text.matchAll(/\bserve\s*\(\s*[^,]+,\s*(\w+)/g)) {
    const bound = file.bindings.filter((b) => b.name === match[1] && b.at < match.index).at(-1);
    if (bound?.child.kind === 'chain') {
      const router = file.routers.get(bound.child.key);
      if (router) router.app = true;
    }
  }
  return file;
}

/** The methods an axum method router or an actix route names: `get(h).post(h2)`, `web::get().to(h)`. */
function methodsOf(expr: string, framework: Framework): string[] {
  if (framework === 'actix') {
    const verb = /web\s*::\s*(\w+)\s*\(\s*\)/.exec(expr)?.[1];
    if (verb && VERBS.includes(verb)) return [verb.toUpperCase()];
    return /web\s*::\s*(?:route|to)\s*\(/.test(expr) ? ['ALL'] : [];
  }
  const methods = new Set<string>();
  for (const match of expr.matchAll(
    /(?:^|[.\s:(])(get|post|put|patch|delete|head|options|trace|connect|any)(?:_service)?\s*\(/g,
  )) {
    methods.add(match[1] === 'any' ? 'ALL' : (match[1] ?? '').toUpperCase());
  }
  for (const match of expr.matchAll(/MethodFilter\s*::\s*([A-Z]+)/g)) methods.add(match[1] ?? '');
  return [...methods];
}

/** `/:id` (axum ≤ 0.7), `/{id}`, `/{*rest}`, `/*rest`, `/{tail:.*}` as the manifest writes them. */
export function displayRustPath(path: string): string {
  return path
    .replace(/\{\*(\w+)\}/g, '{*$1}')
    .replace(/\{(\w+):[^}]*\}/g, '{$1}')
    .replace(/:(\w+)/g, '{$1}')
    .replace(/(?<!\{)\*(\w+)/g, '{*$1}');
}

/** Joins every file's routers: nests, merges, scopes, services and configure functions. */
export function resolveRustRoutes(files: readonly RustFile[]): ScanRoute[] {
  const routers = new Map<string, RustRouter>();
  const used = new Set<string>();
  for (const file of files) {
    for (const [key, router] of file.routers) routers.set(key, router);
    for (const key of file.used) used.add(key);
  }
  /** A name in a file: a binding in the same function, then a function anywhere, here first. */
  const resolve = (file: RustFile, child: Child): string[] => {
    if (child.kind === 'chain') return [child.key];
    if (child.kind === 'handler') return [];
    const fn = file.functions
      .filter((f) => f.start <= child.at && child.at <= f.end)
      .sort((a, b) => b.start - a.start)[0];
    const bound = file.bindings
      .filter(
        (b) =>
          b.name === child.name && b.at < child.at && (!fn || (b.at > fn.start && b.at < fn.end)),
      )
      .at(-1);
    if (bound) return resolve(file, bound.child);
    const owner = [file, ...files.filter((f) => f !== file)].find((f) =>
      f.functions.some((x) => x.name === child.name && x.returns),
    );
    const target = owner?.functions.find((x) => x.name === child.name && x.returns);
    if (!owner || !target?.returns) return [];
    const keys = resolve(owner, target.returns);
    for (const key of keys) used.add(key);
    return keys;
  };
  const handlerOf = (name: string) => {
    for (const file of files) {
      const handler = file.handlers.get(name);
      if (handler) return { file, handler };
    }
    return undefined;
  };

  const found: ScanRoute[] = [];
  const visited = new Set<string>();
  const emit = (
    framework: Framework,
    methods: string[],
    full: string,
    evidence: string,
    note?: string,
  ) => {
    const shown = displayRustPath(full);
    for (const method of methods) {
      found.push({
        method,
        path: shown,
        canonical: canonicalize(shown, 'openapi'),
        framework,
        evidence,
        confidence: note ? 'inferred' : 'confirmed',
        ...(note ? { note } : {}),
      });
    }
  };
  const walk = (
    key: string,
    prefix: string,
    note: string | undefined,
    seen: ReadonlySet<string>,
  ) => {
    const router = routers.get(key);
    if (!router || seen.has(key)) return;
    visited.add(key);
    const file = files.find((f) => f.path === router.file);
    for (const route of router.routes) {
      emit(
        router.framework,
        route.methods,
        joinRoute(prefix, route.path),
        `${router.file}:${route.line}`,
        note,
      );
    }
    const next = new Set(seen).add(key);
    for (const { prefix: own, child } of router.children) {
      if (child.kind === 'handler') {
        const found = handlerOf(child.name);
        if (found) {
          emit(
            'actix',
            found.handler.methods,
            joinRoute(prefix, own, found.handler.path),
            `${found.file.path}:${found.handler.line}`,
            note,
          );
        }
        continue;
      }
      for (const target of file ? resolve(file, child) : [])
        walk(target, joinRoute(prefix, own), note, next);
    }
  };
  // Resolve every child first, so routers used through a function or binding are known as used.
  for (const router of routers.values()) {
    const file = files.find((f) => f.path === router.file);
    for (const { child } of router.children)
      if (file) for (const key of resolve(file, child)) used.add(key);
  }
  for (const [key, router] of routers)
    if (router.app || !used.has(key)) walk(key, '', undefined, new Set());
  for (const key of routers.keys()) if (!visited.has(key)) walk(key, '', ORPHAN, new Set());
  // actix handlers registered nowhere the scan could follow.
  const registered = new Set(found.map((r) => r.evidence));
  for (const file of files) {
    for (const handler of file.handlers.values()) {
      const evidence = `${file.path}:${handler.line}`;
      if (!registered.has(evidence))
        emit('actix', handler.methods, joinRoute(handler.path), evidence, ORPHAN);
    }
  }

  const unique = new Map<string, ScanRoute>();
  for (const route of found) {
    const id = `${route.method} ${route.canonical} ${route.evidence}`;
    const seen = unique.get(id);
    if (!seen || (seen.confidence === 'inferred' && route.confidence === 'confirmed'))
      unique.set(id, route);
  }
  return [...unique.values()].sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) ||
      a.method.localeCompare(b.method) ||
      a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
  );
}

/** Finds routes in Rust: axum routers and actix-web apps, scopes, resources and handlers. */
export class RustRoutesDetector implements Detector {
  readonly #files: RustFile[] = [];

  wants(path: string, language: Language | undefined): boolean {
    return language?.id === 'rust' && !isTestPath(path) && !/(?:^|\/)tests\//.test(path);
  }

  file({ path, text }: ScannedFile): void {
    if (
      !/\bRouter\s*(?:::<[^>]*>)?\s*::\s*new\b|\bApp\s*::\s*new\b|#\[\s*(?:actix_web::)?(?:get|post|put|patch|delete|route)\s*\(|ServiceConfig|\bfn\s+\w+\s*\([^)]*\)\s*->\s*(?:axum::)?Router\b/.test(
        text,
      )
    ) {
      return;
    }
    this.#files.push(summarizeRust(path, text));
  }

  routes(): ScanRoute[] {
    return resolveRustRoutes(this.#files);
  }
}
