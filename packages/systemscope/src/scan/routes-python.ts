import { posix } from 'node:path';
import { canonicalize, joinRoute, type RouteDialect, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { ORPHAN, UNREADABLE } from './routes-js.ts';
import type { Detector, ScannedFile } from './scan.ts';

type Framework = 'fastapi' | 'flask' | 'django';

/** A name as the code writes it: `router`, or `users.router` for a name inside an imported module. */
export interface Ref {
  name: string;
  attr?: string;
}

/** A parameter of a function: what it names depends on what the callers pass. */
interface Param {
  fn: string;
  index: number;
}

/** What a route, mount or argument names: something by name, or a function parameter. */
type Target = { ref: Ref } | { param: Param };

/** What an import binds a name to: a module, or a name inside one. */
interface Binding {
  module: string;
  name?: string;
}

interface Router {
  framework: Framework;
  /** An application (`FastAPI()`, `Flask()`): a root of the route tree, not a router to mount. */
  app: boolean;
  /** Its own prefix, as the code writes it. */
  prefix?: string;
  /** Django REST framework routers end paths with a slash unless `trailing_slash=False`. */
  trailingSlash: boolean;
  line: number;
}

interface Route {
  owner: Target;
  /** `ALL` when the code answers every method, or the scan cannot tell which. */
  method: string;
  /** The path as the code writes it: a string, a constant, an f-string. */
  path: string;
  line: number;
  /** A Django REST framework `router.register()`: a list route and an item route. */
  viewSet?: boolean;
}

interface Mount {
  owner: Target;
  child: Ref;
  prefix?: string;
  /** Flask: a `url_prefix` given at registration replaces the blueprint's own. */
  replacesOwn: boolean;
  line: number;
}

/** A call that passes names on, such as `register_blueprints(app)`. */
interface Call {
  callee: Ref;
  args: (Target | undefined)[];
  keywords: Map<string, Target>;
}

/** A Django URL pattern: a view, an `include()` of a URL conf or a list, or a router's `.urls`. */
type Pattern = { prefix: string; regex: boolean; line: number } & (
  | { kind: 'view' }
  | { kind: 'include'; module: string }
  | { kind: 'ref'; parts: string[] }
  | { kind: 'list'; patterns: Pattern[] }
);

export interface PythonFile {
  path: string;
  bindings: Map<string, Binding>;
  /** Top-level assignments, as the code writes them: `API_PREFIX = "/api"`. */
  constants: Map<string, string>;
  routers: Map<string, Router>;
  /** Every function's parameter names, in order. */
  functions: Map<string, string[]>;
  routes: Route[];
  mounts: Mount[];
  calls: Call[];
  /** Django: the URL patterns, when the file sets `urlpatterns`. */
  patterns?: Pattern[];
  /** Django: top-level lists of URL patterns other than `urlpatterns`, for `include(api_patterns)`. */
  patternLists: Map<string, Pattern[]>;
  /** Django: `ROOT_URLCONF` in settings. */
  rootUrlconfs: string[];
  /** Classes' attributes as the code writes them, for `settings.API_V1_STR`. */
  classes: Map<string, { settings: boolean; attributes: Map<string, string> }>;
}

/** Whether reading an expression used a setting's default value. */
interface Reading {
  defaulted: boolean;
}

const APPROXIMATE = 'Its path is a regular expression, so the scan shows an approximation.';
const VIEW_SET =
  "It comes from a view set: its methods, and whether it has an item route, depend on the view set's actions.";
const UNINCLUDED = 'Its URL conf is not included anywhere the scan could follow.';
const DEFAULTED = "It uses a setting's default value, which the environment can change.";

const HTTP = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']);
const ROUTERS: Record<string, { framework: Framework; app: boolean; prefix?: string }> = {
  FastAPI: { framework: 'fastapi', app: true },
  APIRouter: { framework: 'fastapi', app: false, prefix: 'prefix' },
  Flask: { framework: 'flask', app: true },
  Blueprint: { framework: 'flask', app: false, prefix: 'url_prefix' },
  DefaultRouter: { framework: 'django', app: false },
  SimpleRouter: { framework: 'django', app: false },
};
const DIALECT: Record<Framework, RouteDialect> = {
  fastapi: 'openapi',
  flask: 'flask',
  django: 'django',
};
const NOT_CALLS = new Set([
  'if',
  'elif',
  'while',
  'for',
  'return',
  'yield',
  'not',
  'and',
  'or',
  'in',
  'is',
  'lambda',
  'with',
  'assert',
  'del',
  'raise',
  'except',
  'await',
  'print',
]);
const KEYWORD_ARG = /^([A-Za-z_]\w*)\s*=(?!=)([\s\S]*)$/;
const DOTTED = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;

/**
 * Python source with comments and triple-quoted strings blanked out, keeping every offset and
 * line break, so example code in a docstring is never taken for a route and lines stay right.
 */
export function neutralizePython(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    if ((char === '"' || char === "'") && text.startsWith(char.repeat(3), i)) {
      const end = text.indexOf(char.repeat(3), i + 3);
      const stop = end === -1 ? text.length : end + 3;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (char === '"' || char === "'") {
      // Plain strings stay: paths live in them. Skip over them so a `#` inside is not a comment.
      const end = stringEnd(text, i);
      out += text.slice(i, end + 1);
      i = end + 1;
    } else if (char === '#') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

/** The index of the quote that closes the one-line string starting at `start`. */
function stringEnd(text: string, start: number): number {
  const quote = text.charAt(start);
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
    if (char === '"' || char === "'") i = stringEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

/** Where the statement starting at `start` ends: the first line break outside brackets. */
function statementEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = stringEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === '\\' && text.charAt(i + 1) === '\n') i += 1;
    else if (char === '\n' && depth <= 0) return i;
  }
  return text.length;
}

interface Span {
  start: number;
  end: number;
}

/** Splits `text[start, end)` at top-level `separator`s, trimming each part. */
function split(text: string, start: number, end: number, separator = ','): Span[] {
  const spans: Span[] = [];
  let depth = 0;
  let from = start;
  const push = (to: number) => {
    let a = from;
    let b = to;
    while (a < b && /\s/.test(text.charAt(a))) a += 1;
    while (b > a && /\s/.test(text.charAt(b - 1))) b -= 1;
    if (b > a) spans.push({ start: a, end: b });
  };
  for (let i = start; i < end; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = stringEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === separator && depth === 0) {
      push(i);
      from = i + 1;
    }
  }
  push(end);
  return spans;
}

