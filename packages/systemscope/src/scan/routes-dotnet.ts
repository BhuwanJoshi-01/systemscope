import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { ORPHAN } from './routes-js.ts';
import type { Detector, ScannedFile } from './scan.ts';
import { skipBack } from './text.ts';

/** Words that may stand between an attribute and what it is on. */
const CSHARP_MODIFIERS: ReadonlySet<string> = new Set([
  'public',
  'private',
  'protected',
  'internal',
  'static',
  'sealed',
  'partial',
  'abstract',
  'virtual',
  'override',
  'async',
  'new',
]);

/** Minimal API methods and the HTTP method each maps; `Map` answers every method. */
const MAPS: Record<string, string> = {
  MapGet: 'GET',
  MapPost: 'POST',
  MapPut: 'PUT',
  MapPatch: 'PATCH',
  MapDelete: 'DELETE',
  Map: 'ALL',
};
/** Controller action attributes and the method each answers. */
const HTTP_ATTRIBUTES: Record<string, string> = {
  HttpGet: 'GET',
  HttpPost: 'POST',
  HttpPut: 'PUT',
  HttpPatch: 'PATCH',
  HttpDelete: 'DELETE',
  HttpHead: 'HEAD',
  HttpOptions: 'OPTIONS',
};
/** Types the `this` parameter of a route-mapping extension method has. */
const BUILDERS = /^(?:IEndpointRouteBuilder|RouteGroupBuilder|WebApplication|IApplicationBuilder)$/;

