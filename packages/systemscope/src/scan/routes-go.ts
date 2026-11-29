import { posix } from 'node:path';
import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { ORPHAN, UNREADABLE } from './routes-js.ts';
import type { Detector, ScannedFile } from './scan.ts';

type Framework = 'gin' | 'echo' | 'fiber' | 'chi' | 'net-http' | 'gorilla-mux';

/** The routers' import paths, without a major version suffix such as `/v5`. */
const PACKAGES: Record<string, Framework> = {
  'net/http': 'net-http',
  'github.com/gin-gonic/gin': 'gin',
  'github.com/labstack/echo': 'echo',
  'github.com/gofiber/fiber': 'fiber',
  'github.com/go-chi/chi': 'chi',
  'github.com/gorilla/mux': 'gorilla-mux',
};

/** The functions that make an app or a router. */
const CONSTRUCTORS: Record<Framework, readonly string[]> = {
  gin: ['Default', 'New'],
  echo: ['New'],
  fiber: ['New'],
  chi: ['NewRouter', 'NewMux'],
  'net-http': ['NewServeMux'],
  'gorilla-mux': ['NewRouter'],
};

/** The types a parameter has when it is handed a router: `*gin.Engine`, `chi.Router`. */
const ROUTER_TYPES: Record<Framework, readonly string[]> = {
  gin: ['Engine', 'RouterGroup', 'IRouter', 'IRoutes'],
  echo: ['Echo', 'Group'],
  fiber: ['App', 'Router', 'Group'],
  chi: ['Router', 'Mux'],
  'net-http': ['ServeMux'],
  'gorilla-mux': ['Router'],
};

const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'CONNECT', 'TRACE'];
const titled = (verb: string) => `${verb.charAt(0)}${verb.slice(1).toLowerCase()}`;
/** Each framework's route methods (`r.GET`, `r.Get`), and the HTTP method each answers. */
const METHODS: Record<Framework, Readonly<Record<string, string>>> = {
  gin: { ...Object.fromEntries(VERBS.map((v) => [v, v])), Any: 'ALL' },
  echo: { ...Object.fromEntries(VERBS.map((v) => [v, v])), Any: 'ALL' },
  fiber: { ...Object.fromEntries(VERBS.map((v) => [titled(v), v])), All: 'ALL' },
  chi: Object.fromEntries(VERBS.map((v) => [titled(v), v])),
  'net-http': {},
  'gorilla-mux': {},
};