/** A plain string literal's text, such as `"/users"` or `r'^x$'`; undefined for anything else. */
function literal(expr: string): string | undefined {
  const match = /^[rRbBuU]{0,2}(['"])([\s\S]*)\1$/.exec(expr.trim());
  if (!match) return undefined;
  const body = match[2] ?? '';
  // `"a" if x else "b"` matches from the first quote to the last: not one literal.
  for (let i = 0; i < body.length; i++) {
    if (body.charAt(i) === '\\') i += 1;
    else if (body.charAt(i) === match[1]) return undefined;
  }
  return body;
}

/** Pydantic's `Field("/x")` and `Field(default="/x")` as their default; anything else as it is. */
function fieldDefault(expr: string): string {
  const field = /^(?:[A-Za-z_]\w*\.)?Field[ \t]*\(/.exec(expr);
  if (!field || closing(expr, field[0].length - 1) !== expr.length - 1) return expr;
  const args = split(expr, field[0].length, expr.length - 1).map((span) =>
    expr.slice(span.start, span.end),
  );
  const keyword = args.map((arg) => KEYWORD_ARG.exec(arg)).find((m) => m?.[1] === 'default');
  if (keyword) return (keyword[2] ?? '').trim();
  return args.find((arg) => !KEYWORD_ARG.test(arg)) ?? expr;
}

/** A name, or a name inside a module: `router`, `users.router`. */
function refOf(expr: string): Ref | undefined {
  const match = /^([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?$/.exec(expr.trim());
  if (!match?.[1]) return undefined;
  return match[2] ? { name: match[1], attr: match[2] } : { name: match[1] };
}

/**
 * The text an expression always has: string literals, constants, f-strings whose fields are
 * constants, and `+` of those. Undefined when it depends on anything else, such as settings.
 */
export function evaluate(
  expr: string,
  lookup: (ref: Ref) => string | undefined,
): string | undefined {
  const text = expr.trim();
  const terms = split(text, 0, text.length, '+');
  if (terms.length > 1) {
    let out = '';
    for (const term of terms) {
      const value = evaluate(text.slice(term.start, term.end), lookup);
      if (value === undefined) return undefined;
      out += value;
    }
    return out;
  }
  const plain = literal(text);
  if (plain !== undefined) return plain;
  const formatted = /^(?:[fF][rR]?|[rR][fF])(['"])([\s\S]*)\1$/.exec(text);
  if (formatted) {
    let readable = true;
    const value = (formatted[2] ?? '').replace(
      /\{\{|\}\}|\{([^{}]*)\}/g,
      (all: string, field: string | undefined) => {
        if (all === '{{') return '{';
        if (all === '}}') return '}';
        const inner = evaluate(field ?? '', lookup);
        if (inner === undefined) readable = false;
        return inner ?? '';
      },
    );
    return readable ? value : undefined;
  }
  if (text.startsWith('(') && closing(text, 0) === text.length - 1) {
    return evaluate(text.slice(1, -1), lookup);
  }
  const ref = refOf(text);
  return ref ? lookup(ref) : undefined;
}

/** `methods=["GET", "POST"]` as method names; `ALL` when the list cannot be read. */
function methodsOf(expr: string | undefined, fallback: string): string[] {
  if (expr === undefined) return [fallback];
  const list = /^[[({]([\s\S]*)[\])}]$/.exec(expr.trim());
  if (!list) return ['ALL'];
  const body = list[1] ?? '';
  const methods = split(body, 0, body.length).map((span) =>
    literal(body.slice(span.start, span.end))?.toUpperCase(),
  );
  return methods.length > 0 && methods.every((m) => m !== undefined) ? methods : ['ALL'];
}

/**
 * A Django `re_path()` regex as a path: named groups become parameters. `approximate` when the
 * regex says more than a path can, such as alternatives or character classes.
 */
export function fromRegex(pattern: string): { path: string; approximate: boolean } {
  const named = pattern
    .replace(/^\^/, '')
    .replace(/(?:\\Z|\$)$/, '')
    .replace(/\(\?P<([A-Za-z_]\w*)>(?:[^()]|\([^()]*\))*\)\??/g, '<$1>');
  const approximate = /[()[\]|*+?{}]/.test(named.replace(/\/\?$/, ''));
  const repeat = String.raw`(?:[+*?]|\{\d*,?\d*\})?\??`;
  const path = named
    .replace(/\(\?:(?:[^()]|\([^()]*\))*\)\??/g, '')
    .replace(/\((?:[^()]|\([^()]*\))*\)\??/g, '<arg>')
    // Character classes and wildcards outside groups: `[a-z-]+`, `\w+`, `.*`.
    .replace(new RegExp(String.raw`\[(?:\\.|[^\]\\])*\]${repeat}`, 'g'), '<arg>')
    .replace(new RegExp(String.raw`\\[wdsWDS]${repeat}|\.[+*]\??`, 'g'), '<arg>')
    .replace(/(?:<arg>)+/g, '<arg>')
    .replace(/\/\?$/, '/')
    .replace(/\\(.)/g, '$1');
  return { path, approximate };
}

/**
 * Joins path parts as the frameworks do, keeping the last part's trailing slash: in Django,
 * Flask and FastAPI, `/users/` and `/users` are different routes.
 */
export function joinPython(...parts: string[]): string {
  const joined = joinRoute(...parts);
  const last = parts.findLast((part) => part.trim() !== '');
  return joined !== '/' && last?.trim().endsWith('/') ? `${joined}/` : joined;
}

/** The path as the manifest writes it: `{pk}` for `<int:pk>` and `{pk:int}`, `{*rest}` for catch-alls. */
function displayPath(path: string): string {
  const param = (name: string, converter: string | undefined) =>
    converter === 'path' ? `{*${name}}` : `{${name}}`;
  return path
    .replace(/<(?:([A-Za-z_]\w*):)?([A-Za-z_]\w*)>/g, (_m, converter, name) =>
      param(name, converter),
    )
    .replace(/\{([A-Za-z_]\w*):([A-Za-z_]\w*)\}/g, (_m, name, converter) => param(name, converter));
}

/** Finds the line of an offset. */
function lineFinder(text: string): (index: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (index) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

/** Reads one Python file: imports, constants, functions, routers, routes, mounts, URL patterns. */
export function summarizePython(path: string, raw: string): PythonFile {
  const text = neutralizePython(raw);
  const lineOf = lineFinder(text);
  const slice = (span: Span) => text.slice(span.start, span.end);
  const file: PythonFile = {
    path,
    bindings: new Map(),
    constants: new Map(),
    routers: new Map(),
    functions: new Map(),
    routes: [],
    mounts: [],
    calls: [],
    patternLists: new Map(),
    rootUrlconfs: [],
    classes: new Map(),
  };

  // Imports: `from .users import router as users_router`, `from app import routes`, `import a.b as c`.
  for (const match of text.matchAll(
    /^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)/gm,
  )) {
    for (const item of (match[2] ?? '').replace(/[()\\]/g, '').split(',')) {
      const [name, alias] = item.trim().split(/\s+as\s+/);
      if (name && name !== '*') file.bindings.set(alias ?? name, { module: match[1] ?? '', name });
    }
  }
  for (const match of text.matchAll(/^[ \t]*import[ \t]+([^\n]+)/gm)) {
    for (const item of (match[1] ?? '').split(',')) {
      const [module, alias] = item.trim().split(/\s+as\s+/);
      if (!module || !DOTTED.test(module)) continue;
      // `import a.b` binds `a`; `import a.b as c` binds `c` to `a.b`.
      if (alias) file.bindings.set(alias, { module });
      else
        file.bindings.set(module.split('.')[0] ?? module, {
          module: module.split('.')[0] ?? module,
        });
    }
  }

  // Top-level assignments, for constants and Django pattern lists.
  for (const match of text.matchAll(/^([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=(?!=)[ \t]*/gm)) {
    const name = match[1] ?? '';
    const start = match.index + match[0].length;
    const end = statementEnd(text, start);
    file.constants.set(name, text.slice(start, end).trim());
    if (
      name !== 'urlpatterns' &&
      text.charAt(start) === '[' &&
      /\b(?:re_path|path|url)\s*\(/.test(text.slice(start, end))
    ) {
      file.patternLists.set(name, termPatterns({ start, end: closing(text, start) + 1 }));
    }
  }

  // Apps and routers: FastAPI(), APIRouter(prefix=…), Flask(__name__), Blueprint(…, url_prefix=…), DRF routers.
  for (const match of text.matchAll(
    /^[ \t]*([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=[ \t]*(?:[A-Za-z_]\w*\.)?(FastAPI|APIRouter|Flask|Blueprint|DefaultRouter|SimpleRouter)[ \t]*\(/gm,
  )) {
    const kind = ROUTERS[match[2] ?? ''];
    if (!kind) continue;
    const args = argsAt(match.index + match[0].length - 1);
    const prefix = kind.prefix ? args.keyword(kind.prefix) : undefined;
    file.routers.set(match[1] ?? '', {
      framework: kind.framework,
      app: kind.app,
      ...(prefix !== undefined ? { prefix } : {}),
      trailingSlash: args.keyword('trailing_slash')?.trim() !== 'False',
      line: lineOf(match.index),
    });
  }

  // Classes and their attributes, so `settings.API_V1_STR` can be read from `class Settings`.
  for (const match of text.matchAll(/^([ \t]*)class[ \t]+([A-Za-z_]\w*)[ \t]*(\(?)/gm)) {
    const indent = (match[1] ?? '').length;
    let at = match.index + match[0].length;
    let bases = '';
    if (match[3] === '(') {
      const close = closing(text, at - 1);
      bases = text.slice(at, close);
      at = close + 1;
    }
    const attributes = new Map<string, string>();
    let body: number | undefined;
    for (let line = text.indexOf('\n', at) + 1; line > 0 && line < text.length; ) {
      const next = text.indexOf('\n', line);
      const content = text.slice(line, next === -1 ? text.length : next);
      const lead = content.length - content.trimStart().length;
      if (content.trim() !== '') {
        if (lead <= indent) break;
        body ??= lead;
        const attribute =
          lead === body
            ? /^([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=(?!=)[ \t]*/.exec(content.slice(lead))
            : null;
        if (attribute?.[1]) {
          const start = line + lead + attribute[0].length;
          const value = text.slice(start, statementEnd(text, start)).trim();
          attributes.set(attribute[1], fieldDefault(value));
        }
      }
      if (next === -1) break;
      line = next + 1;
    }
    file.classes.set(match[2] ?? '', { settings: /Settings\b/.test(bases), attributes });
  }

  // Functions, and the stretch of code each one covers, so names can be told from parameters.
  const scopes: { name: string; params: string[]; start: number; end: number }[] = [];
  for (const match of text.matchAll(/^([ \t]*)(?:async[ \t]+)?def[ \t]+([A-Za-z_]\w*)[ \t]*\(/gm)) {
    const open = match.index + match[0].length - 1;
    const close = closing(text, open);
    const params = split(text, open + 1, close)
      .map((span) => /^\*{0,2}\s*([A-Za-z_]\w*)/.exec(slice(span))?.[1])
      .filter((name): name is string => name !== undefined);
    const indent = (match[1] ?? '').length;
    let end = text.length;
    for (let at = text.indexOf('\n', close) + 1; at > 0 && at < text.length; ) {
      const next = text.indexOf('\n', at);
      const line = text.slice(at, next === -1 ? text.length : next);
      if (line.trim() !== '' && line.length - line.trimStart().length <= indent) {
        end = at;
        break;
      }
      if (next === -1) break;
      at = next + 1;
    }
    const name = match[2] ?? '';
    scopes.push({ name, params, start: match.index, end });
    file.functions.set(name, params);
  }
  const targetOf = (expr: string | undefined, at: number): Target | undefined => {
    const ref = expr === undefined ? undefined : refOf(expr);
    if (!ref) return undefined;
    if (!ref.attr) {
      let scope: (typeof scopes)[number] | undefined;
      for (const s of scopes) {
        if (s.start <= at && at < s.end && (!scope || s.start > scope.start)) scope = s;
      }
      const index = scope?.params.indexOf(ref.name) ?? -1;
      if (scope && index >= 0) return { param: { fn: scope.name, index } };
    }
    return { ref };
  };

  // Decorators: @router.get("/x"), @bp.route("/x", methods=[...]), @app.api_route(...).
  for (const match of text.matchAll(
    /^([ \t]*)@([A-Za-z_]\w*)\.(get|post|put|patch|delete|options|head|route|api_route)[ \t]*\(/gm,
  )) {
    const at = match.index + (match[1] ?? '').length;
    const owner = targetOf(match[2], at);
    const args = argsAt(match.index + match[0].length - 1);
    const route = args.positional[0] ?? args.keyword('path') ?? args.keyword('rule');
    if (!owner || route === undefined) continue;
    const verb = match[3] ?? '';
    const methods = HTTP.has(verb)
      ? [verb.toUpperCase()]
      : methodsOf(args.keyword('methods'), 'GET');
    for (const method of methods)
      file.routes.push({ owner, method, path: route, line: lineOf(at) });
  }

  // Flask's bp.add_url_rule("/x", view_func=…) and FastAPI's router.add_api_route("/x", endpoint).
  for (const match of text.matchAll(
    /(?<![\w.])([A-Za-z_]\w*)\.(add_url_rule|add_api_route)[ \t]*\(/g,
  )) {
    const flask = match[2] === 'add_url_rule';
    const owner = targetOf(match[1], match.index);
    const args = argsAt(match.index + match[0].length - 1);
    const route = args.positional[0] ?? args.keyword(flask ? 'rule' : 'path');
    if (!owner || route === undefined) continue;
    // A MethodView answers the methods its class defines.
    const view = flask ? (args.keyword('view_func') ?? args.positional[2] ?? '') : '';
    const methods = methodsOf(args.keyword('methods'), /\.as_view\s*\(/.test(view) ? 'ALL' : 'GET');
    for (const method of methods) {
      file.routes.push({ owner, method, path: route, line: lineOf(match.index) });
    }
  }

  // Django REST framework: router.register(r"orders", OrderViewSet).
  for (const match of text.matchAll(/(?<![\w.])([A-Za-z_]\w*)\.register[ \t]*\(/g)) {
    const owner = targetOf(match[1], match.index);
    const args = argsAt(match.index + match[0].length - 1);
    const prefix = args.positional[0] ?? args.keyword('prefix');
    if (!owner || prefix === undefined) continue;
    file.routes.push({
      owner,
      method: 'ALL',
      path: prefix,
      line: lineOf(match.index),
      viewSet: true,
    });
  }

  // Mounts: include_router(router, prefix=…), register_blueprint(bp, url_prefix=…), mount("/v2", app).
  for (const match of text.matchAll(
    /(?<![\w.])([A-Za-z_]\w*)\.(include_router|register_blueprint|mount)[ \t]*\(/g,
  )) {
    const kind = match[2];
    const owner = targetOf(match[1], match.index);
    const args = argsAt(match.index + match[0].length - 1);
    const childExpr =
      kind === 'mount'
        ? (args.positional[1] ?? args.keyword('app'))
        : (args.positional[0] ?? args.keyword(kind === 'include_router' ? 'router' : 'blueprint'));
    const child = childExpr === undefined ? undefined : refOf(childExpr);
    if (!owner || !child) continue;
    const prefix =
      kind === 'mount'
        ? (args.positional[0] ?? args.keyword('path'))
        : args.keyword(kind === 'include_router' ? 'prefix' : 'url_prefix');
    file.mounts.push({
      owner,
      child,
      ...(prefix !== undefined ? { prefix } : {}),
      replacesOwn: kind === 'register_blueprint' && prefix !== undefined,
      line: lineOf(match.index),
    });
  }

  // Calls that hand a router, an imported name or a parameter on, such as register_blueprints(app).
  const passesOn = (target: Target | undefined) =>
    target !== undefined &&
    ('param' in target || file.routers.has(target.ref.name) || file.bindings.has(target.ref.name));
  for (const match of text.matchAll(/(?<![\w.])([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?[ \t]*\(/g)) {
    const name = match[1] ?? '';
    const attr = match[2];
    if (
      NOT_CALLS.has(name) ||
      /(?:def|class)[ \t]+$/.test(text.slice(Math.max(0, match.index - 8), match.index))
    ) {
      continue;
    }
    if (attr ? !file.bindings.has(name) : !file.functions.has(name) && !file.bindings.has(name))
      continue;
    const args = argsAt(match.index + match[0].length - 1);
    const positional = args.positional.map((arg) => targetOf(arg, match.index));
    const keywords = new Map<string, Target>();
    for (const arg of args.all) {
      const keyword = KEYWORD_ARG.exec(arg);
      const target = keyword ? targetOf(keyword[2], match.index) : undefined;
      if (keyword?.[1] && target && passesOn(target)) keywords.set(keyword[1], target);
    }
    if (positional.some(passesOn) || keywords.size > 0) {
      file.calls.push({ callee: attr ? { name, attr } : { name }, args: positional, keywords });
    }
  }

  // Django: urlpatterns = [...], += router.urls, .append(path(...)), .extend([...]).
  for (const match of text.matchAll(/^[ \t]*urlpatterns[ \t]*(?::[^=\n]+)?\+?=(?!=)[ \t]*/gm)) {
    const start = match.index + match[0].length;
    file.patterns ??= [];
    for (const term of split(text, start, statementEnd(text, start), '+')) {
      file.patterns.push(...termPatterns(term));
    }
  }
  for (const match of text.matchAll(/\burlpatterns\.(append|extend)[ \t]*\(/g)) {
    const open = match.index + match[0].length - 1;
    file.patterns ??= [];
    for (const span of split(text, open + 1, closing(text, open))) {
      file.patterns.push(...(match[1] === 'append' ? patternOf(span) : termPatterns(span)));
    }
  }
  for (const match of text.matchAll(/^[ \t]*ROOT_URLCONF[ \t]*=[ \t]*(['"])([\w.]+)\1/gm)) {
    if (match[2]) file.rootUrlconfs.push(match[2]);
  }
  return file;

  /** A call's arguments: all of them, the positional ones, and a keyword's value. */
  function argsAt(open: number) {
    const all = split(text, open + 1, closing(text, open)).map(slice);
    const positional = all.filter((arg) => !KEYWORD_ARG.test(arg) && !arg.startsWith('*'));
    const keyword = (name: string) => {
      for (const arg of all) {
        const match = KEYWORD_ARG.exec(arg);
        if (match?.[1] === name) return (match[2] ?? '').trim();
      }
      return undefined;
    };
    return { all, positional, keyword };
  }

  /** The patterns of one term of `urlpatterns`: a list of `path()`s, or `router.urls`. */
  function termPatterns(span: Span): Pattern[] {
    const expr = slice(span);
    if (
      (expr.startsWith('[') || expr.startsWith('(')) &&
      closing(text, span.start) === span.end - 1
    ) {
      return split(text, span.start + 1, span.end - 1).flatMap((element) => patternOf(element));
    }
    const urls = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.urls$/.exec(expr);
    return urls?.[1]
      ? [
          {
            kind: 'ref',
            prefix: '""',
            regex: false,
            line: lineOf(span.start),
            parts: [...urls[1].split('.'), 'urls'],
          },
        ]
      : [];
  }

  /** One element of a pattern list: `path("x/", view)`, `re_path(r"^x/$", …)`, `*router.urls`. */
  function patternOf(span: Span): Pattern[] {
    if (text.charAt(span.start) === '*') {
      let start = span.start + 1;
      while (/\s/.test(text.charAt(start))) start += 1;
      return termPatterns({ start, end: span.end });
    }
    const call = /^(re_path|path|url)[ \t]*\(/.exec(slice(span));
    if (!call) return [];
    const open = span.start + call[0].length - 1;
    const [first, second] = split(text, open + 1, closing(text, open));
    if (!first || !second || KEYWORD_ARG.test(slice(first))) return [];
    const prefix = slice(first);
    const regex = call[1] !== 'path';
    const line = lineOf(span.start);
    const target = slice(second);
    const include = /^include[ \t]*\(/.exec(target);
    if (include) {
      const inner = second.start + include[0].length - 1;
      const [module] = split(text, inner + 1, closing(text, inner));
      return module ? includeOf(module, prefix, regex, line) : [];
    }
    const urls = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.urls$/.exec(target);
    if (urls?.[1]) {
      return [{ kind: 'ref', prefix, regex, line, parts: [...urls[1].split('.'), 'urls'] }];
    }
    return [{ kind: 'view', prefix, regex, line }];
  }

  /** What an `include()` names: a module, a list of patterns, a tuple with a namespace, a name. */
  function includeOf(span: Span, prefix: string, regex: boolean, line: number): Pattern[] {
    const expr = slice(span);
    const module = literal(expr);
    if (module !== undefined) return [{ kind: 'include', prefix, regex, line, module }];
    if (expr.startsWith('['))
      return [{ kind: 'list', prefix, regex, line, patterns: termPatterns(span) }];
    if (expr.startsWith('(')) {
      const [first] = split(text, span.start + 1, closing(text, span.start));
      return first ? includeOf(first, prefix, regex, line) : [];
    }
    return DOTTED.test(expr) ? [{ kind: 'ref', prefix, regex, line, parts: expr.split('.') }] : [];
  }
}

/** Finds the project file a Python module name points at. */
export class ModuleIndex {
  readonly #files: ReadonlySet<string>;
  /** Every file under each of its module-path tails: `app/api/users.py` as `users`, `api/users`… */
  readonly #byTail = new Map<string, string[]>();
  readonly #cache = new Map<string, string | undefined>();

  constructor(files: Iterable<string>) {
    this.#files = new Set(files);
    for (const file of this.#files) {
      const parts = file.replace(/\.py$/, '').split('/');
      if (parts.at(-1) === '__init__') parts.pop();
      for (let i = parts.length - 1; i >= 0; i--) {
        const tail = parts.slice(i).join('/');
        const list = this.#byTail.get(tail) ?? [];
        list.push(file);
        this.#byTail.set(tail, list);
      }
    }
  }

  /** The file for `module` as imported from `from`: relative imports, or the nearest match. */
  resolve(from: string, module: string): string | undefined {
    const key = `${from}\0${module}`;
    if (!this.#cache.has(key)) this.#cache.set(key, this.#resolve(from, module));
    return this.#cache.get(key);
  }

  #resolve(from: string, module: string): string | undefined {
    if (module.startsWith('.')) {
      const dots = /^\.+/.exec(module)?.[0].length ?? 1;
      let dir = posix.dirname(from);
      for (let i = 1; i < dots; i++) dir = posix.dirname(dir);
      const rest = module.slice(dots).replace(/\./g, '/');
      const base = rest ? posix.join(dir, rest) : dir;
      const candidates = rest ? [`${base}.py`, `${base}/__init__.py`] : [`${base}/__init__.py`];
      return candidates.find((file) => this.#files.has(file));
    }
    const shared = (path: string) => {
      let n = 0;
      while (n < path.length && n < from.length && path[n] === from[n]) n += 1;
      return n;
    };
    const candidates = this.#byTail.get(module.replace(/\./g, '/')) ?? [];
    return [...candidates].sort((a, b) => shared(b) - shared(a) || a.localeCompare(b))[0];
  }
}

/** The module an import binding names: `from app.api import users` names `app.api.users`. */
function moduleOf(binding: Binding): string {
  if (!binding.name) return binding.module;
  return binding.module.endsWith('.')
    ? `${binding.module}${binding.name}`
    : `${binding.module}.${binding.name}`;
}

type Has = (file: PythonFile, name: string) => boolean;
interface Definition {
  file: PythonFile;
  name: string;
}

/** Joins every file's routes into full paths, through routers, blueprints and URL confs. */
export function resolvePythonRoutes(summaries: readonly PythonFile[]): ScanRoute[] {
  const byPath = new Map(summaries.map((file) => [file.path, file]));
  const modules = new ModuleIndex(byPath.keys());
  const fileOf = (from: PythonFile, module: string) => {
    const path = modules.resolve(from.path, module);
    return path === undefined ? undefined : byPath.get(path);
  };

  /** Where a name is defined, following re-exports such as `from .routes import router` in `__init__.py`. */
  const definition = (
    file: PythonFile,
    name: string,
    has: Has,
    depth = 0,
  ): Definition | undefined => {
    if (has(file, name)) return { file, name };
    const binding = file.bindings.get(name);
    if (!binding?.name || depth >= 5) return undefined;
    const other = fileOf(file, binding.module);
    return other ? definition(other, binding.name, has, depth + 1) : undefined;
  };
  const find = (file: PythonFile, ref: Ref, has: Has): Definition | undefined => {
    if (!ref.attr) return definition(file, ref.name, has);
    const binding = file.bindings.get(ref.name);
    const module = binding && fileOf(file, moduleOf(binding));
    return module ? definition(module, ref.attr, has) : undefined;
  };

  const routers = new Map<string, Router & { file: PythonFile }>();
  for (const file of summaries) {
    for (const [name, router] of file.routers)
      routers.set(`${file.path}#${name}`, { ...router, file });
  }
  const routerKey = (file: PythonFile, ref: Ref) => {
    const found = find(file, ref, (f, name) => f.routers.has(name));
    return found ? `${found.file.path}#${found.name}` : undefined;
  };
  const isClass: Has = (f, name) => f.classes.has(name);
  const constant = (
    file: PythonFile,
    ref: Ref,
    depth: number,
    reading: Reading,
  ): string | undefined => {
    if (depth > 8) return undefined;
    const evaluateIn = (where: PythonFile, expr: string) =>
      evaluate(expr, (inner) => constant(where, inner, depth + 1, reading));
    const found = find(file, ref, (f, name) => f.constants.has(name));
    const expr = found?.file.constants.get(found.name);
    if (found && expr !== undefined) return evaluateIn(found.file, expr);
    if (!ref.attr) return undefined;
    // `Paths.HEALTH`, or `settings.API_V1_STR` with `settings = Settings()`: the class says.
    let owner = find(file, { name: ref.name }, isClass);
    const instance = owner === undefined;
    if (!owner) {
      const object = find(file, { name: ref.name }, (f, name) => f.constants.has(name));
      const made = /^([A-Za-z_]\w*)[ \t]*\(/.exec(object?.file.constants.get(object.name) ?? '');
      owner = object && made?.[1] ? find(object.file, { name: made[1] }, isClass) : undefined;
    }
    const cls = owner?.file.classes.get(owner.name);
    const value = cls?.attributes.get(ref.attr);
    if (!owner || !cls || value === undefined) return undefined;
    // An instance's attribute, or a settings class's, can be changed when the program runs.
    if (instance || cls.settings) reading.defaulted = true;
    return evaluateIn(owner.file, value);
  };
  /** An expression's text, and whether it relied on a setting's default value. */
  const read = (file: PythonFile, expr: string) => {
    const reading: Reading = { defaulted: false };
    const value = evaluate(expr, (ref) => constant(file, ref, 0, reading));
    return { value, defaulted: value !== undefined && reading.defaulted };
  };
  const prefixOf = (file: PythonFile, expr: string | undefined) =>
    expr === undefined ? { value: '', defaulted: false } : read(file, expr);
  /** Why a prefix or path makes a route inferred: it cannot be read, or it is only a default. */
  const doubt = (text: { value: string | undefined; defaulted: boolean }) =>
    text.value === undefined ? UNREADABLE : text.defaulted ? DEFAULTED : undefined;

  // Parameters: which routers each function parameter receives, through chains of calls.
  const paramRouters = new Map<string, Set<string>>();
  const routersOf = (file: PythonFile, target: Target): string[] => {
    if ('param' in target) {
      return [...(paramRouters.get(`${file.path}#${target.param.fn}#${target.param.index}`) ?? [])];
    }
    const id = routerKey(file, target.ref);
    return id === undefined ? [] : [id];
  };
  for (let round = 0, changed = true; changed && round < 8; round++) {
    changed = false;
    for (const file of summaries) {
      for (const call of file.calls) {
        const fn = find(file, call.callee, (f, name) => f.functions.has(name));
        if (!fn) continue;
        for (const [index, param] of (fn.file.functions.get(fn.name) ?? []).entries()) {
          const arg = call.args[index] ?? call.keywords.get(param);
          if (!arg) continue;
          const id = `${fn.file.path}#${fn.name}#${index}`;
          const received = paramRouters.get(id) ?? new Set<string>();
          for (const router of routersOf(file, arg)) {
            if (received.has(router)) continue;
            received.add(router);
            changed = true;
          }
          if (received.size > 0) paramRouters.set(id, received);
        }
      }
    }
  }

  const routesOf = new Map<string, { file: PythonFile; route: Route }[]>();
  for (const file of summaries) {
    for (const route of file.routes) {
      for (const id of routersOf(file, route.owner)) {
        const list = routesOf.get(id) ?? [];
        list.push({ file, route });
        routesOf.set(id, list);
      }
    }
  }
  const edges = new Map<string, { file: PythonFile; child: string; mount: Mount }[]>();
  const mounted = new Set<string>();
  for (const file of summaries) {
    for (const mount of file.mounts) {
      const child = routerKey(file, mount.child);
      if (child === undefined) continue;
      for (const parent of routersOf(file, mount.owner)) {
        const list = edges.get(parent) ?? [];
        list.push({ file, child, mount });
        edges.set(parent, list);
        mounted.add(child);
      }
    }
  }

  type Unreadable = ScanRoute['unreadablePrefix'];
  const found: ScanRoute[] = [];
  const emit = (
    framework: Framework,
    method: string,
    full: string,
    evidence: string,
    note: string | undefined,
    unreadable: Unreadable,
  ) => {
    found.push({
      method,
      path: displayPath(full),
      canonical: canonicalize(full, DIALECT[framework]),
      framework,
      evidence,
      confidence: note ? 'inferred' : 'confirmed',
      ...(note ? { note } : {}),
      ...(unreadable ? { unreadablePrefix: unreadable } : {}),
    });
  };
  /** The unreadable prefix routes sit under: the one above, or this one when it cannot be read. */
  const under = (
    above: Unreadable,
    text: { value: string | undefined },
    at: string,
    base: string,
    framework: Framework,
  ): Unreadable => {
    if (above || text.value !== undefined) return above;
    const before = canonicalize(base || '/', DIALECT[framework]);
    return { at, before: before === '/' ? '' : before };
  };

  // FastAPI and Flask: from each application down through every router it mounts.
  const walk = (
    id: string,
    base: string,
    replaceOwn: boolean,
    note: string | undefined,
    unreadable: Unreadable,
    seen: ReadonlySet<string>,
  ) => {
    const router = routers.get(id);
    if (!router || router.framework === 'django' || seen.has(id)) return;
    const own = replaceOwn ? { value: '', defaulted: false } : prefixOf(router.file, router.prefix);
    const cut = under(
      unreadable,
      own,
      `${router.file.path}:${router.line}`,
      base,
      router.framework,
    );
    const here = joinPython(base, own.value ?? '');
    const why = note ?? doubt(own);
    for (const { file, route } of routesOf.get(id) ?? []) {
      const path = read(file, route.path);
      if (path.value === undefined) continue;
      const evidence = `${file.path}:${route.line}`;
      const full = joinPython(here, path.value);
      emit(router.framework, route.method, full, evidence, why ?? doubt(path), cut);
    }
    const next = new Set(seen).add(id);
    for (const edge of edges.get(id) ?? []) {
      const prefix = prefixOf(edge.file, edge.mount.prefix);
      const at = `${edge.file.path}:${edge.mount.line}`;
      const below = under(cut, prefix, at, here, router.framework);
      const childBase = joinPython(here, prefix.value ?? '');
      walk(edge.child, childBase, edge.mount.replacesOwn, why ?? doubt(prefix), below, next);
    }
  };
  for (const [id, router] of routers) {
    if (!mounted.has(id)) {
      walk(id, '', false, router.app ? undefined : ORPHAN, undefined, new Set());
    }
  }

  // Django: from ROOT_URLCONF down through every include(), and REST framework routers.
  const reachedConfs = new Set<string>();
  const reachedRouters = new Set<string>();
  const confOf = (file: PythonFile, module: string) => {
    const conf = fileOf(file, module);
    return conf?.patterns ? conf : undefined;
  };
  const viewSetRouter = (file: PythonFile, parts: readonly string[]) => {
    if (parts.at(-1) !== 'urls' || parts.length < 2 || parts.length > 3) return undefined;
    const [name = '', attr = ''] = parts;
    const id = routerKey(file, parts.length === 2 ? { name } : { name, attr });
    return id !== undefined && routers.get(id)?.framework === 'django' ? id : undefined;
  };
  const refConf = (file: PythonFile, parts: readonly string[]) => {
    const binding = file.bindings.get(parts[0] ?? '');
    return binding ? confOf(file, [moduleOf(binding), ...parts.slice(1)].join('.')) : undefined;
  };
  const emitViewSets = (
    id: string,
    base: string,
    note: string | undefined,
    unreadable: Unreadable,
  ) => {
    reachedRouters.add(id);
    const slash = routers.get(id)?.trailingSlash === false ? '' : '/';
    for (const { file, route } of routesOf.get(id) ?? []) {
      const prefix = route.viewSet ? read(file, route.path) : undefined;
      if (prefix?.value === undefined) continue;
      const why = note ?? doubt(prefix) ?? VIEW_SET;
      const list = joinRoute(base, prefix.value);
      const item = `${joinRoute(base, prefix.value, '<pk>')}${slash}`;
      const evidence = `${file.path}:${route.line}`;
      emit('django', 'ALL', list === '/' ? list : `${list}${slash}`, evidence, why, unreadable);
      emit('django', 'ALL', item, evidence, why, unreadable);
    }
  };
  const visit = (
    file: PythonFile,
    patterns: readonly Pattern[],
    base: string,
    note: string | undefined,
    unreadable: Unreadable,
    seen: ReadonlySet<string>,
  ) => {
    const enter = (
      conf: PythonFile | undefined,
      here: string,
      why: string | undefined,
      cut: Unreadable,
    ) => {
      if (!conf || seen.has(conf.path)) return;
      reachedConfs.add(conf.path);
      visit(conf, conf.patterns ?? [], here, why, cut, new Set(seen).add(conf.path));
    };
    for (const pattern of patterns) {
      const text = read(file, pattern.prefix);
      const raw = text.value;
      if (raw === undefined && pattern.kind === 'view') continue;
      const part =
        pattern.regex && raw !== undefined
          ? fromRegex(raw)
          : { path: raw ?? '', approximate: false };
      const here = joinPython(base, part.path);
      const why = note ?? doubt(text) ?? (part.approximate ? APPROXIMATE : undefined);
      const cut = under(unreadable, text, `${file.path}:${pattern.line}`, base, 'django');
      if (pattern.kind === 'view') {
        emit('django', 'ALL', here, `${file.path}:${pattern.line}`, why, cut);
      } else if (pattern.kind === 'list') visit(file, pattern.patterns, here, why, cut, seen);
      else if (pattern.kind === 'include') enter(confOf(file, pattern.module), here, why, cut);
      else {
        const router = viewSetRouter(file, pattern.parts);
        if (router !== undefined) {
          emitViewSets(router, here, why, cut);
          continue;
        }
        const [name = '', attr] = pattern.parts;
        const list =
          pattern.parts.length <= 2
            ? find(file, attr ? { name, attr } : { name }, (f, n) => f.patternLists.has(n))
            : undefined;
        if (list) {
          visit(list.file, list.file.patternLists.get(list.name) ?? [], here, why, cut, seen);
        } else enter(refConf(file, pattern.parts), here, why, cut);
      }
    }
  };
  const confs = summaries.filter((file) => file.patterns !== undefined);
  const included = new Set<string>();
  const collect = (file: PythonFile, patterns: readonly Pattern[]) => {
    for (const pattern of patterns) {
      if (pattern.kind === 'list') collect(file, pattern.patterns);
      const conf =
        pattern.kind === 'include'
          ? confOf(file, pattern.module)
          : pattern.kind === 'ref' && viewSetRouter(file, pattern.parts) === undefined
            ? refConf(file, pattern.parts)
            : undefined;
      if (conf && conf !== file) included.add(conf.path);
    }
  };
  for (const conf of confs) collect(conf, conf.patterns ?? []);
  const roots = new Set<PythonFile>();
  for (const file of summaries) {
    for (const module of file.rootUrlconfs) {
      const conf = confOf(file, module);
      if (conf) roots.add(conf);
    }
  }
  const start = (conf: PythonFile, note?: string) => {
    reachedConfs.add(conf.path);
    visit(conf, conf.patterns ?? [], '', note, undefined, new Set([conf.path]));
  };
  if (roots.size > 0) {
    for (const root of roots) start(root);
    for (const conf of confs) {
      if (!reachedConfs.has(conf.path) && !included.has(conf.path)) start(conf, UNINCLUDED);
    }
  } else {
    for (const conf of confs) if (!included.has(conf.path)) start(conf);
  }
  for (const [id, router] of routers) {
    if (router.framework === 'django' && !reachedRouters.has(id)) {
      emitViewSets(id, '', ORPHAN, undefined);
    }
  }

  // The same route found twice: once is enough, and confirmed beats inferred.
  const unique = new Map<string, ScanRoute>();
  for (const route of found) {
    const id = `${route.method} ${route.canonical} ${route.evidence}`;
    const seen = unique.get(id);
    if (!seen || (seen.confidence === 'inferred' && route.confidence === 'confirmed')) {
      unique.set(id, route);
    }
  }
  return [...unique.values()].sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) ||
      a.method.localeCompare(b.method) ||
      a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
  );
}

/** Finds routes in Python: FastAPI and Flask applications and their routers, and Django URL confs. */
export class PythonRoutesDetector implements Detector {
  readonly #files: PythonFile[] = [];

  wants(path: string, language: Language | undefined): boolean {
    return language?.id === 'python' && !isTestPath(path);
  }

  file({ path, text }: ScannedFile): void {
    this.#files.push(summarizePython(path, text));
  }

  routes(): ScanRoute[] {
    return resolvePythonRoutes(this.#files);
  }
}
