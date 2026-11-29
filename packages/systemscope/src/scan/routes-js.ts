import { posix } from 'node:path';
import { parse } from '@babel/parser';
import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import type { Detector, ScannedFile } from './scan.ts';

type Framework = 'express' | 'hono' | 'koa';

/** A value something was imported or required as: a module and the name taken from it. */
interface Binding {
  source: string;
  /** `default`, `*` for the whole module, or an exported name. */
  imported: string;
}

/** A router or app made in a file, by the variable that holds it. */
interface RouterDef {
  framework: Framework;
  app: boolean;
  /** A prefix the router adds itself: Koa's `{ prefix }`, Hono's `basePath`. */
  prefix: string;
}

interface RouteDef {
  router: string;
  method: string;
  path: string;
  line: number;
}

/** A router mounted on another: what it is called in this file, or where it comes from. */
type ChildRef =
  | { kind: 'name'; name: string }
  | { kind: 'module'; source: string; imported: string };

interface MountDef {
  parent: string;
  /** Prefixes read from the code; undefined while the first argument might be one. */
  prefixes: string[] | undefined;
  /**
   * The first argument, when it is a name that is either a prefix (a constant, or one the scan
   * cannot read), a router mounted at the root, or a middleware. Resolution decides which.
   */
  first?: ChildRef;
  children: ChildRef[];
  line: number;
}

/** What one file says about routes, small enough to keep for every file of a project. */
export interface FileSummary {
  path: string;
  bindings: Map<string, Binding>;
  /** Exported name to the local name it exports. */
  exports: Map<string, string>;
  /** Names exported straight from another module: `export { x } from './x'`. */
  reexports: Map<string, Binding>;
  routers: Map<string, RouterDef>;
  /** `const PREFIX = '/api'`: string constants, which mounts often use. */
  constants: Map<string, string>;
  /** Functions declared in the file, which a mount can only use as middleware. */
  functions: Set<string>;
  /**
   * Functions that register routes on a router they are given, `registerRoutes(app)`, by name,
   * to the router their parameter stands for.
   */
  paramRouters: Map<string, string>;
  routes: RouteDef[];
  mounts: MountDef[];
}

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all']);
/** Files worth parsing: they name a framework, or export something a route file may import. */
const WORTH_PARSING = /\b(express|hono|koa|@koa\/router|koa-router)\b|\bexport\b|module\.exports/;

// The parser's tree is walked generically; every step checks `type`.
// biome-ignore lint/suspicious/noExplicitAny: Babel's AST is checked by `type` at every step.
type Node = any;

const WRAPPERS = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'ParenthesizedExpression',
  'TSTypeAssertion',
]);

