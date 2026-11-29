import { canonicalize, type ScanCall } from '@systemscope/spec';
import {
  isCall,
  isFunction,
  isMember,
  type Node,
  propertyName,
  stringOf,
  unwrap,
  walk,
} from './js-ast.ts';

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
/** Receivers that are API clients by name: `api.get('/users')`, `this.http.post(…)`. */
const CLIENT_NAMES =
  /^(?:\$?api|apiClient|client|http|httpClient|request|requests|fetcher|backend|server)$/i;

/** An import, as the JavaScript detector records it. */
interface Binding {
  source: string;
  imported: string;
}

/** A piece of a URL as the code writes it: text, or a value that is only known when it runs. */
export type Piece = { text: string } | { expr: string };

/** A function that calls an API with a URL it is given: `getJson(url)`, `sendJson(method, url)`. */
export interface CallWrapper {
  /** Its name in its file; `(default)` for an unnamed default export. */
  name: string;
  urlParam: number;
  /** The parameter that holds the method, when one does: `fetch(url, { method })`. */
  methodParam?: number;
  /** The method otherwise. */
  method: string;
  client: string;
  protocol: ScanCall['protocol'];
  /** What the URL starts with before the parameter: `${BASE}`, `/api`. */
  base: Piece[];
}

/** A call to a function that may turn out to be a wrapper, with what its arguments say. */
export interface PendingCall {
  callee: string;
  /** The URL pieces of its first arguments, where they can be read. */
  args: (Piece[] | undefined)[];
  /** Each argument's text when it is a string, for a method such as `'POST'`. */
  literals: (string | undefined)[];
  line: number;
}

/** A function that hands one of its parameters on to another function, maybe a wrapper. */
export interface ForwardingCall {
  /** The function that forwards, in this file. */
  from: string;
  callee: string;
  /** Which argument carries the parameter, and which parameter it is. */
  arg: number;
  param: number;
  /** What the argument puts before the parameter: `'/api' + path`. */
  base: Piece[];
  literals: (string | undefined)[];
  /** For each argument that is a parameter of `from`, its index: a method passed on. */
  params: number[];
}

/** What a file says about calls: the ones it makes, its wrappers, and calls to maybe-wrappers. */
export interface FileCalls {
  calls: ScanCall[];
  wrappers: CallWrapper[];
  pending: PendingCall[];
  forwards: ForwardingCall[];
}

/** Parameter names that hold a URL or path, rather than a value inside one. */
const URL_PARAM =
  /^(?:path|url|uri|endpoint|route|resource|href|input|target|pathname|apiPath|location)$/i;

/** A base as pieces: `${API_URL}` is a value, `https://api.x.com` text. */
function basePieces(base: string | undefined): Piece[] {
  if (!base) return [];
  const value = /^\$\{([\s\S]*)\}$/.exec(base);
  return value ? [{ expr: value[1] ?? '' }] : [{ text: base }];
}

/** The source text of an expression, for bases and parameter names. */
function textOf(node: Node, source: string): string {
  const value = unwrap(node);
  return typeof value?.start === 'number' ? source.slice(value.start, value.end) : '?';
}

/** A value's name as a parameter: `${user.id}` → `id`, `${encodeURIComponent(slug)}` → `slug`. */
function paramName(expr: string): string {
  const names = expr.match(/[A-Za-z_$][\w$]*/g) ?? [];
  const name = names
    .filter((n) => !/^(?:encodeURIComponent|encodeURI|String|toString|this|params|props)$/.test(n))
    .at(-1);
  return name ?? 'param';
}

/**
 * Splits a URL into its base (a host, or a value such as `import.meta.env.VITE_API_URL`) and its
 * path, with `{name}` where a value goes. Undefined when no part of the path is written out.
 */
