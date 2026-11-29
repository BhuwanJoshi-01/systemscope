import { posix } from 'node:path';
import { parse } from '@babel/parser';
import {
  canonicalize,
  joinRoute,
  normalizeRoute,
  type ScanCall,
  type ScanRoute,
} from '@systemscope/spec';
import {
  type CallWrapper,
  type ForwardingCall,
  forwardedWrapper,
  type PendingCall,
  readCalls,
  throughWrapper,
} from './calls-js.ts';
import { isTestPath } from './files.ts';
import {
  displayPath,
  hasExpress5Syntax,
  isCall,
  isFunction,
  isMember,
  type Node,
  namedPath,
  propertyName,
  requireSource,
  stringOf,
  unwrap,
  walk,
} from './js-ast.ts';
import type { Language } from './languages.ts';
import { type NestFile, nestRoutes, readNest } from './routes-nest.ts';
import type { Detector, ScannedFile } from './scan.ts';

type Framework = 'express' | 'hono' | 'koa' | 'fastify';

/** A value something was imported or required as: a module and the name taken from it. */
interface Binding {
  source: string;
  /** `default`, `*` for the whole module, or an exported name. */
  imported: string;
}

/** A router or app made in a file, by the variable that holds it. */
interface RouterDef {
  /** Undefined for a function handed a router it does not name: it takes its mounter's. */
  framework: Framework | undefined;
  app: boolean;
  /** A prefix the router adds itself: Koa's `{ prefix }`, Hono's `basePath`. */
  prefix: string;
  /** A Fastify plugin wrapped in fastify-plugin: the `prefix` it is registered with does not apply. */
  ignoresMountPrefix?: boolean;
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
  | { kind: 'module'; source: string; imported: string }
  /** @fastify/autoload: every plugin file in a folder, at a prefix from its subfolder. */
  | { kind: 'folder'; folder: string };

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
  /** NestJS controllers and app setup, read in the same pass. */
  nest?: NestFile;
  /** Calls the file makes to APIs: fetch, axios, WebSocket… */
  calls: ScanCall[];
  /** Its functions that call an API with a URL they are given. */
  callWrappers: CallWrapper[];
  /** Calls to functions that may be wrappers, resolved once every file is read. */
  pendingCalls: PendingCall[];
  /** Parameters handed on to other functions: wrappers of wrappers. */
  forwards: ForwardingCall[];
}

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all']);
/**
 * Files worth parsing: they name a framework or a client, export something a route file may
 * import, or hold a path such as `'/api/me'` that a call through a wrapper may use.
 */