/** Drops TypeScript wrappers: `x as Router`, `x!`, `x satisfies T`, `(x)`. */
function unwrap(node: Node): Node {
  let current = node;
  while (current && WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

/** A string written as a plain literal or a template without `${}`. */
function stringOf(node: Node): string | undefined {
  const value = unwrap(node);
  if (value?.type === 'StringLiteral') return value.value;
  if (value?.type === 'TemplateLiteral' && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

const propertyName = (member: Node): string | undefined =>
  !member.computed && member.property?.type === 'Identifier'
    ? member.property.name
    : stringOf(member.property);

const isMember = (node: Node) =>
  node?.type === 'MemberExpression' || node?.type === 'OptionalMemberExpression';
const isCall = (node: Node) =>
  node?.type === 'CallExpression' || node?.type === 'OptionalCallExpression';
const isFunction = (node: Node) =>
  node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';

/** `require('x')`. */
function requireSource(node: Node): string | undefined {
  const value = unwrap(node);
  if (isCall(value) && value.callee?.type === 'Identifier' && value.callee.name === 'require') {
    return stringOf(value.arguments[0]);
  }
  return undefined;
}

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'leadingComments', 'trailingComments', 'extra']);

/** Calls `visit` for every node of the tree, parents before children. */
function walk(node: Node, visit: (node: Node) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (typeof node.type !== 'string') return;
  visit(node);
  for (const key in node) {
    if (SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (value && typeof value === 'object') walk(value, visit);
  }
}

/** Reads one file: its routers, routes, mounts, constants, imports and exports. */
export function summarize(path: string, text: string): FileSummary | undefined {
  const s: FileSummary = {
    path,
    bindings: new Map(),
    exports: new Map(),
    reexports: new Map(),
    routers: new Map(),
    constants: new Map(),
    functions: new Set(),
    paramRouters: new Map(),
    routes: [],
    mounts: [],
  };
  const typescript = /\.[mc]?tsx?$/.test(path);
  const jsx = /\.(tsx|jsx|js|mjs|cjs)$/.test(path);
  let ast: Node;
  try {
    ast = parse(text, {
      sourceType: 'unambiguous',
      errorRecovery: true,
      plugins: [
        ...(typescript ? (['typescript'] as const) : []),
        ...(jsx ? (['jsx'] as const) : []),
        'decorators',
      ],
    });
  } catch {
    return undefined;
  }

  /** A path: a literal, or a string constant of this file. */
  const pathOf = (node: Node): string | undefined => {
    const value = unwrap(node);
    return value?.type === 'Identifier' ? s.constants.get(value.name) : stringOf(value);
  };
  /** One or more paths: a path, or an array of them. */
  const pathsOf = (node: Node): string[] | undefined => {
    const value = unwrap(node);
    if (value?.type === 'ArrayExpression') {
      const items = value.elements.map(pathOf);
      return items.every((item: string | undefined) => item !== undefined) ? items : undefined;
    }
    const single = pathOf(value);
    return single === undefined ? undefined : [single];
  };

  // Imports, requires, constants and functions first: routers and mounts refer to them.
  walk(ast.program, (node) => {
    if (node.type === 'ImportDeclaration') {
      const source = node.source.value;
      for (const specifier of node.specifiers) {
        const imported =
          specifier.type === 'ImportDefaultSpecifier'
            ? 'default'
            : specifier.type === 'ImportNamespaceSpecifier'
              ? '*'
              : (specifier.imported.name ?? specifier.imported.value);
        s.bindings.set(specifier.local.name, { source, imported });
      }
    } else if (node.type === 'VariableDeclarator') {
      const source = requireSource(node.init);
      if (source !== undefined && node.id.type === 'Identifier') {
        s.bindings.set(node.id.name, { source, imported: 'default' });
      } else if (source !== undefined && node.id.type === 'ObjectPattern') {
        for (const property of node.id.properties) {
          if (property.type === 'ObjectProperty' && property.value?.type === 'Identifier') {
            s.bindings.set(property.value.name, {
              source,
              imported: property.key.name ?? property.key.value,
            });
          }
        }
      } else if (node.id.type === 'Identifier') {
        const constant = stringOf(node.init);
        if (constant !== undefined) s.constants.set(node.id.name, constant);
        if (isFunction(unwrap(node.init))) s.functions.add(node.id.name);
      }
    } else if (node.type === 'FunctionDeclaration' && node.id) {
      s.functions.add(node.id.name);
    } else if (node.type === 'ExportNamedDeclaration' && node.source) {
      for (const specifier of node.specifiers) {
        const exported = specifier.exported.name ?? specifier.exported.value;
        s.reexports.set(exported, {
          source: node.source.value,
          imported: specifier.local?.name ?? 'default',
        });
      }
    }
  });

  /** The router a factory call makes: `express()`, `Router()`, `new Hono()`, `new Router()`. */
  const factory = (init: Node): RouterDef | undefined => {
    let node = unwrap(init);
    let prefix = '';
    // `new Hono().basePath('/api')` makes a router with its own prefix.
    if (isCall(node) && isMember(node.callee) && propertyName(node.callee) === 'basePath') {
      prefix = pathOf(node.arguments[0]) ?? '';
      node = unwrap(node.callee.object);
    }
    if (!isCall(node) && node?.type !== 'NewExpression') return undefined;
    const callee = unwrap(node.callee);
    if (callee?.type === 'Identifier') {
      const binding = s.bindings.get(callee.name);
      if (binding?.source === 'express' && binding.imported === 'default') {
        return { framework: 'express', app: true, prefix };
      }
      if (binding?.source === 'express' && binding.imported === 'Router') {
        return { framework: 'express', app: false, prefix };
      }
      if (binding?.source === 'hono' && binding.imported === 'Hono') {
        return { framework: 'hono', app: true, prefix };
      }
      if (
        binding?.source === 'koa' &&
        binding.imported === 'default' &&
        node.type === 'NewExpression'
      ) {
        return { framework: 'koa', app: true, prefix };
      }
      const koaRouter = binding?.source === '@koa/router' || binding?.source === 'koa-router';
      if (koaRouter && node.type === 'NewExpression') {
        const options = unwrap(node.arguments[0]);
        const own =
          options?.type === 'ObjectExpression'
            ? options.properties.find(
                (p: Node) => p.key?.name === 'prefix' || p.key?.value === 'prefix',
              )
            : undefined;
        return { framework: 'koa', app: false, prefix: pathOf(own?.value) ?? '' };
      }
    }
    // `express.Router()`, and `require('express').Router()`.
    if (isMember(callee) && propertyName(callee) === 'Router') {
      const object = unwrap(callee.object);
      const binding = object?.type === 'Identifier' ? s.bindings.get(object.name) : undefined;
      const express =
        (binding?.source === 'express' && binding.imported === 'default') ||
        requireSource(object) === 'express';
      if (express) return { framework: 'express', app: false, prefix };
    }
    return undefined;
  };

  walk(ast.program, (node) => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      const router = factory(node.init);
      if (router) s.routers.set(node.id.name, router);
    } else if (node.type === 'ExportDefaultDeclaration') {
      const value = unwrap(node.declaration);
      if (value?.type === 'Identifier') s.exports.set('default', value.name);
      else if (value?.type === 'FunctionDeclaration' && value.id)
        s.exports.set('default', value.id.name);
    } else if (node.type === 'ExportNamedDeclaration' && !node.source) {
      const declaration = node.declaration;
      for (const item of declaration?.declarations ?? []) {
        if (item.id?.type === 'Identifier') s.exports.set(item.id.name, item.id.name);
      }
      if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
        s.exports.set(declaration.id.name, declaration.id.name);
      }
      for (const specifier of node.specifiers ?? []) {
        s.exports.set(specifier.exported.name ?? specifier.exported.value, specifier.local.name);
      }
    } else if (node.type === 'AssignmentExpression' && isMember(node.left)) {
      // module.exports = router; exports.x = router; module.exports.x = router.
      const right = unwrap(node.right);
      if (right?.type !== 'Identifier') return;
      const object = unwrap(node.left.object);
      const name = propertyName(node.left);
      if (object?.type === 'Identifier' && object.name === 'module' && name === 'exports') {
        s.exports.set('default', right.name);
      } else if (
        name &&
        ((object?.type === 'Identifier' && object.name === 'exports') ||
          (isMember(object) &&
            object.object?.name === 'module' &&
            propertyName(object) === 'exports'))
      ) {
        s.exports.set(name, right.name);
      }
    }
  });

  /** Which router a name stands for where a call is made. */
  type Alias = (name: string) => string | undefined;
  const globalAlias: Alias = (name) => (s.routers.has(name) ? name : undefined);

  /** The router a call is made on, through any `.route('/x')` chain. */
  const receiver = (node: Node, alias: Alias): { router: string; base: string } | undefined => {
    const value = unwrap(node);
    if (value?.type === 'Identifier') {
      const router = alias(value.name);
      return router ? { router, base: '' } : undefined;
    }
    // router.route('/session').get(...).delete(...)
    if (isCall(value) && isMember(value.callee)) {
      const name = propertyName(value.callee);
      if (name === 'route' && value.arguments.length === 1) {
        const inner = receiver(value.callee.object, alias);
        const path = pathOf(value.arguments[0]);
        if (inner && path !== undefined) {
          return { router: inner.router, base: joinRoute(inner.base, path) };
        }
      }
      if (name && METHODS.has(name)) return receiver(value.callee.object, alias);
    }
    return undefined;
  };

  /** What a mount argument points at: a name in this file, or something from a module. */
  const child = (node: Node): ChildRef | undefined => {
    const value = unwrap(node);
    if (value?.type === 'Identifier') return { kind: 'name', name: value.name };
    // Koa: router.routes().
    if (isCall(value) && isMember(value.callee) && propertyName(value.callee) === 'routes') {
      return child(value.callee.object);
    }
    const source = requireSource(value);
    if (source) return { kind: 'module', source, imported: 'default' };
    if (isMember(value)) {
      const name = propertyName(value);
      const from = requireSource(value.object);
      if (from && name) return { kind: 'module', source: from, imported: name };
      const object = unwrap(value.object);
      const binding = object?.type === 'Identifier' ? s.bindings.get(object.name) : undefined;
      if (binding?.imported === '*' && name) {
        return { kind: 'module', source: binding.source, imported: name };
      }
    }
    return undefined;
  };
  const childrenOf = (args: Node[]) =>
    args.map(child).filter((c: ChildRef | undefined): c is ChildRef => c !== undefined);

  /** Routes, mounts, and functions handed a router, as `registerRoutes(app)` is. */
  const visitCall = (node: Node, alias: Alias) => {
    if (!isCall(node)) return;
    const args: Node[] = node.arguments;
    const callee = unwrap(node.callee);
    const name = isMember(callee) ? propertyName(callee) : undefined;
    const on = name ? receiver(callee.object, alias) : undefined;
    if (!name || !on) {
      // registerRoutes(app), require('./routes')(app): the function's routes join this router.
      const given = args
        .map((arg) => unwrap(arg))
        .find((arg) => arg?.type === 'Identifier' && alias(arg.name));
      const target = child(callee);
      if (given && target) {
        const parent = alias(given.name) as string;
        s.mounts.push({
          parent,
          prefixes: [''],
          children: [target],
          line: node.loc?.start.line ?? 0,
        });
      }
      return;
    }
    const router = s.routers.get(on.router);
    // The method's own line: in a chain, each route points at its own `.get(`.
    const line = callee.property?.loc?.start.line ?? node.loc?.start.line ?? 0;
    if (METHODS.has(name)) {
      // A route needs a path and a handler; `app.get('port')` only reads a setting.
      const path = pathOf(args[0]);
      if (on.base && args.length >= 1) {
        s.routes.push({ router: on.router, method: name.toUpperCase(), path: on.base, line });
      } else if (!on.base && path !== undefined && args.length >= 2) {
        s.routes.push({ router: on.router, method: name.toUpperCase(), path, line });
      }
      return;
    }
    if (name === 'use' && (router?.framework === 'express' || router?.framework === 'koa')) {
      const first = unwrap(args[0]);
      const prefixes = pathsOf(first);
      if (prefixes) {
        s.mounts.push({ parent: on.router, prefixes, children: childrenOf(args.slice(1)), line });
      } else if (first?.type === 'Identifier' || isMember(first)) {
        const ref = child(first);
        s.mounts.push({
          parent: on.router,
          prefixes: undefined,
          ...(ref ? { first: ref } : {}),
          children: childrenOf(args.slice(1)),
          line,
        });
      } else {
        // A call or a function first, such as cors() or (req, res, next) => …: middleware.
        s.mounts.push({ parent: on.router, prefixes: [''], children: childrenOf(args), line });
      }
      return;
    }
    if (name === 'route' && router?.framework === 'hono' && args.length === 2) {
      const prefix = pathOf(args[0]);
      const target = child(args[1]);
      if (target) {
        s.mounts.push({
          parent: on.router,
          prefixes: prefix === undefined ? undefined : [prefix],
          children: [target],
          line,
        });
      }
    }
  };

  walk(ast.program, (node) => visitCall(node, globalAlias));

  // Functions that are handed a router: their first parameter stands for it.
  const named: { name: string; fn: Node }[] = [];
  walk(ast.program, (node) => {
    if (node.type === 'FunctionDeclaration' && node.id)
      named.push({ name: node.id.name, fn: node });
    else if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      isFunction(unwrap(node.init))
    ) {
      named.push({ name: node.id.name, fn: unwrap(node.init) });
    } else if (
      node.type === 'ExportDefaultDeclaration' &&
      (isFunction(unwrap(node.declaration)) ||
        (node.declaration?.type === 'FunctionDeclaration' && !node.declaration.id))
    ) {
      // `export default function (app) {…}` is a declaration without a name.
      named.push({ name: '(default)', fn: unwrap(node.declaration) });
      s.exports.set('default', '(default)');
    } else if (
      node.type === 'AssignmentExpression' &&
      isMember(node.left) &&
      isFunction(unwrap(node.right))
    ) {
      const object = unwrap(node.left.object);
      const prop = propertyName(node.left);
      if (object?.type === 'Identifier' && object.name === 'module' && prop === 'exports') {
        named.push({ name: '(default)', fn: unwrap(node.right) });
        s.exports.set('default', '(default)');
      } else if (object?.type === 'Identifier' && object.name === 'exports' && prop) {
        named.push({ name: `(${prop})`, fn: unwrap(node.right) });
        s.exports.set(prop, `(${prop})`);
      }
    }
  });
  for (const { name, fn } of named) {
    const param = unwrap(
      fn.params?.[0]?.type === 'AssignmentPattern' ? fn.params[0].left : fn.params?.[0],
    );
    if (param?.type !== 'Identifier' || s.routers.has(param.name)) continue;
    const typed = param.typeAnnotation?.typeAnnotation?.typeName;
    const type = typed?.type === 'TSQualifiedName' ? typed.right?.name : typed?.name;
    const framework: Framework =
      type === 'Hono' ? 'hono' : type === 'Koa' || type === 'KoaRouter' ? 'koa' : 'express';
    const synthetic = `${name}()`;
    s.routers.set(synthetic, { framework, app: false, prefix: '' });
    const before = s.routes.length + s.mounts.length;
    const alias: Alias = (local) => (local === param.name ? synthetic : globalAlias(local));
    walk(fn.body, (node) => visitCall(node, alias));
    if (s.routes.length + s.mounts.length > before) s.paramRouters.set(name, synthetic);
    else s.routers.delete(synthetic);
  }

  const empty = s.routers.size === 0 && s.exports.size === 0 && s.reexports.size === 0;
  return empty ? undefined : s;
}

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** The project file an import points at, for relative imports; TypeScript's `.js` included. */
export function resolveModule(
  from: string,
  source: string,
  files: ReadonlySet<string>,
): string | undefined {
  if (!source.startsWith('.')) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(from), source));
  const stem = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
  const candidates = [
    base,
    ...EXTENSIONS.map((extension) => `${stem}${extension}`),
    ...EXTENSIONS.map((extension) => `${base}/index${extension}`),
  ];
  return candidates.find((candidate) => files.has(candidate));
}