export function urlParts(
  pieces: readonly Piece[],
): { path: string; base?: string; whole: boolean } | undefined {
  let base = '';
  let path = '';
  let started = false;
  let whole = true;
  for (const piece of pieces) {
    if ('expr' in piece) {
      if (!started) base += `\${${piece.expr}}`;
      else {
        // A value at the very end of the path may hold several segments: the path is a guess.
        path += `{${paramName(piece.expr)}}`;
      }
      continue;
    }
    let text = piece.text;
    if (!started) {
      const url = /^(?:https?|wss?):\/\/[^/?#]*/.exec(text);
      if (url) {
        base += url[0];
        text = text.slice(url[0].length);
      }
      if (text === '') continue;
      if (!text.startsWith('/')) {
        // `users` relative to the page, or `?x=1` after a base: only a path that starts with `/`.
        if (base === '' && /^[\w-]/.test(text)) whole = false;
        else if (!text.startsWith('/')) return undefined;
        text = `/${text}`;
      }
      started = true;
    }
    const query = text.search(/[?#]/);
    if (query !== -1) {
      path += text.slice(0, query);
      break;
    }
    path += text;
  }
  if (!started || !/[A-Za-z0-9_-]/.test(path.replace(/\{[^{}]*\}/g, ''))) return undefined;
  const last = pieces.at(-1);
  if (last && 'expr' in last && path.endsWith('}')) whole = false;
  return { path: path.replace(/\/{2,}/g, '/'), ...(base ? { base } : {}), whole };
}

/**
 * Reads the HTTP, WebSocket and event-stream calls in a parsed file: fetch, axios and its
 * instances, ky, ofetch and Nuxt's `$fetch`/`useFetch`, SWR, `new WebSocket`, `new EventSource`,
 * and API clients called with a path such as `api.get('/users')`.
 */
export function readCalls(
  path: string,
  ast: Node,
  source: string,
  bindings: ReadonlyMap<string, Binding>,
  constants: ReadonlyMap<string, string>,
  routers: ReadonlySet<string>,
): FileCalls {
  const calls: ScanCall[] = [];
  const wrappers: CallWrapper[] = [];
  const pending: PendingCall[] = [];
  const forwards: ForwardingCall[] = [];
  // Functions and their parameters: one that hands a parameter to a client is a wrapper.
  const functions: {
    name: string;
    params: string[];
    /** Parameters that default to `fetch`: `fetcher = fetch`, for testing. */
    fetchers: string[];
    start: number;
    end: number;
  }[] = [];
  walk(ast.program, (node) => {
    let name: string | undefined;
    let fn: Node | undefined;
    if (node.type === 'FunctionDeclaration' && node.id) {
      name = node.id.name;
      fn = node;
    } else if (
      node.type === 'VariableDeclarator' &&
      node.id?.type === 'Identifier' &&
      isFunction(unwrap(node.init))
    ) {
      name = node.id.name;
      fn = unwrap(node.init);
    } else if (
      node.type === 'ExportDefaultDeclaration' &&
      (isFunction(unwrap(node.declaration)) || node.declaration?.type === 'FunctionDeclaration')
    ) {
      name = node.declaration.id?.name ?? '(default)';
      fn = unwrap(node.declaration);
    }
    if (!name || !fn) return;
    const params = (fn.params ?? []).map((param: Node) => {
      const value = unwrap(param?.type === 'AssignmentPattern' ? param.left : param);
      return value?.type === 'Identifier' ? value.name : '';
    });
    const fetchers = (fn.params ?? []).flatMap((param: Node) => {
      if (param?.type !== 'AssignmentPattern') return [];
      const fallback = unwrap(param.right);
      const isFetch =
        (fallback?.type === 'Identifier' && fallback.name === 'fetch') ||
        (isMember(fallback) && propertyName(fallback) === 'fetch');
      const value = unwrap(param.left);
      return isFetch && value?.type === 'Identifier' ? [value.name] : [];
    });
    functions.push({ name, params, fetchers, start: fn.start, end: fn.end });
  });
  const enclosing = (node: Node) =>
    functions
      .filter((f) => f.start <= node.start && node.end <= f.end)
      .sort((a, b) => b.start - a.start)[0];
  const locals = new Map<string, Node>();
  const instances = new Map<string, { client: string; base?: string }>();
  walk(ast.program, (node) => {
    if (node.type !== 'VariableDeclarator' || node.id?.type !== 'Identifier' || !node.init) return;
    locals.set(node.id.name, node.init);
    // const api = axios.create({ baseURL }), ky.create({ prefixUrl }), ofetch.create({ baseURL }).
    const init = unwrap(node.init);
    if (isCall(init) && isMember(init.callee)) {
      const name = propertyName(init.callee);
      const object = unwrap(init.callee.object);
      const library = object?.type === 'Identifier' ? bindings.get(object.name)?.source : undefined;
      if (
        (name === 'create' || name === 'extend') &&
        library &&
        ['axios', 'ky', 'ofetch', 'redaxios'].includes(library)
      ) {
        const options = unwrap(init.arguments[0]);
        const key = options?.properties?.find((p: Node) =>
          ['baseURL', 'prefixUrl', 'baseUrl'].includes(p.key?.name ?? p.key?.value),
        );
        const base = key ? (stringOf(key.value) ?? `\${${textOf(key.value, source)}}`) : undefined;
        instances.set(node.id.name, { client: library, ...(base ? { base } : {}) });
      }
    }
  });

  /** The pieces of a URL expression: literals, templates, `+`, constants, and local consts. */
  const piecesOf = (node: Node, depth = 0): Piece[] | undefined => {
    const value = unwrap(node);
    if (!value || depth > 4) return undefined;
    const literal = stringOf(value);
    if (literal !== undefined) return [{ text: literal }];
    if (value.type === 'TemplateLiteral') {
      const pieces: Piece[] = [];
      value.quasis.forEach((quasi: Node, index: number) => {
        pieces.push({ text: quasi.value.cooked ?? '' });
        const expression = value.expressions[index];
        if (expression)
          pieces.push(
            ...(piecesOf(expression, depth + 1) ?? [{ expr: textOf(expression, source) }]),
          );
      });
      return pieces;
    }
    if (value.type === 'BinaryExpression' && value.operator === '+') {
      return [
        ...(piecesOf(value.left, depth + 1) ?? [{ expr: textOf(value.left, source) }]),
        ...(piecesOf(value.right, depth + 1) ?? [{ expr: textOf(value.right, source) }]),
      ];
    }
    if (value.type === 'Identifier') {
      const constant = constants.get(value.name);
      if (constant !== undefined) return [{ text: constant }];
      const local = locals.get(value.name);
      if (local && unwrap(local) !== value) return piecesOf(local, depth + 1);
    }
    // new URL('/x', base)
    if (value.type === 'NewExpression' && value.callee?.name === 'URL') {
      const first = piecesOf(value.arguments[0], depth + 1);
      return first;
    }
    return undefined;
  };
  const optionMethod = (options: Node): string | undefined => {
    const value = unwrap(options);
    const method = value?.properties?.find((p: Node) => (p.key?.name ?? p.key?.value) === 'method');
    if (!method) return undefined;
    return stringOf(method.value)?.toUpperCase() ?? 'ALL';
  };
  /** The node an options object gives as its method: `{ method }`, `{ method: verb }`. */
  const methodNodeOf = (options: Node): Node =>
    unwrap(options)?.properties?.find((p: Node) => (p.key?.name ?? p.key?.value) === 'method')
      ?.value;
  /** A URL that ends with a parameter of `params`: its index, and the pieces before it. */
  const wrapped = (
    url: Node,
    params: readonly string[],
  ): { index: number; base: Piece[] } | undefined => {
    const value = unwrap(url);
    const at = (node: Node) => {
      const name = unwrap(node);
      return name?.type === 'Identifier' ? params.indexOf(name.name) : -1;
    };
    if (value?.type === 'Identifier') {
      const index = at(value);
      return index >= 0 ? { index, base: [] } : undefined;
    }
    /** A parameter after a real path is a value in it (`/products/${id}`), unless named as a URL. */
    const isUrl = (index: number, before: Piece[]) =>
      URL_PARAM.test(params[index] ?? '') || urlParts([...before, { text: '/x' }])?.path === '/x';
    if (value?.type === 'TemplateLiteral') {
      const last = value.expressions.at(-1);
      const index = last ? at(last) : -1;
      if (index < 0 || (value.quasis.at(-1)?.value.cooked ?? '') !== '') return undefined;
      const base: Piece[] = [];
      value.quasis.slice(0, -1).forEach((quasi: Node, i: number) => {
        base.push({ text: quasi.value.cooked ?? '' });
        const expression = value.expressions[i];
        if (expression && i < value.expressions.length - 1) {
          base.push(...(piecesOf(expression) ?? [{ expr: textOf(expression, source) }]));
        }
      });
      return isUrl(index, base) ? { index, base } : undefined;
    }
    if (value?.type === 'BinaryExpression' && value.operator === '+') {
      const index = at(value.right);
      if (index < 0) return undefined;
      const base = piecesOf(value.left) ?? [{ expr: textOf(value.left, source) }];
      return isUrl(index, base) ? { index, base } : undefined;
    }
    return undefined;
  };
  const add = (
    node: Node,
    url: Node,
    method: string,
    client: string,
    protocol: ScanCall['protocol'],
    sure: boolean,
    base?: string,
    methodNode?: Node,
  ) => {
    // A function that hands its own parameter on as the URL is a wrapper, not a call.
    const fn = enclosing(node);
    const wrapper = fn ? wrapped(url, fn.params) : undefined;
    if (fn && wrapper) {
      const named = unwrap(methodNode);
      const methodParam = named?.type === 'Identifier' ? fn.params.indexOf(named.name) : -1;
      wrappers.push({
        name: fn.name,
        urlParam: wrapper.index,
        ...(methodParam >= 0 ? { methodParam } : {}),
        method,
        client,
        protocol,
        base: [...basePieces(base), ...wrapper.base],
      });
      return;
    }
    const pieces = piecesOf(url);
    const parts = pieces ? urlParts(pieces) : undefined;
    if (!parts) return;
    const display = parts.path.replace(/\/$/, '') || '/';
    const fullBase = [base, parts.base].filter(Boolean).join('');
    calls.push({
      method,
      path: display,
      canonical: canonicalize(display, 'openapi'),
      client,
      protocol,
      evidence: `${path}:${node.loc?.start.line ?? 0}`,
      ...(fullBase ? { base: fullBase } : {}),
      confidence: sure && parts.whole ? 'confirmed' : 'inferred',
    });
  };
  const libraryOf = (name: string) => bindings.get(name)?.source;

  walk(ast.program, (node) => {
    if (node.type === 'NewExpression' && node.callee?.type === 'Identifier') {
      if (node.callee.name === 'WebSocket')
        add(node, node.arguments[0], 'GET', 'websocket', 'websocket', true);
      if (node.callee.name === 'EventSource')
        add(node, node.arguments[0], 'GET', 'eventsource', 'sse', true);
      return;
    }
    if (!isCall(node)) return;
    const callee = unwrap(node.callee);
    const args: Node[] = node.arguments;
    // fetch(url, { method }), $fetch, ofetch, useFetch, useSWR.
    if (callee?.type === 'Identifier') {
      const name = callee.name;
      const library = libraryOf(name);
      const fetcher = enclosing(node)?.fetchers.includes(name) ?? false;
      if (
        name === 'fetch' ||
        fetcher ||
        name === '$fetch' ||
        name === 'useFetch' ||
        name === 'useLazyFetch' ||
        (library === 'ofetch' && name === 'ofetch')
      ) {
        add(
          node,
          args[0],
          optionMethod(args[1]) ?? 'GET',
          name === 'fetch' || fetcher ? 'fetch' : 'ofetch',
          'http',
          true,
          undefined,
          methodNodeOf(args[1]),
        );
      } else if (name === 'useSWR' || name === 'useSWRImmutable') {
        add(node, args[0], 'GET', 'swr', 'http', true);
      } else if (library === 'axios' || library === 'redaxios') {
        // axios(url, config) or axios({ url, method })
        const config =
          unwrap(args[0])?.type === 'ObjectExpression' ? unwrap(args[0]) : unwrap(args[1]);
        const url =
          unwrap(args[0])?.type === 'ObjectExpression'
            ? config?.properties?.find((p: Node) => (p.key?.name ?? p.key?.value) === 'url')?.value
            : args[0];
        add(
          node,
          url,
          optionMethod(config) ?? 'GET',
          'axios',
          'http',
          true,
          undefined,
          methodNodeOf(config),
        );
      } else if (library === 'ky') {
        add(
          node,
          args[0],
          optionMethod(args[1]) ?? 'GET',
          'ky',
          'http',
          true,
          undefined,
          methodNodeOf(args[1]),
        );
      } else if (instances.has(name)) {
        const instance = instances.get(name);
        add(
          node,
          args[0],
          optionMethod(args[1]) ?? 'GET',
          instance?.client ?? 'client',
          'http',
          true,
          instance?.base,
          methodNodeOf(args[1]),
        );
      } else {
        // A parameter handed on: if the callee is a wrapper, so is this function.
        const fn = enclosing(node);
        if (fn) {
          for (const [index, arg] of args.slice(0, 4).entries()) {
            const forwarded = wrapped(arg, fn.params);
            if (!forwarded) continue;
            forwards.push({
              from: fn.name,
              callee: name,
              arg: index,
              param: forwarded.index,
              base: forwarded.base,
              literals: args.slice(0, 4).map((a) => stringOf(unwrap(a))),
              params: args.slice(0, 4).map((a) => {
                const value = unwrap(a);
                return value?.type === 'Identifier' ? fn.params.indexOf(value.name) : -1;
              }),
            });
          }
        }
        // Maybe a wrapper of this file or another: kept with what its arguments say.
        const pieces = args.slice(0, 4).map((arg) => piecesOf(arg));
        if (pieces.some((p) => p?.some((piece) => 'text' in piece && piece.text.includes('/')))) {
          pending.push({
            callee: name,
            args: pieces,
            literals: args.slice(0, 4).map((arg) => stringOf(unwrap(arg))),
            line: node.loc?.start.line ?? 0,
          });
        }
      }
      return;
    }
    if (!isMember(callee)) return;
    const method = propertyName(callee);
    if (!method || (!VERBS.has(method) && method !== 'request')) return;
    const object = unwrap(callee.object);
    const receiver =
      object?.type === 'Identifier'
        ? object.name
        : isMember(object)
          ? propertyName(object)
          : object?.type === 'ThisExpression'
            ? undefined
            : undefined;
    if (!receiver || routers.has(receiver)) return;
    // A function as the last argument registers a route; it does not make a call.
    if (isFunction(unwrap(args.at(-1)))) return;
    const library = object?.type === 'Identifier' ? libraryOf(object.name) : undefined;
    const instance = instances.get(receiver);
    if (method === 'request') {
      const config = unwrap(args[0]);
      const url = config?.properties?.find(
        (p: Node) => (p.key?.name ?? p.key?.value) === 'url',
      )?.value;
      if (library === 'axios' || instance)
        add(node, url, optionMethod(config) ?? 'GET', 'axios', 'http', true, instance?.base);
      return;
    }
    const verb = method.toUpperCase();
    if (library && ['axios', 'ky', 'redaxios', 'superagent'].includes(library)) {
      add(node, args[0], verb, library, 'http', true);
    } else if (instance) {
      add(node, args[0], verb, instance.client, 'http', true, instance.base);
    } else if (CLIENT_NAMES.test(receiver) || (library?.startsWith('.') ?? false)) {
      // A client of the project's own, called with a path: likely, not certain.
      const first =
        stringOf(unwrap(args[0])) ??
        (unwrap(args[0])?.type === 'TemplateLiteral' ? '/' : undefined);
      if (first?.startsWith('/')) add(node, args[0], verb, 'client', 'http', false);
    }
  });
  return { calls, wrappers, pending, forwards };
}

/** The wrapper a forwarding function becomes when its callee is `wrapper`, or undefined. */
export function forwardedWrapper(
  forward: ForwardingCall,
  wrapper: CallWrapper,
): CallWrapper | undefined {
  if (wrapper.urlParam !== forward.arg) return undefined;
  let method = wrapper.method;
  let methodParam: number | undefined;
  if (wrapper.methodParam !== undefined) {
    const literal = forward.literals[wrapper.methodParam];
    const passed = forward.params[wrapper.methodParam] ?? -1;
    if (literal) method = literal.toUpperCase();
    else if (passed >= 0) methodParam = passed;
    else method = 'ALL';
  }
  return {
    name: forward.from,
    urlParam: forward.param,
    ...(methodParam !== undefined ? { methodParam } : {}),
    method,
    client: wrapper.client,
    protocol: wrapper.protocol,
    base: [...wrapper.base, ...forward.base],
  };
}

/**
 * The call a pending call makes through its wrapper: the URL argument after the wrapper's base,
 * with the method from its argument or its own. Undefined when the URL cannot be read.
 */
export function throughWrapper(
  path: string,
  call: PendingCall,
  wrapper: CallWrapper,
): ScanCall | undefined {
  const url = call.args[wrapper.urlParam];
  if (!url) return undefined;
  const parts = urlParts([...wrapper.base, ...url]);
  if (!parts) return undefined;
  const display = parts.path.replace(/\/$/, '') || '/';
  const method =
    wrapper.methodParam !== undefined
      ? (call.literals[wrapper.methodParam]?.toUpperCase() ?? 'ALL')
      : wrapper.method;
  return {
    method,
    path: display,
    canonical: canonicalize(display, 'openapi'),
    client: wrapper.client,
    protocol: wrapper.protocol,
    evidence: `${path}:${call.line}`,
    ...(parts.base ? { base: parts.base } : {}),
    confidence: parts.whole ? 'confirmed' : 'inferred',
  };
}