/** Go source with comments blanked out, keeping every offset and line break. */
export function neutralizeGo(text: string): string {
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
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (char === '"' || char === "'" || char === '`') {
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

/** The index of the character that closes the string, rune or raw string at `start`. */
function literalEnd(text: string, start: number): number {
  const quote = text.charAt(start);
  if (quote === '`') {
    const end = text.indexOf('`', start + 1);
    return end === -1 ? text.length : end;
  }
  let i = start + 1;
  while (i < text.length && text.charAt(i) !== quote && text.charAt(i) !== '\n') {
    i += text.charAt(i) === '\\' ? 2 : 1;
  }
  return i;
}

/** The index of the bracket that closes the one at `open`. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'" || char === '`') i = literalEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

/** Splits `text[start, end)` at top-level commas, trimming each part. */
function split(text: string, start: number, end: number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = start;
  for (let i = start; i < end; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'" || char === '`') i = literalEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = text.slice(from, end).trim();
  if (last) parts.push(last);
  return parts;
}

/** A Go string literal's text: `"/users"` or a raw `` `/users` ``. */
function goString(expr: string): string | undefined {
  const text = expr.trim();
  const match = /^"((?:[^"\\\n]|\\.)*)"$/.exec(text) ?? /^`([^`]*)`$/.exec(text);
  return match ? match[1] : undefined;
}

/** A router, as code in a file refers to it. */
type RouterRef =
  | { kind: 'local'; key: string }
  | { kind: 'param'; fn: string; index: number }
  | { kind: 'default' };

/** A function call, by what it names: `Routes()`, `api.Routes()`, `h.Routes()`, `Res{}.Routes()`. */
interface CallRef {
  name: string;
  /** An import's name for `pkg.Name()`, a type for `Res{}.Name()`, a value for `h.Name()`. */
  on?: { kind: 'package' | 'type' | 'value'; name: string };
}

interface LocalRouter {
  framework: Framework;
  /** Made by a constructor: an app, unless something mounts it. */
  constructed: boolean;
  line: number;
}

interface GoRoute {
  owner: RouterRef;
  framework: Framework;
  method: string;
  /** The path as the code writes it: a string or a constant. */
  path: string;
  line: number;
}

/** One router under another: a group, a closure's router, a mount, a StripPrefix. */
interface GoEdge {
  parent: RouterRef;
  child: RouterRef | CallRef;
  prefix: string | undefined;
  line: number;
}

interface GoFunction {
  key: string;
  name: string;
  receiver?: string;
  params: { name: string; framework?: Framework }[];
  /** The routers it returns: `return r`. */
  returns: RouterRef[];
}

/** A call that hands routers on: `routes.Register(r)`, `h.Routes(r.Group("/api"))`. */
interface GoCall {
  callee: CallRef;
  args: (RouterRef | undefined)[];
}

export interface GoFile {
  path: string;
  dir: string;
  /** Import names to import paths. */
  imports: Map<string, string>;
  /** Package-level constants and variables, as the code writes them. */
  constants: Map<string, string>;
  routers: Map<string, LocalRouter>;
  functions: GoFunction[];
  routes: GoRoute[];
  edges: GoEdge[];
  calls: GoCall[];
  /** `module example.com/app`, when this is a go.mod. */
  module?: string;
}

interface Scope {
  start: number;
  end: number;
  fn?: GoFunction;
}

/** Reads one Go file: its routers, routes, groups, mounts, functions and calls. */
export function summarizeGo(path: string, raw: string): GoFile {
  const text = neutralizeGo(raw);
  const dir = posix.dirname(path);
  const file: GoFile = {
    path,
    dir,
    imports: new Map(),
    constants: new Map(),
    routers: new Map(),
    functions: [],
    routes: [],
    edges: [],
    calls: [],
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

  // Imports: `import "net/http"`, `import ( chi "github.com/go-chi/chi/v5" )`.
  const importSpec = (spec: string) => {
    const match = /^\s*([A-Za-z_]\w*|\.|_)?\s*"([^"]+)"/.exec(spec);
    if (!match?.[2]) return;
    const parts = match[2].split('/');
    const last = parts.at(-1) ?? '';
    const name = match[1] ?? (/^v\d+$/.test(last) ? (parts.at(-2) ?? last) : last);
    file.imports.set(name.replace(/-/g, ''), match[2]);
  };
  for (const match of text.matchAll(/^import\s*\(([\s\S]*?)^\)/gm)) {
    for (const line of (match[1] ?? '').split('\n')) importSpec(line);
  }
  for (const match of text.matchAll(/^import\s+((?:[A-Za-z_]\w*\s+)?"[^"]+")/gm))
    importSpec(match[1] ?? '');
  /** The router framework an import name stands for. */
  const frameworkOf = (name: string): Framework | undefined => {
    const target = file.imports.get(name);
    return target ? PACKAGES[target.replace(/\/v\d+$/, '')] : undefined;
  };

  // Package-level constants and variables: `const prefix = "/api"`, in blocks too.
  const constant = (line: string) => {
    // To the end of the line, then trimmed: a lazy capture before `\s*$` tries every split of
    // a long run of spaces.
    // `.` stops at a Windows line end, so it goes first.
    const match = /^\s*([A-Za-z_]\w*)(?:\s+[\w.*[\]]+)?\s*=\s*(.+)$/.exec(line.replace(/\r$/, ''));
    const value = match?.[2]?.trimEnd();
    if (match?.[1] && value) file.constants.set(match[1], value);
  };
  // `const ( … )` blocks: each runs to the first line that starts with `)`. Found with indexOf;
  // a lazy pattern would scan to the end of the file again for every block left open.
  const block = /^(?:const|var)\s*\(/gm;
  for (let match = block.exec(text); match; match = block.exec(text)) {
    const start = match.index + match[0].length;
    const close = text.indexOf('\n)', start);
    if (close < 0) break;
    for (const line of text.slice(start, close).split('\n')) constant(line);
    block.lastIndex = close + 2;
  }
  for (const match of text.matchAll(/^(?:const|var)\s+([^(\n][^\n]*)$/gm)) constant(match[1] ?? '');

  // Functions and closures, and the stretch of code each covers.
  const scopes: Scope[] = [];
  for (const match of text.matchAll(/\bfunc\b/g)) {
    let at = match.index + 4;
    const skip = () => {
      while (/\s/.test(text.charAt(at))) at += 1;
    };
    skip();
    let receiver: string | undefined;
    let name: string | undefined;
    const topLevel = starts.includes(match.index);
    if (topLevel && text.charAt(at) === '(') {
      const close = closing(text, at);
      receiver = /([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*$/.exec(text.slice(at + 1, close))?.[1];
      at = close + 1;
      skip();
    }
    const named = /^[A-Za-z_]\w*/.exec(text.slice(at));
    if (named) {
      name = named[0];
      at += name.length;
      skip();
    }
    if (text.charAt(at) === '[') {
      at = closing(text, at) + 1; // type parameters
      skip();
    }
    if (text.charAt(at) !== '(') continue;
    const paramsClose = closing(text, at);
    const params = split(text, at + 1, paramsClose);
    // The body is the first `{` after the results, on the same line as Go requires, that is not
    // a struct or interface type. A function type, such as a parameter's, has none.
    let body = paramsClose + 1;
    while (body < text.length) {
      const char = text.charAt(body);
      if (char === '{') {
        if (!/\b(?:struct|interface)\s*$/.test(text.slice(paramsClose, body))) break;
        body = closing(text, body) + 1;
      } else if (char === '(' || char === '[') body = closing(text, body) + 1;
      else if (char === '"' || char === '`') body = literalEnd(text, body) + 1;
      else if (')],;=}\n'.includes(char)) {
        body = -1;
        break;
      } else body += 1;
    }
    if (body < 0 || text.charAt(body) !== '{') continue;
    const end = closing(text, body);
    // Parameters: `r chi.Router`, `r, s *gin.Engine`: a type belongs to the names before it.
    const typed: { name: string; framework?: Framework }[] = [];
    let pending: string[] = [];
    for (const param of params) {
      const match = /^([A-Za-z_]\w*)(?:\s+(.+))?$/.exec(param);
      if (!match?.[1]) continue;
      pending.push(match[1]);
      if (!match[2]) continue;
      const type = /^(?:\.\.\.)?\*?([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(match[2].trim());
      const framework = type?.[1] ? frameworkOf(type[1]) : undefined;
      const isRouter = framework && type?.[2] && ROUTER_TYPES[framework].includes(type[2]);
      for (const each of pending) typed.push({ name: each, ...(isRouter ? { framework } : {}) });
      pending = [];
    }
    const fn: GoFunction | undefined =
      topLevel && name
        ? {
            key: `${dir}#${receiver ? `${receiver}.` : ''}${name}`,
            name,
            ...(receiver ? { receiver } : {}),
            params: typed,
            returns: [],
          }
        : undefined;
    if (fn) file.functions.push(fn);
    scopes.push({
      start: body,
      end,
      fn: fn ?? { key: `${path}@${body}`, name: '', params: typed, returns: [] },
    });
  }
  const scopesAt = (index: number) =>
    scopes.filter((s) => s.start <= index && index <= s.end).sort((a, b) => b.start - a.start);

  // Routers by the name each scope gives them; package-level ones under -1.
  const defined = new Map<number, Map<string, RouterRef>>();
  const define = (scope: number, name: string, ref: RouterRef) => {
    const names = defined.get(scope) ?? new Map<string, RouterRef>();
    names.set(name, ref);
    defined.set(scope, names);
  };
  for (const scope of scopes) {
    for (const [index, param] of (scope.fn?.params ?? []).entries()) {
      if (param.framework && scope.fn)
        define(scope.start, param.name, { kind: 'param', fn: scope.fn.key, index });
    }
  }
  /** The router a name stands for at a place in the file. */
  const lookup = (name: string, index: number): RouterRef | undefined => {
    for (const scope of scopesAt(index)) {
      const ref = defined.get(scope.start)?.get(name);
      if (ref) return ref;
    }
    return defined.get(-1)?.get(name);
  };
  const frameworkOfRef = (ref: RouterRef | undefined): Framework | undefined => {
    if (!ref) return undefined;
    if (ref.kind === 'default') return 'net-http';
    if (ref.kind === 'local') return file.routers.get(ref.key)?.framework;
    for (const scope of scopes) {
      if (scope.fn?.key === ref.fn) return scope.fn.params[ref.index]?.framework;
    }
    return undefined;
  };
  const scopeKey = (index: number) => scopesAt(index)[0]?.start ?? -1;
  const newRouter = (index: number, name: string, framework: Framework, constructed: boolean) => {
    const key = `${path}@${scopeKey(index)}#${name}#${index}`;
    file.routers.set(key, { framework, constructed, line: lineOf(index) });
    return { kind: 'local', key } as const;
  };

  // `r := gin.Default()`, `var mux = http.NewServeMux()`, `s.router = chi.NewRouter()`.
  for (const match of text.matchAll(
    /(?:\bvar\s+)?\b([A-Za-z_]\w*\.)?([A-Za-z_]\w*)\s*(?::=|=)\s*&?([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\(/g,
  )) {
    const framework = frameworkOf(match[3] ?? '');
    if (!framework || !CONSTRUCTORS[framework].includes(match[4] ?? '')) continue;
    const name = match[2] ?? '';
    const ref = newRouter(match.index, name, framework, true);
    // A struct's field is used by its methods, wherever they are: it counts for the package.
    define(match[1] ? -1 : scopeKey(match.index), name, ref);
  }
  // A router made from another: `v1 := r.Group("/v1")`, `api := r.PathPrefix("/api").Subrouter()`.
  const groupOf = (expr: string, index: number): RouterRef | undefined => {
    const group = /^(?:[A-Za-z_]\w*\.)*?([A-Za-z_]\w*)\.Group\s*\(([\s\S]*)\)$/.exec(expr.trim());
    const sub =
      /^(?:[A-Za-z_]\w*\.)*?([A-Za-z_]\w*)\.PathPrefix\s*\(([\s\S]*?)\)\s*\.Subrouter\s*\(\s*\)$/.exec(
        expr.trim(),
      );
    const found = group ?? sub;
    if (!found?.[1]) return undefined;
    const parent = lookup(found[1], index);
    const framework = frameworkOf(found[1]) ? undefined : frameworkOfRef(parent);
    if (!parent || !framework || framework === 'chi') return undefined;
    const prefix = split(found[2] ?? '', 0, (found[2] ?? '').length)[0];
    const child = newRouter(index, `group@${index}`, framework, false);
    file.edges.push({ parent, child, prefix, line: lineOf(index) });
    return child;
  };
  for (const match of text.matchAll(
    /\b([A-Za-z_]\w*)\s*(?::=|=)\s*((?:[A-Za-z_]\w*\.)+(?:Group|PathPrefix)\s*\()/g,
  )) {
    const open = match.index + match[0].length - 1;
    let end = closing(text, open) + 1;
    const subrouter = /^\s*\.Subrouter\s*\(\s*\)/.exec(text.slice(end));
    if (subrouter) end += subrouter[0].length;
    const child = groupOf(
      text.slice(match.index + match[0].length - (match[2]?.length ?? 0), end),
      match.index,
    );
    if (child) define(scopeKey(match.index), match[1] ?? '', child);
  }
  // Closures handed a router: chi's r.Route("/v1", func(r chi.Router) {…}), r.Group(func(r chi.Router) {…}),
  // fiber's app.Route("/x", func(router fiber.Router) {…}).
  for (const match of text.matchAll(/\b([A-Za-z_]\w*)\.(Route|Group)\s*\(/g)) {
    const owner = lookup(match[1] ?? '', match.index);
    const framework = frameworkOfRef(owner);
    if (!owner || (framework !== 'chi' && framework !== 'fiber')) continue;
    const open = match.index + match[0].length - 1;
    const args = split(text, open + 1, closing(text, open));
    const closure = args.find((arg) => /^func\s*\(/.test(arg));
    if (!closure) continue;
    const param = /^func\s*\(\s*([A-Za-z_]\w*)/.exec(closure)?.[1];
    const body = text.indexOf(closure, open) + closure.indexOf('{');
    if (!param || body < open) continue;
    const prefix = match[2] === 'Route' ? args[0] : undefined;
    const child = newRouter(match.index, param, framework, false);
    define(body, param, child);
    file.edges.push({ parent: owner, child, prefix: prefix ?? '""', line: lineOf(match.index) });
  }

  /** A call's callee: `Routes`, `api.Routes`, `h.Routes`, `Res{}.Routes`. */
  const callOf = (expr: string): CallRef | undefined => {
    const text = expr.trim();
    const plain = /^([A-Za-z_]\w*)\s*\([\s\S]*\)$/.exec(text);
    if (plain?.[1]) return { name: plain[1] };
    const typed = /^\(?&?([A-Za-z_]\w*)\s*\{[\s\S]*?\}\)?\s*\.([A-Za-z_]\w*)\s*\([\s\S]*\)$/.exec(
      text,
    );
    if (typed?.[1] && typed[2]) return { name: typed[2], on: { kind: 'type', name: typed[1] } };
    const member = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\([\s\S]*\)$/.exec(text);
    if (member?.[1] && member[2]) {
      const kind = file.imports.has(member[1]) ? 'package' : 'value';
      return { name: member[2], on: { kind, name: member[1] } };
    }
    return undefined;
  };
  /** What an argument names: a router, a group made in place, or a call that returns a router. */
  const routerArg = (expr: string, index: number): RouterRef | undefined => {
    const name = /^&?([A-Za-z_]\w*)$/.exec(expr.trim())?.[1];
    if (name) return lookup(name, index);
    return groupOf(expr, index);
  };

  // Routes, mounts and StripPrefix, on any router: `r.GET("/x", h)`, `r.With(mw).Get(…)`.
  for (const match of text.matchAll(
    /\b([A-Za-z_]\w*)((?:\.With\s*\((?:[^()]|\([^()]*\))*\))*)\.([A-Za-z_]\w*)\s*\(/g,
  )) {
    const name = match[1] ?? '';
    const method = match[3] ?? '';
    const isDefault = name === 'http' && frameworkOf('http') === 'net-http';
    const owner = isDefault ? ({ kind: 'default' } as const) : lookup(name, match.index);
    const framework = frameworkOfRef(owner);
    if (!owner || !framework) continue;
    const open = match.index + match[0].length - 1;
    const close = closing(text, open);
    const args = split(text, open + 1, close);
    const line = lineOf(match.index + name.length + (match[2]?.length ?? 0) + 1);
    const route = (verb: string, path: string | undefined) => {
      if (path !== undefined) file.routes.push({ owner, framework, method: verb, path, line });
    };
    const verb = METHODS[framework][method];
    if (verb) {
      route(verb, args[0]);
      continue;
    }
    if ((method === 'Handle' || method === 'HandleFunc') && framework === 'net-http') {
      const strip = /^http\.StripPrefix\s*\(([\s\S]*)\)$/.exec(args[1] ?? '');
      if (strip) {
        const inner = split(strip[1] ?? '', 0, (strip[1] ?? '').length);
        const child = routerArg(inner[1] ?? '', match.index) ?? callOf(inner[1] ?? '');
        if (child) file.edges.push({ parent: owner, child, prefix: inner[0], line });
        continue;
      }
      // Go 1.22 patterns: "GET /users/{id}", "example.com/x", "/static/".
      const pattern = goString(args[0] ?? '');
      if (pattern === undefined) continue;
      const parsed = /^(?:([A-Z]+)\s+)?([^/\s]*)(\/.*)$/.exec(pattern);
      if (parsed?.[3]) route(parsed[1] ?? 'ALL', JSON.stringify(parsed[3]));
      continue;
    }
    if ((method === 'Handle' || method === 'HandleFunc') && framework === 'gorilla-mux') {
      const chained = /^\s*\.Methods\s*\(([^)]*)\)/.exec(text.slice(close + 1));
      const verbs = chained
        ? split(chained[1] ?? '', 0, (chained[1] ?? '').length).map(goString)
        : ['ALL'];
      for (const each of verbs) if (each) route(each.toUpperCase(), args[0]);
      continue;
    }
    if ((method === 'Handle' || method === 'HandleFunc') && framework === 'chi') {
      route('ALL', args[0]);
      continue;
    }
    // r.Handle("GET", "/x"), e.Add("GET", "/x"), r.Method("GET", "/x"), r.Match([]string{…}, "/x").
    if (
      (method === 'Handle' && framework === 'gin') ||
      (method === 'Add' && (framework === 'echo' || framework === 'fiber')) ||
      ((method === 'Method' || method === 'MethodFunc') && framework === 'chi')
    ) {
      const given = goString(args[0] ?? '');
      if (given) route(given.toUpperCase(), args[1]);
      continue;
    }
    if (method === 'Match' && (framework === 'gin' || framework === 'echo')) {
      const list = /\{([^}]*)\}/.exec(args[0] ?? '')?.[1] ?? '';
      for (const each of split(list, 0, list.length).map(goString)) {
        if (each) route(each.toUpperCase(), args[1]);
      }
      continue;
    }
    if (method === 'Mount' && (framework === 'chi' || framework === 'fiber')) {
      const child = routerArg(args[1] ?? '', match.index) ?? callOf(args[1] ?? '');
      if (child) file.edges.push({ parent: owner, child, prefix: args[0], line });
    }
  }

  // Calls that hand routers on, and what functions return.
  for (const match of text.matchAll(
    /(?<![\w.])(?:\(?&?[A-Za-z_]\w*\s*\{[^{}]*\}\)?\s*\.|[A-Za-z_]\w*\.)?[A-Za-z_]\w*\s*\(/g,
  )) {
    if (/\bfunc\s*$/.test(text.slice(Math.max(0, match.index - 6), match.index))) continue;
    const open = match.index + match[0].length - 1;
    const close = closing(text, open);
    const callee = callOf(text.slice(match.index, close + 1));
    if (!callee) continue;
    const args = split(text, open + 1, close).map((arg) => routerArg(arg, match.index));
    if (args.some(Boolean)) file.calls.push({ callee, args });
  }
  for (const match of text.matchAll(/\breturn\s+&?([A-Za-z_]\w*)\b/g)) {
    const fn = scopesAt(match.index).find((s) => s.fn?.name)?.fn;
    const ref = lookup(match[1] ?? '', match.index);
    if (fn && ref) fn.returns.push(ref);
  }
  return file;
}

/** Paths as the manifest writes them: `:id`, `{id:[0-9]+}` and `{id}` as `{id}`, catch-alls as `{*rest}`. */
export function displayGoPath(path: string): string {
  return path
    .replace(/\{\$\}/g, '')
    .replace(/\{([A-Za-z_]\w*)\.\.\.\}/g, '{*$1}')
    .replace(/\{([A-Za-z_]\w*):(?:[^{}]|\{[^{}]*\})*\}/g, '{$1}')
    .replace(/:([A-Za-z_]\w*)\??/g, '{$1}')
    .replace(/\*([A-Za-z_]\w*)$/, '{*$1}')
    .replace(/\/\*$/, '/{*}');
}

/** Joins every file's routes into full paths: through groups, closures, mounts and helper functions. */
export function resolveGoRoutes(files: readonly GoFile[]): ScanRoute[] {
  const modules = files.flatMap((f) => (f.module ? [{ path: f.module, dir: f.dir }] : []));
  const byDir = new Map<string, GoFile[]>();
  for (const file of files) byDir.set(file.dir, [...(byDir.get(file.dir) ?? []), file]);
  /** The folder an import path points at, through the module's go.mod. */
  const dirOf = (importPath: string): string | undefined => {
    const module = modules
      .filter((m) => importPath === m.path || importPath.startsWith(`${m.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!module) return undefined;
    return posix.normalize(posix.join(module.dir, importPath.slice(module.path.length)));
  };
  const functions = new Map<string, GoFunction>();
  const methodsByName = new Map<string, GoFunction[]>();
  for (const file of files) {
    for (const fn of file.functions) {
      functions.set(fn.key, fn);
      if (fn.receiver) methodsByName.set(fn.name, [...(methodsByName.get(fn.name) ?? []), fn]);
    }
  }
  /** The function a call names, in this package, an imported one, or by method name. */
  const functionOf = (file: GoFile, call: CallRef): GoFunction | undefined => {
    if (!call.on) return functions.get(`${file.dir}#${call.name}`);
    if (call.on.kind === 'package') {
      const target = file.imports.get(call.on.name);
      const dir = target ? dirOf(target) : undefined;
      return dir ? functions.get(`${dir}#${call.name}`) : undefined;
    }
    if (call.on.kind === 'type') return functions.get(`${file.dir}#${call.on.name}.${call.name}`);
    const methods = methodsByName.get(call.name) ?? [];
    const here = methods.filter((m) => m.key.startsWith(`${file.dir}#`));
    const candidates = here.length > 0 ? here : methods;
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const idOf = (ref: RouterRef): string =>
    ref.kind === 'local' ? ref.key : ref.kind === 'param' ? `${ref.fn}#${ref.index}` : 'default';

  // Every router, and how one sits under another.
  const routers = new Map<string, { framework: Framework; app: boolean; file: string }>();
  for (const file of files) {
    for (const [key, router] of file.routers) {
      routers.set(key, { framework: router.framework, app: router.constructed, file: file.path });
    }
    for (const fn of file.functions) {
      for (const [index, param] of fn.params.entries()) {
        if (param.framework)
          routers.set(`${fn.key}#${index}`, {
            framework: param.framework,
            app: false,
            file: file.path,
          });
      }
    }
  }
  const edges = new Map<
    string,
    { child: string; prefix: string | undefined; file: GoFile; line: number }[]
  >();
  const mounted = new Set<string>();
  const link = (
    parent: string,
    child: string,
    prefix: string | undefined,
    file: GoFile,
    line: number,
  ) => {
    if (parent === child) return;
    edges.set(parent, [...(edges.get(parent) ?? []), { child, prefix, file, line }]);
    mounted.add(child);
  };
  for (const file of files) {
    for (const edge of file.edges) {
      const parent = idOf(edge.parent);
      if ('kind' in edge.child) link(parent, idOf(edge.child), edge.prefix, file, edge.line);
      else {
        // Mount("/users", users.Routes()): the routers the function returns.
        for (const ref of functionOf(file, edge.child)?.returns ?? []) {
          link(parent, idOf(ref), edge.prefix, file, edge.line);
        }
      }
    }
    for (const call of file.calls) {
      const fn = functionOf(file, call.callee);
      if (!fn) continue;
      for (const [index, arg] of call.args.entries()) {
        if (arg && fn.params[index]?.framework)
          link(idOf(arg), `${fn.key}#${index}`, '""', file, 0);
      }
    }
  }
  if (files.some((f) => f.routes.some((r) => r.owner.kind === 'default'))) {
    routers.set('default', { framework: 'net-http', app: true, file: '' });
  }

  // Constants: in the file's package, or an imported one's.
  const constant = (file: GoFile, expr: string, depth = 0): string | undefined => {
    const text = expr.trim();
    if (depth > 6) return undefined;
    const literal = goString(text);
    if (literal !== undefined) return literal;
    const terms = text.split(/\s*\+\s*/);
    if (terms.length > 1) {
      const parts = terms.map((t) => constant(file, t, depth + 1));
      return parts.every((p) => p !== undefined) ? parts.join('') : undefined;
    }
    const local = /^[A-Za-z_]\w*$/.test(text)
      ? (byDir.get(file.dir) ?? []).find((f) => f.constants.has(text))
      : undefined;
    if (local) return constant(local, local.constants.get(text) ?? '', depth + 1);
    const imported = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(text);
    const target = imported?.[1] ? file.imports.get(imported[1]) : undefined;
    const dir = target ? dirOf(target) : undefined;
    const owner = dir
      ? (byDir.get(dir) ?? []).find((f) => f.constants.has(imported?.[2] ?? ''))
      : undefined;
    return owner
      ? constant(owner, owner.constants.get(imported?.[2] ?? '') ?? '', depth + 1)
      : undefined;
  };

  const routesOf = new Map<string, { file: GoFile; route: GoRoute }[]>();
  for (const file of files) {
    for (const route of file.routes) {
      const id = idOf(route.owner);
      routesOf.set(id, [...(routesOf.get(id) ?? []), { file, route }]);
    }
  }

  const found: ScanRoute[] = [];
  const visited = new Set<string>();
  type Unreadable = ScanRoute['unreadablePrefix'];
  const walk = (
    id: string,
    base: string,
    note: string | undefined,
    unreadable: Unreadable,
    seen: ReadonlySet<string>,
  ) => {
    if (seen.has(id)) return;
    visited.add(id);
    for (const { file, route } of routesOf.get(id) ?? []) {
      const path = constant(file, route.path);
      if (path === undefined) continue;
      const full = displayGoPath(
        joinRoute(base, path) + (path.endsWith('/') && path !== '/' ? '/' : ''),
      );
      found.push({
        method: route.method,
        path: full,
        canonical: canonicalize(full, 'openapi'),
        framework: route.framework,
        evidence: `${file.path}:${route.line}`,
        confidence: note ? 'inferred' : 'confirmed',
        ...(note ? { note } : {}),
        ...(unreadable ? { unreadablePrefix: unreadable } : {}),
      });
    }
    const next = new Set(seen).add(id);
    for (const edge of edges.get(id) ?? []) {
      const prefix = edge.prefix === undefined ? '' : constant(edge.file, edge.prefix);
      const before = canonicalize(displayGoPath(base) || '/', 'openapi');
      const childUnreadable =
        unreadable ??
        (prefix === undefined
          ? { at: `${edge.file.path}:${edge.line}`, before: before === '/' ? '' : before }
          : undefined);
      walk(
        edge.child,
        joinRoute(base, prefix ?? ''),
        note ?? (prefix === undefined ? UNREADABLE : undefined),
        childUnreadable,
        next,
      );
    }
  };
  for (const [id, router] of routers)
    if (router.app && !mounted.has(id)) walk(id, '', undefined, undefined, new Set());
  for (const id of routers.keys()) if (!visited.has(id)) walk(id, '', ORPHAN, undefined, new Set());

  const unique = new Map<string, ScanRoute>();
  for (const route of found) {
    const key = `${route.method} ${route.canonical} ${route.evidence}`;
    const seen = unique.get(key);
    if (!seen || (seen.confidence === 'inferred' && route.confidence === 'confirmed'))
      unique.set(key, route);
  }
  return [...unique.values()].sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) ||
      a.method.localeCompare(b.method) ||
      a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
  );
}

/** Finds routes in Go: net/http, gin, echo, fiber, chi and gorilla/mux. */
export class GoRoutesDetector implements Detector {
  readonly #files: GoFile[] = [];

  wants(path: string, language: Language | undefined): boolean {
    if (posix.basename(path) === 'go.mod') return true;
    return language?.id === 'go' && !isTestPath(path);
  }

  file({ path, text }: ScannedFile): void {
    if (posix.basename(path) === 'go.mod') {
      const module = /^module\s+(\S+)/m.exec(text)?.[1];
      if (module) {
        this.#files.push({
          path,
          dir: posix.dirname(path),
          imports: new Map(),
          constants: new Map(),
          routers: new Map(),
          functions: [],
          routes: [],
          edges: [],
          calls: [],
          module,
        });
      }
      return;
    }
    if (
      !/"(?:net\/http|github\.com\/(?:gin-gonic|labstack|gofiber|go-chi|gorilla))/.test(text) &&
      !/\bfunc\b/.test(text)
    )
      return;
    this.#files.push(summarizeGo(path, text));
  }

  routes(): ScanRoute[] {
    return resolveGoRoutes(this.#files);
  }
}