/** Express and Koa write parameters as `:id`; the manifest writes `{id}`. */
function displayPath(path: string): string {
  return path
    .replace(/:([A-Za-z_$][\w$]*)(?:\((?:[^()]|\([^()]*\))*\))?\??/g, '{$1}')
    .replace(/\/\*$/, '/{*}');
}

/** What a name in a file turns out to be, following imports and re-exports. */
type Resolved =
  | { kind: 'router'; id: string }
  | { kind: 'constant'; value: string }
  | { kind: 'function' }
  | { kind: 'package' }
  | undefined;

/** Why a route is inferred; shared by every route detector. */
export const UNREADABLE = 'It is mounted at a prefix the scan cannot read.';
export const ORPHAN = 'Its router is not mounted anywhere the scan could follow.';

/**
 * Joins every file's routes into full paths: from each app, through every mount, across files.
 * Routers no app mounts still have their routes reported, as inferred.
 */
export function resolveRoutes(summaries: readonly FileSummary[]): ScanRoute[] {
  const byPath = new Map(summaries.map((summary) => [summary.path, summary]));
  const files = new Set(byPath.keys());
  const key = (file: string, name: string) => `${file}#${name}`;

  const exported = (from: string, source: string, imported: string, depth: number): Resolved => {
    const target = resolveModule(from, source, files);
    const summary = target ? byPath.get(target) : undefined;
    if (!target || !summary || depth > 6) return undefined;
    const local = summary.exports.get(imported);
    if (local) return named(target, local, depth + 1);
    const again = summary.reexports.get(imported);
    return again ? exported(target, again.source, again.imported, depth + 1) : undefined;
  };
  const named = (file: string, name: string, depth = 0): Resolved => {
    const summary = byPath.get(file);
    if (!summary || depth > 6) return undefined;
    if (summary.routers.has(name)) return { kind: 'router', id: key(file, name) };
    const handed = summary.paramRouters.get(name);
    if (handed) return { kind: 'router', id: key(file, handed) };
    const constant = summary.constants.get(name);
    if (constant !== undefined) return { kind: 'constant', value: constant };
    if (summary.functions.has(name)) return { kind: 'function' };
    const binding = summary.bindings.get(name);
    if (!binding) return undefined;
    // From a package, it is a middleware such as cors or helmet, never a path.
    if (!binding.source.startsWith('.')) return { kind: 'package' };
    return exported(file, binding.source, binding.imported, depth + 1);
  };
  const resolve = (file: string, ref: ChildRef): Resolved =>
    ref.kind === 'name' ? named(file, ref.name) : exported(file, ref.source, ref.imported, 0);

  const routers = new Map<string, RouterDef & { file: string }>();
  const edges = new Map<string, { child: string; prefixes: string[] | undefined; at: string }[]>();
  const mounted = new Set<string>();
  for (const summary of summaries) {
    for (const [name, router] of summary.routers) {
      routers.set(key(summary.path, name), { ...router, file: summary.path });
    }
  }
  const link = (parent: string, child: string, prefixes: string[] | undefined, at: string) => {
    if (child === parent) return;
    edges.set(parent, [...(edges.get(parent) ?? []), { child, prefixes, at }]);
    mounted.add(child);
  };
  for (const summary of summaries) {
    for (const mount of summary.mounts) {
      const parent = key(summary.path, mount.parent);
      const at = `${summary.path}:${mount.line}`;
      let prefixes = mount.prefixes;
      if (mount.first) {
        const first = resolve(summary.path, mount.first);
        if (first?.kind === 'router') {
          link(parent, first.id, [''], at);
          prefixes = [''];
        } else if (first?.kind === 'constant') prefixes = [first.value];
        else if (first?.kind === 'function' || first?.kind === 'package') prefixes = [''];
        // Otherwise it is a prefix the scan cannot read: prefixes stay unknown.
      }
      for (const ref of mount.children) {
        const target = resolve(summary.path, ref);
        // Middleware arguments are not routers and are left out.
        if (target?.kind === 'router') link(parent, target.id, prefixes, at);
      }
    }
  }

  const found: ScanRoute[] = [];
  const visited = new Set<string>();
  type Unreadable = ScanRoute['unreadablePrefix'];
  const emit = (
    router: string,
    prefix: string,
    note: string | undefined,
    unreadable: Unreadable,
    seen: Set<string>,
  ) => {
    const def = routers.get(router);
    if (!def || seen.has(router)) return;
    visited.add(router);
    const base = joinRoute(prefix, def.prefix);
    const summary = byPath.get(def.file);
    for (const route of summary?.routes ?? []) {
      if (key(def.file, route.router) !== router) continue;
      const full = joinRoute(base, route.path);
      found.push({
        method: route.method,
        path: displayPath(full),
        canonical: canonicalize(full, 'express'),
        framework: def.framework,
        evidence: `${def.file}:${route.line}`,
        confidence: note ? 'inferred' : 'confirmed',
        ...(note ? { note } : {}),
        ...(unreadable ? { unreadablePrefix: unreadable } : {}),
      });
    }
    const next = new Set(seen).add(router);
    for (const { child, prefixes, at } of edges.get(router) ?? []) {
      const childNote = note ?? (prefixes === undefined ? UNREADABLE : undefined);
      const before = canonicalize(base, 'express');
      const childUnreadable =
        unreadable ??
        (prefixes === undefined ? { at, before: before === '/' ? '' : before } : undefined);
      for (const mountPrefix of prefixes ?? [''])
        emit(child, joinRoute(base, mountPrefix), childNote, childUnreadable, next);
    }
  };

  for (const [id, router] of routers) {
    if (!mounted.has(id)) emit(id, '', router.app ? undefined : ORPHAN, undefined, new Set());
  }
  // Routers that only mount each other never meet an app; report them as unmounted.
  for (const id of routers.keys()) {
    if (!visited.has(id)) emit(id, '', ORPHAN, undefined, new Set());
  }

  // The same route reached by several mounts is listed once; a confirmed path beats a guess.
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

/** Finds routes in JavaScript and TypeScript: Express, Hono and Koa routers, mounted across files. */
export class JsRoutesDetector implements Detector {
  readonly #summaries: FileSummary[] = [];

  wants(path: string, language: Language | undefined): boolean {
    const code = language?.id === 'typescript' || language?.id === 'javascript';
    // Tests start fake servers; their routes are not the project's.
    return code && !path.endsWith('.d.ts') && !isTestPath(path);
  }

  file({ path, text }: ScannedFile): void {
    if (!WORTH_PARSING.test(text)) return;
    const summary = summarize(path, text);
    if (summary) this.#summaries.push(summary);
  }

  routes(): ScanRoute[] {
    return resolveRoutes(this.#summaries);
  }
}