const WORTH_PARSING =
  /\b(express|hono|koa|koa-router|fastify|fetch|axios|ky|ofetch|useSWR|WebSocket|EventSource)\b|@koa\/router|@nestjs\/|\$fetch|useFetch|\bexport\b|module\.exports|['"`]\//;
/** fastify-plugin's wrapper: `fp(async (fastify) => …)`. */
const PLUGIN_WRAPPERS = new Set(['fastify-plugin']);
const AUTOLOAD = new Set(['@fastify/autoload', 'fastify-autoload']);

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
    calls: [],
    callWrappers: [],
    pendingCalls: [],
    forwards: [],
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
      if (binding?.source === 'fastify' && isCall(node)) {
        return { framework: 'fastify', app: true, prefix };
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
    // `require('fastify')({ logger: true })`.
    if (isCall(node) && requireSource(callee) === 'fastify') {
      return { framework: 'fastify', app: true, prefix };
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

  /** The type a parameter is annotated with names the framework: `app: Hono`, `fastify: FastifyInstance`. */
  const frameworkOf = (param: Node): Framework | undefined => {
    const typed = param.typeAnnotation?.typeAnnotation?.typeName;
    const type = typed?.type === 'TSQualifiedName' ? typed.right?.name : typed?.name;
    if (type === 'Hono') return 'hono';
    if (type === 'Koa' || type === 'KoaRouter') return 'koa';
    if (type === 'FastifyInstance') return 'fastify';
    if (type === 'Router' || type === 'Express' || type === 'Application') return 'express';
    return undefined;
  };
  /** Whether the file imports Fastify or one of its plugins: its plugin functions are Fastify's. */
  const usesFastify = () =>
    [...s.bindings.values()].some(
      (b) =>
        b.source === 'fastify' || b.source.startsWith('@fastify/') || PLUGIN_WRAPPERS.has(b.source),
    );
  /** A function's first parameter, when it is a plain name. */
  const firstParam = (fn: Node): Node | undefined => {
    const param = unwrap(
      fn.params?.[0]?.type === 'AssignmentPattern' ? fn.params[0].left : fn.params?.[0],
    );
    return param?.type === 'Identifier' ? param : undefined;
  };
  /** `fp(async (fastify) => …)`: the function inside fastify-plugin's wrapper. */
  const pluginInside = (node: Node): Node | undefined => {
    const inner = wrapped(node);
    return isFunction(inner) ? inner : undefined;
  };
  /** What fastify-plugin wraps: `fp(serviceApp)` wraps `serviceApp`. */
  const wrapped = (node: Node): Node | undefined => {
    const value = unwrap(node);
    if (!isCall(value) || unwrap(value.callee)?.type !== 'Identifier') return undefined;
    const binding = s.bindings.get(unwrap(value.callee).name);
    return binding && PLUGIN_WRAPPERS.has(binding.source) ? unwrap(value.arguments[0]) : undefined;
  };
  /**
   * Makes a router for a function that is handed one, and reads its body with the parameter
   * standing for it. Undefined when the function registers nothing.
   */
  const pluginRouter = (
    name: string,
    fn: Node,
    outer: Alias,
    ignoresMountPrefix = false,
  ): string | undefined => {
    const param = firstParam(fn);
    if (!param || s.routers.has(param.name)) return undefined;
    const synthetic = `${name}()`;
    s.routers.set(synthetic, {
      framework: frameworkOf(param) ?? (usesFastify() ? 'fastify' : undefined),
      app: false,
      prefix: '',
      ...(ignoresMountPrefix ? { ignoresMountPrefix } : {}),
    });
    const before = s.routes.length + s.mounts.length;
    const alias: Alias = (local) => (local === param.name ? synthetic : outer(local));
    walk(fn.body, (node) => visitCall(node, alias));
    if (s.routes.length + s.mounts.length > before) return synthetic;
    s.routers.delete(synthetic);
    return undefined;
  };
  /** Fastify's register(plugin, { prefix }): a plugin function, module or folder, at a prefix. */
  const registerCall = (parent: string, args: Node[], line: number, alias: Alias) => {
    const options = unwrap(args[1]);
    const option = (key: string) =>
      options?.type === 'ObjectExpression'
        ? options.properties.find((p: Node) => p.key?.name === key || p.key?.value === key)
        : undefined;
    const given = option('prefix');
    const read = given ? pathOf(given.value) : '';
    const prefixes = read === undefined ? undefined : [read];
    const plugin = unwrap(args[0]);
    // An inline plugin: register(async (instance) => { instance.get(…) }, { prefix }).
    const inline = isFunction(plugin) ? plugin : pluginInside(plugin);
    if (inline) {
      const loc = plugin.loc?.start;
      const synthetic = pluginRouter(
        `register@${loc?.line}:${loc?.column}`,
        inline,
        alias,
        inline !== plugin,
      );
      if (synthetic)
        s.mounts.push({ parent, prefixes, children: [{ kind: 'name', name: synthetic }], line });
      return;
    }
    // @fastify/autoload: register(AutoLoad, { dir: path.join(__dirname, 'routes') }).
    const callee = plugin?.type === 'Identifier' ? s.bindings.get(plugin.name) : undefined;
    if ((callee && AUTOLOAD.has(callee.source)) || AUTOLOAD.has(requireSource(plugin) ?? '')) {
      const folder = folderOf(option('dir')?.value);
      const nested = unwrap(option('options')?.value);
      const inner =
        nested?.type === 'ObjectExpression'
          ? nested.properties.find(
              (p: Node) => p.key?.name === 'prefix' || p.key?.value === 'prefix',
            )
          : undefined;
      const prefix = inner ? pathOf(inner.value) : '';
      if (folder !== undefined) {
        s.mounts.push({
          parent,
          prefixes: prefix === undefined ? undefined : [prefix],
          children: [{ kind: 'folder', folder }],
          line,
        });
      }
      return;
    }
    // fp(serviceApp): the plugin inside, with the prefix ignored as fastify-plugin does.
    const inner = wrapped(plugin);
    const target = child(inner ?? plugin);
    if (target)
      s.mounts.push({ parent, prefixes: inner ? [''] : prefixes, children: [target], line });
  };
  /** A folder written as `path.join(__dirname, 'routes')` or `join(import.meta.dirname, 'routes')`. */
  const folderOf = (node: Node): string | undefined => {
    const value = unwrap(node);
    if (!isCall(value)) return undefined;
    const callee = unwrap(value.callee);
    const join =
      (callee?.type === 'Identifier' && callee.name === 'join') ||
      (isMember(callee) && (propertyName(callee) === 'join' || propertyName(callee) === 'resolve'));
    const [base, ...rest] = value.arguments.map(unwrap);
    const here =
      (base?.type === 'Identifier' && base.name === '__dirname') ||
      (isMember(base) && base.object?.type === 'MetaProperty' && propertyName(base) === 'dirname');
    const parts = rest.map(stringOf);
    if (!join || !here || parts.some((part: string | undefined) => part === undefined))
      return undefined;
    return posix.normalize(posix.join(posix.dirname(path), ...parts));
  };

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
    const framework = router?.framework;
    if (name === 'route' && framework !== 'hono' && unwrap(args[0])?.type === 'ObjectExpression') {
      // Fastify: route({ method: ['GET', 'HEAD'], url: '/x', handler }).
      const options = unwrap(args[0]);
      const option = (key: string) =>
        options.properties.find((p: Node) => p.key?.name === key || p.key?.value === key)?.value;
      const path = pathOf(option('url') ?? option('path'));
      const methods = unwrap(option('method'));
      const names =
        methods?.type === 'ArrayExpression' ? methods.elements.map(stringOf) : [stringOf(methods)];
      if (path === undefined) return;
      for (const method of names) {
        if (typeof method === 'string') {
          s.routes.push({ router: on.router, method: method.toUpperCase(), path, line });
        }
      }
      return;
    }
    if (name === 'register' && (framework === 'fastify' || framework === undefined)) {
      registerCall(on.router, args, line, alias);
      return;
    }
    if (
      name === 'use' &&
      (framework === 'express' || framework === 'koa' || framework === undefined)
    ) {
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
  const named: { name: string; fn: Node; wrapped?: boolean }[] = [];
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
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      pluginInside(node.init)
    ) {
      named.push({ name: node.id.name, fn: pluginInside(node.init), wrapped: true });
    } else if (
      node.type === 'ExportDefaultDeclaration' &&
      (isFunction(unwrap(node.declaration)) ||
        (node.declaration?.type === 'FunctionDeclaration' && !node.declaration.id))
    ) {
      // `export default async function (fastify) {…}` is a declaration without a name.
      named.push({ name: '(default)', fn: unwrap(node.declaration) });
      s.exports.set('default', '(default)');
    } else if (node.type === 'ExportDefaultDeclaration' && pluginInside(node.declaration)) {
      named.push({ name: '(default)', fn: pluginInside(node.declaration), wrapped: true });
      s.exports.set('default', '(default)');
    } else if (
      node.type === 'AssignmentExpression' &&
      isMember(node.left) &&
      (isFunction(unwrap(node.right)) || pluginInside(node.right))
    ) {
      const object = unwrap(node.left.object);
      const prop = propertyName(node.left);
      const wrapped = !isFunction(unwrap(node.right));
      const fn = wrapped ? pluginInside(node.right) : unwrap(node.right);
      if (object?.type === 'Identifier' && object.name === 'module' && prop === 'exports') {
        named.push({ name: '(default)', fn, wrapped });
        s.exports.set('default', '(default)');
      } else if (object?.type === 'Identifier' && object.name === 'exports' && prop) {
        named.push({ name: `(${prop})`, fn, wrapped });
        s.exports.set(prop, `(${prop})`);
      }
    }
  });
  for (const { name, fn, wrapped } of named) {
    const synthetic = pluginRouter(name, fn, globalAlias, wrapped === true);
    if (synthetic) s.paramRouters.set(name, synthetic);
  }

  const nest = readNest(path, ast, s.bindings, s.constants);
  if (nest) s.nest = nest;
  const found = readCalls(path, ast, text, s.bindings, s.constants, new Set(s.routers.keys()));
  s.calls = found.calls;
  s.callWrappers = found.wrappers;
  s.pendingCalls = found.pending;
  s.forwards = found.forwards;
  const empty =
    s.routers.size === 0 &&
    s.exports.size === 0 &&
    s.reexports.size === 0 &&
    !nest &&
    s.calls.length === 0 &&
    s.pendingCalls.length === 0 &&
    s.callWrappers.length === 0;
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
export function resolveRoutes(
  summaries: readonly FileSummary[],
  entries: readonly string[] = [],
): ScanRoute[] {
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
    ref.kind === 'name'
      ? named(file, ref.name)
      : ref.kind === 'module'
        ? exported(file, ref.source, ref.imported, 0)
        : undefined;

  const routers = new Map<string, RouterDef & { file: string }>();
  const edges = new Map<string, { child: string; prefixes: string[] | undefined; at: string }[]>();
  const mounted = new Set<string>();
  for (const summary of summaries) {
    for (const [name, router] of summary.routers) {
      routers.set(key(summary.path, name), { ...router, file: summary.path });
    }
  }
  // Files a command starts, such as `fastify start app.js`: the plugin they export is the app.
  for (const entry of entries) {
    const local = byPath.get(entry)?.exports.get('default');
    const target = local ? named(entry, local) : undefined;
    const router = target?.kind === 'router' ? routers.get(target.id) : undefined;
    if (router) router.app = true;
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
        if (ref.kind === 'folder') {
          // @fastify/autoload: every plugin file in the folder, at the prefix of its subfolder;
          // a folder named `_id` is the parameter `:id`.
          for (const plugin of summaries) {
            if (!plugin.path.startsWith(`${ref.folder}/`)) continue;
            if (/^autohooks\.[cm]?[jt]s$/.test(posix.basename(plugin.path))) continue;
            const local = plugin.exports.get('default');
            const target = local ? named(plugin.path, local) : undefined;
            if (target?.kind !== 'router') continue;
            const sub = posix.dirname(posix.relative(ref.folder, plugin.path));
            const folderPrefix =
              sub === '.' ? '' : sub.replace(/(^|\/)_([A-Za-z_$][\w$]*)/g, '$1:$2');
            link(
              parent,
              target.id,
              prefixes?.map((p) => joinRoute(p, folderPrefix)),
              at,
            );
          }
          continue;
        }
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
    inherited?: Framework,
  ) => {
    const def = routers.get(router);
    if (!def || seen.has(router)) return;
    visited.add(router);
    // A function handed a router without saying what kind is the kind of whatever mounts it.
    const framework = def.framework ?? inherited ?? 'express';
    const base = joinRoute(prefix, def.prefix);
    const summary = byPath.get(def.file);
    for (const route of summary?.routes ?? []) {
      if (key(def.file, route.router) !== router) continue;
      const full = joinRoute(base, route.path);
      // Express 5 writes `*name` and optional `{…}` parts: each route such a path stands for,
      // named. Everything else reads as Express 4 does.
      const shapes =
        framework === 'express' && hasExpress5Syntax(full)
          ? normalizeRoute(full, 'express5').map((each) => ({
              path: namedPath(each),
              canonical: each.path,
            }))
          : [{ path: displayPath(full), canonical: canonicalize(full, 'express') }];
      for (const shape of shapes) {
        found.push({
          method: route.method,
          path: shape.path,
          canonical: shape.canonical,
          framework,
          evidence: `${def.file}:${route.line}`,
          confidence: note ? 'inferred' : 'confirmed',
          ...(note ? { note } : {}),
          ...(unreadable ? { unreadablePrefix: unreadable } : {}),
        });
      }
    }
    const next = new Set(seen).add(router);
    for (const { child, prefixes: given, at } of edges.get(router) ?? []) {
      // A plugin wrapped in fastify-plugin ignores the prefix it is registered with.
      const prefixes = routers.get(child)?.ignoresMountPrefix ? [''] : given;
      const childNote = note ?? (prefixes === undefined ? UNREADABLE : undefined);
      const before = canonicalize(
        base,
        framework === 'express' && hasExpress5Syntax(base) ? 'express5' : 'express',
      );
      const childUnreadable =
        unreadable ??
        (prefixes === undefined ? { at, before: before === '/' ? '' : before } : undefined);
      for (const mountPrefix of prefixes ?? [''])
        emit(child, joinRoute(base, mountPrefix), childNote, childUnreadable, next, framework);
    }
  };

  for (const [id, router] of routers) {
    if (!mounted.has(id)) emit(id, '', router.app ? undefined : ORPHAN, undefined, new Set());
  }
  // Routers that only mount each other never meet an app; report them as unmounted.
  for (const id of routers.keys()) {
    if (!visited.has(id)) emit(id, '', ORPHAN, undefined, new Set());
  }

  found.push(...nestRoutes(summaries.flatMap((summary) => (summary.nest ? [summary.nest] : []))));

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
/**
 * Files that package.json scripts start with `fastify start app.js`: fastify-cli runs the plugin
 * they export as the app. A TypeScript project starts its build output (`dist/app.js`), so its
 * source (`src/app.ts`) is listed too.
 */
export function startedFiles(path: string, text: string): string[] {
  let scripts: unknown;
  try {
    scripts = (JSON.parse(text) as { scripts?: unknown }).scripts;
  } catch {
    return [];
  }
  if (!scripts || typeof scripts !== 'object') return [];
  const dir = posix.dirname(path);
  const files: string[] = [];
  for (const command of Object.values(scripts)) {
    if (typeof command !== 'string') continue;
    for (const match of command.matchAll(/\bfastify\s+start\b([^&|;]*)/g)) {
      const file = (match[1] ?? '').split(/\s+/).find((token) => /\.[cm]?[jt]s$/.test(token));
      if (!file) continue;
      const started = posix.normalize(posix.join(dir, file));
      files.push(started);
      if (/(^|\/)(dist|build)\//.test(started)) {
        files.push(started.replace(/(^|\/)(dist|build)\//, '$1src/').replace(/\.[cm]?js$/, '.ts'));
      }
    }
  }
  return files;
}

export class JsRoutesDetector implements Detector {
  readonly #summaries: FileSummary[] = [];
  readonly #entries: string[] = [];

  wants(path: string, language: Language | undefined): boolean {
    if (posix.basename(path) === 'package.json') return !isTestPath(path);
    const code = language?.id === 'typescript' || language?.id === 'javascript';
    // Tests start fake servers; their routes are not the project's.
    return code && !path.endsWith('.d.ts') && !isTestPath(path);
  }

  file({ path, text }: ScannedFile): void {
    if (posix.basename(path) === 'package.json') {
      this.#entries.push(...startedFiles(path, text));
      return;
    }
    if (!WORTH_PARSING.test(text)) return;
    const summary = summarize(path, text);
    if (summary) this.#summaries.push(summary);
  }

  routes(): ScanRoute[] {
    return resolveRoutes(this.#summaries, this.#entries);
  }

  /** Calls to APIs, in the order every scan gives them, wrappers followed across files. */
  calls(): ScanCall[] {
    const byPath = new Map(this.#summaries.map((summary) => [summary.path, summary]));
    const files = new Set(byPath.keys());
    /** The wrapper a name stands for: a function of this file, or one it imports. */
    const wrapperOf = (summary: FileSummary, name: string, depth = 0): CallWrapper | undefined => {
      const local = summary.callWrappers.find((w) => w.name === name);
      if (local || depth > 4) return local;
      const binding = summary.bindings.get(name);
      if (!binding?.source.startsWith('.')) return undefined;
      const target = byPath.get(resolveModule(summary.path, binding.source, files) ?? '');
      if (!target) return undefined;
      const exported = target.exports.get(binding.imported);
      if (exported) return wrapperOf(target, exported, depth + 1);
      const again = target.reexports.get(binding.imported);
      if (!again?.source.startsWith('.')) return undefined;
      const next = byPath.get(resolveModule(target.path, again.source, files) ?? '');
      const name2 = next?.exports.get(again.imported);
      return next && name2 ? wrapperOf(next, name2, depth + 1) : undefined;
    };
    // Wrappers of wrappers: postJson(path) → sendJson('POST', path) → fetch(path, { method }).
    for (let round = 0, grew = true; grew && round < 6; round++) {
      grew = false;
      for (const summary of this.#summaries) {
        for (const forward of summary.forwards) {
          if (summary.callWrappers.some((w) => w.name === forward.from)) continue;
          const wrapper = wrapperOf(summary, forward.callee);
          const derived = wrapper ? forwardedWrapper(forward, wrapper) : undefined;
          if (derived) {
            summary.callWrappers.push(derived);
            grew = true;
          }
        }
      }
    }
    const through = this.#summaries.flatMap((summary) =>
      summary.pendingCalls.flatMap((call) => {
        const wrapper = wrapperOf(summary, call.callee);
        const made = wrapper ? throughWrapper(summary.path, call, wrapper) : undefined;
        return made ? [made] : [];
      }),
    );
    return [...this.#summaries.flatMap((summary) => summary.calls), ...through].sort(
      (a, b) =>
        a.canonical.localeCompare(b.canonical) ||
        a.method.localeCompare(b.method) ||
        a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
    );
  }
}