/** C# source with comments blanked out, keeping every offset, line break and string. */
export function neutralizeCSharp(text: string): string {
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
    } else if (char === '"' || char === "'") {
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

/** The end of the string or character at `start`: raw `"""…"""`, verbatim `@"…"` and plain. */
function literalEnd(text: string, start: number): number {
  if (text.startsWith('"""', start)) {
    const end = text.indexOf('"""', start + 3);
    return end === -1 ? text.length : end + 2;
  }
  const quote = text.charAt(start);
  const verbatim = quote === '"' && /[@]\$?$|\$@$/.test(text.slice(Math.max(0, start - 2), start));
  let i = start + 1;
  while (i < text.length) {
    const char = text.charAt(i);
    if (verbatim && char === '"' && text.charAt(i + 1) === '"') i += 2;
    else if (char === quote) return i;
    else if (!verbatim && char === '\\') i += 2;
    else if (!verbatim && char === '\n') return i;
    else i += 1;
  }
  return i;
}

function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = literalEnd(text, i);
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
    if (char === '"' || char === "'") i = literalEnd(text, i);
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

/** A C# string literal's text: `"/x"`, `@"/x"`; not interpolated ones with holes. */
function csString(expr: string | undefined): string | undefined {
  const text = (expr ?? '').trim();
  const match = /^(?:@|\$@|@\$|\$)?"((?:[^"\\]|\\.|"")*)"$/.exec(text);
  if (!match) return undefined;
  if (text.startsWith('$') || text.startsWith('@$')) {
    if (/\{[^{]/.test((match[1] ?? '').replace(/\{\{/g, ''))) return undefined;
  }
  return (match[1] ?? '').replace(/""/g, '"');
}

/** ASP.NET's route templates as the manifest writes them: `{id:int}` → `{id}`, `{**rest}` → `{*rest}`. */
export function displayAspNet(path: string): string[] {
  const shown = path
    .replace(/\{\*{1,2}([A-Za-z_]\w*)[^}]*\}/g, '{*$1}')
    .replace(
      /\{([A-Za-z_]\w*)(?::[^{}=?]*(?:\{[^{}]*\}[^{}=?]*)*)?(=[^}?]*)?(\?)?\}/g,
      (_m, name, _d, optional) => (optional ? `{${name}?}` : `{${name}}`),
    );
  // `{id?}` is optional: with it and without it.
  let variants = [''];
  for (const segment of shown.split('/').filter(Boolean)) {
    const optional = /^\{(\w+)\?\}$/.exec(segment);
    variants = optional
      ? variants.flatMap((v) => [v, `${v}/{${optional[1]}}`])
      : variants.map((v) => `${v}/${segment}`);
  }
  return variants.map((v) => v || '/');
}

interface Attribute {
  name: string;
  args: string;
  line: number;
}

/** A router, as code refers to it: an app, a group, or an extension method's `this`. */
type Ref = { kind: 'local'; key: string } | { kind: 'param'; method: string };

export interface DotnetFile {
  path: string;
  routers: Map<string, { root: boolean; line: number }>;
  groups: { parent: Ref; child: string; prefix: string }[];
  routes: { owner: Ref; methods: string[]; path: string; line: number }[];
  /** `app.MapTodos()`: the router handed to an extension method. */
  calls: { owner: Ref; method: string }[];
  /** Extension methods that map routes, by name. */
  extensions: Set<string>;
  pathBases: string[];
  /** Attribute-routed controllers. */
  controllers: {
    name: string;
    routes: string[];
    area?: string;
    /** Each action's routes: a method with a template, or with every `[Route]` template. */
    actions: { name: string; routes: { method: string; path: string }[]; line: number }[];
  }[];
}

/** Reads one C# file: Minimal API maps and groups, extension methods, and controllers. */
export function summarizeDotnet(path: string, raw: string): DotnetFile {
  const text = neutralizeCSharp(raw);
  const file: DotnetFile = {
    path,
    routers: new Map(),
    groups: [],
    routes: [],
    calls: [],
    extensions: new Set(),
    pathBases: [],
    controllers: [],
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

  // Extension methods: `public static RouteGroupBuilder MapTodos(this RouteGroupBuilder group)`.
  const extensions: { name: string; param: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(
    /\bstatic\s+[\w<>?,\s.]+?\s+([A-Z]\w*)\s*\(\s*this\s+([\w.]+)\s+(\w+)/g,
  )) {
    const type = (match[2] ?? '').split('.').at(-1) ?? '';
    if (!BUILDERS.test(type)) continue;
    const open = text.indexOf('{', match.index + match[0].length);
    const arrow = text.indexOf('=>', match.index + match[0].length);
    const start = arrow !== -1 && (open === -1 || arrow < open) ? arrow : open;
    const end = start === open ? closing(text, open) : text.indexOf(';', start);
    extensions.push({ name: match[1] ?? '', param: match[3] ?? '', start, end });
    file.extensions.add(match[1] ?? '');
  }
  const extensionAt = (index: number) => extensions.find((e) => e.start <= index && index <= e.end);

  // Groups: `var todos = app.MapGroup("/todos")`, chains of them too.
  const names = new Map<string, Ref>();
  const refOf = (name: string, index: number): Ref => {
    const extension = extensionAt(index);
    if (extension && extension.param === name) return { kind: 'param', method: extension.name };
    const known = names.get(name);
    if (known) return known;
    // An app, or the `endpoints` of UseEndpoints: a root.
    const key = `${path}#${name}`;
    if (!file.routers.has(key)) file.routers.set(key, { root: true, line: lineOf(index) });
    return { kind: 'local', key };
  };
  /** The router a receiver expression names: `app`, `app.MapGroup("/a").MapGroup("/b")`. */
  const receiverOf = (expr: string, index: number): Ref | undefined => {
    const base = /^([A-Za-z_]\w*)/.exec(expr.trim());
    if (!base?.[1]) return undefined;
    let ref = refOf(base[1], index);
    for (const group of expr.matchAll(/\.MapGroup\s*\(\s*((?:@|\$)?"(?:[^"\\]|\\.)*")/g)) {
      const key = `${path}#group@${index}@${group.index}`;
      file.routers.set(key, { root: false, line: lineOf(index) });
      file.groups.push({ parent: ref, child: key, prefix: csString(group[1]) ?? '' });
      ref = { kind: 'local', key };
    }
    return ref;
  };
  // `var api = app.MapGroup("/api").MapGroup("/v1");`: the statement runs to its `;`. Found by
  // looking for that `;` rather than by one pattern for the whole chain, whose nested repeats
  // made matching time double with every `.MapGroup(` of a statement that never ends.
  for (const match of text.matchAll(
    /\b(?:var|RouteGroupBuilder)\s+(\w+)\s*=\s*(?=[A-Za-z_]\w*\s*\.\s*MapGroup\s*\()/g,
  )) {
    const start = match.index + match[0].length;
    const end = text.indexOf(';', start);
    if (end < 0) break;
    const ref = receiverOf(text.slice(start, end), match.index);
    if (ref) names.set(match[1] ?? '', ref);
  }

  // Maps: app.MapGet("/x", …), group.MapMethods("/x", new[] { "GET" }, …), and app.MapTodos().
  for (const match of text.matchAll(
    /\b([A-Za-z_]\w*(?:\s*\.\s*MapGroup\s*\([^()]*\))*)\s*\.\s*(Map\w*)\s*\(/g,
  )) {
    const name = match[2] ?? '';
    const open = match.index + match[0].length - 1;
    const args = split(text.slice(open + 1, closing(text, open)));
    const line = lineOf(match.index + match[0].length - name.length - 1);
    if (MAPS[name] || name === 'MapMethods') {
      const owner = receiverOf(match[1] ?? '', match.index);
      const route = csString(args[0]);
      if (!owner || route === undefined) continue;
      const methods =
        name === 'MapMethods'
          ? [...(args[1] ?? '').matchAll(/"([A-Za-z]+)"|HttpMethods\.(\w+)/g)].map((m) =>
              (m[1] ?? m[2] ?? '').toUpperCase(),
            )
          : [MAPS[name] ?? 'ALL'];
      file.routes.push({ owner, methods, path: route, line });
    } else if (
      name !== 'MapGroup' &&
      name !== 'MapControllers' &&
      /^Map[A-Z]/.test(name) &&
      args.length === 0
    ) {
      const owner = receiverOf(match[1] ?? '', match.index);
      if (owner) file.calls.push({ owner, method: name });
    }
  }
  for (const match of text.matchAll(/\.\s*UsePathBase\s*\(\s*("(?:[^"\\]|\\.)*")/g)) {
    const base = csString(match[1]);
    if (base) file.pathBases.push(base);
  }

  // Controllers: attribute lists before a class and before each of its actions.
  const attributesBefore = (index: number): Attribute[] => {
    const found: Attribute[] = [];
    let at = index;
    for (;;) {
      const before = text.slice(0, skipBack(text, at, CSHARP_MODIFIERS));
      if (!before.endsWith(']')) return found.reverse();
      // The matching `[`: strings such as "api/[controller]" hold brackets of their own.
      let open = -1;
      for (let i = before.length - 1; i >= 0; i--) {
        if (text.charAt(i) === '[' && closing(text, i) === before.length - 1) {
          open = i;
          break;
        }
      }
      if (open === -1 || !/^\s*$|\n\s*$/.test(text.slice(0, open).split('\n').at(-1) ?? 'x'))
        return found;
      for (const item of split(text.slice(open + 1, before.length - 1))) {
        const parsed = /^(?:\w+:\s*)?([A-Za-z_][\w.]*)\s*(?:\(([\s\S]*)\))?$/.exec(item);
        if (parsed?.[1]) {
          found.push({
            name: (parsed[1].split('.').at(-1) ?? '').replace(/Attribute$/, ''),
            args: parsed[2] ?? '',
            line: lineOf(open),
          });
        }
      }
      at = open;
    }
  };
  const pathArg = (attribute: Attribute) => {
    const first = split(attribute.args).find((a) => !/^\w+\s*=/.test(a));
    return first === undefined ? '' : csString(first);
  };
  for (const match of text.matchAll(/\bclass\s+(\w+)\b[^{;]*\{/g)) {
    const name = match[1] ?? '';
    const own = attributesBefore(match.index);
    const header = match[0];
    const isController =
      own.some((a) => a.name === 'ApiController' || a.name === 'Route') ||
      /:\s*(?:[\w.]+\.)?(?:Controller|ControllerBase)\b/.test(header) ||
      (name.endsWith('Controller') && /:\s*\w*Controller/.test(header));
    if (!isController) continue;
    const bodyStart = match.index + match[0].length - 1;
    const bodyEnd = closing(text, bodyStart);
    const routes = own
      .filter((a) => a.name === 'Route')
      .map(pathArg)
      .filter((p): p is string => p !== undefined);
    const area = own.find((a) => a.name === 'Area');
    const controller: DotnetFile['controllers'][number] = {
      name: name.replace(/Controller$/, ''),
      routes: routes.length > 0 ? routes : [''],
      ...(area ? { area: pathArg(area) ?? '' } : {}),
      actions: [],
    };
    // Each action: a method with Http* or Route attributes.
    for (const method of text.slice(bodyStart, bodyEnd).matchAll(
      // Bounded: a return type, or a name, longer than any real one cannot make each try
      // scan the rest of the file.
      /\b(?:public|internal)\s+(?:async\s+|virtual\s+|override\s+|static\s+|new\s+)*[\w<>?[\],.\s]{1,300}?\s+(\w{1,200})\s*\(/g,
    )) {
      const at = bodyStart + method.index;
      const attributes = attributesBefore(at);
      const verbs = attributes.filter((a) => HTTP_ATTRIBUTES[a.name]);
      const routed = attributes
        .filter((a) => a.name === 'Route')
        .map(pathArg)
        .filter((p): p is string => p !== undefined);
      if (verbs.length === 0 && routed.length === 0) continue;
      // [HttpGet("a")] is its own route; [HttpGet] takes every [Route] template; [Route] alone, every method.
      const routes = (verbs.length > 0 ? verbs : [undefined]).flatMap((verb) => {
        const method = verb ? (HTTP_ATTRIBUTES[verb.name] ?? 'GET') : 'ALL';
        const own = verb ? pathArg(verb) : '';
        if (own === undefined) return [];
        const templates = own !== '' ? [own] : routed.length > 0 ? routed : [''];
        return templates.map((path) => ({ method, path }));
      });
      controller.actions.push({
        name: method[1] ?? '',
        routes,
        line:
          attributes.find((a) => HTTP_ATTRIBUTES[a.name] || a.name === 'Route')?.line ?? lineOf(at),
      });
    }
    file.controllers.push(controller);
  }
  return file;
}

/** Joins every file's maps, groups, extension methods and controllers into full paths. */
export function resolveDotnetRoutes(files: readonly DotnetFile[]): ScanRoute[] {
  const found: ScanRoute[] = [];
  const base = files.flatMap((f) => f.pathBases)[0] ?? '';
  const emit = (methods: string[], full: string, evidence: string, note?: string) => {
    for (const shown of displayAspNet(full)) {
      for (const method of methods) {
        found.push({
          method,
          path: shown,
          canonical: canonicalize(shown, 'openapi'),
          framework: 'aspnet',
          evidence,
          confidence: note ? 'inferred' : 'confirmed',
          ...(note ? { note } : {}),
        });
      }
    }
  };

  // Minimal APIs: from each app, through groups and extension methods.
  const idOf = (ref: { kind: 'local'; key: string } | { kind: 'param'; method: string }) =>
    ref.kind === 'local' ? ref.key : `ext#${ref.method}`;
  const edges = new Map<string, { child: string; prefix: string }[]>();
  const children = new Set<string>();
  const link = (parent: string, child: string, prefix: string) => {
    edges.set(parent, [...(edges.get(parent) ?? []), { child, prefix }]);
    children.add(child);
  };
  const roots = new Set<string>();
  const routesOf = new Map<string, { file: DotnetFile; route: DotnetFile['routes'][number] }[]>();
  for (const file of files) {
    for (const [key, router] of file.routers) if (router.root) roots.add(key);
    for (const group of file.groups) link(idOf(group.parent), group.child, group.prefix);
    for (const call of file.calls) link(idOf(call.owner), `ext#${call.method}`, '');
    for (const route of file.routes) {
      const id = idOf(route.owner);
      routesOf.set(id, [...(routesOf.get(id) ?? []), { file, route }]);
    }
  }
  const visited = new Set<string>();
  const walk = (
    id: string,
    prefix: string,
    note: string | undefined,
    seen: ReadonlySet<string>,
  ) => {
    if (seen.has(id)) return;
    visited.add(id);
    for (const { file, route } of routesOf.get(id) ?? []) {
      emit(route.methods, joinRoute(prefix, route.path), `${file.path}:${route.line}`, note);
    }
    for (const edge of edges.get(id) ?? [])
      walk(edge.child, joinRoute(prefix, edge.prefix), note, new Set(seen).add(id));
  };
  for (const root of roots) if (!children.has(root)) walk(root, base, undefined, new Set());
  for (const id of routesOf.keys()) if (!visited.has(id)) walk(id, base, ORPHAN, new Set());

  // Controllers: [Route("api/[controller]")] + [HttpGet("{id}")]; a leading `/` or `~/` stands alone.
  for (const file of files) {
    for (const controller of file.controllers) {
      for (const action of controller.actions) {
        for (const { method, path: own } of action.routes) {
          const absolute = /^~?\//.test(own);
          for (const route of absolute ? [''] : controller.routes) {
            const template = joinRoute(base, route, own.replace(/^~/, ''))
              // Routing ignores case, and maps write paths in lower case: so do the tokens.
              .replace(/\[controller\]/gi, controller.name.toLowerCase())
              .replace(/\[action\]/gi, action.name.toLowerCase())
              .replace(/\[area\]/gi, (controller.area ?? '').toLowerCase());
            emit([method], template, `${file.path}:${action.line}`);
          }
        }
      }
    }
  }

  const unique = new Map<string, ScanRoute>();
  for (const route of found)
    unique.set(`${route.method} ${route.canonical} ${route.evidence}`, route);
  return [...unique.values()].sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) ||
      a.method.localeCompare(b.method) ||
      a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
  );
}

/** Finds routes in C#: ASP.NET Core Minimal APIs and attribute-routed controllers. */
export class DotnetRoutesDetector implements Detector {
  readonly #files: DotnetFile[] = [];

  wants(path: string, language: Language | undefined): boolean {
    return language?.id === 'csharp' && !isTestPath(path);
  }

  file({ path, text }: ScannedFile): void {
    if (
      !/\.\s*Map\w*\s*\(|\[(?:Http\w+|Route|ApiController)\b|:\s*(?:\w+\.)*Controller(?:Base)?\b/.test(
        text,
      )
    )
      return;
    this.#files.push(summarizeDotnet(path, text));
  }

  routes(): ScanRoute[] {
    return resolveDotnetRoutes(this.#files);
  }
}
