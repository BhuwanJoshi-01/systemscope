/** Helpers for reading the trees @babel/parser makes of JavaScript and TypeScript. */

import type { NormalizedRoute } from '@systemscope/spec';

// The parser's tree is walked generically; every step checks `type`.
// biome-ignore lint/suspicious/noExplicitAny: Babel's AST is checked by `type` at every step.
export type Node = any;

const WRAPPERS = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'ParenthesizedExpression',
  'TSTypeAssertion',
]);

/** Drops TypeScript wrappers: `x as Router`, `x!`, `x satisfies T`, `(x)`. */
export function unwrap(node: Node): Node {
  let current = node;
  while (current && WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

/** A string written as a plain literal or a template without `${}`. */
export function stringOf(node: Node): string | undefined {
  const value = unwrap(node);
  if (value?.type === 'StringLiteral') return value.value;
  if (value?.type === 'TemplateLiteral' && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

export const propertyName = (member: Node): string | undefined =>
  !member.computed && member.property?.type === 'Identifier'
    ? member.property.name
    : stringOf(member.property);

export const isMember = (node: Node) =>
  node?.type === 'MemberExpression' || node?.type === 'OptionalMemberExpression';
export const isCall = (node: Node) =>
  node?.type === 'CallExpression' || node?.type === 'OptionalCallExpression';
export const isFunction = (node: Node) =>
  node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';

/** `require('x')`, and `import('x')`. */
export function requireSource(node: Node): string | undefined {
  const value = unwrap(node);
  if (isCall(value) && value.callee?.type === 'Identifier' && value.callee.name === 'require') {
    return stringOf(value.arguments[0]);
  }
  if (value?.type === 'ImportExpression') return stringOf(value.source);
  if (isCall(value) && value.callee?.type === 'Import') return stringOf(value.arguments[0]);
  return undefined;
}

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'leadingComments', 'trailingComments', 'extra']);

/** Calls `visit` for every node of the tree, parents before children. */
export function walk(node: Node, visit: (node: Node) => void): void {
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

/**
 * True for a path written in Express 5's syntax: `*name` for the rest of the path, or `{…}` for
 * a part that may be left out. A brace right after a parameter (`:id{[0-9]+}`) is Hono's pattern
 * for that parameter, not a group.
 */
export function hasExpress5Syntax(path: string): boolean {
  if (/\*[A-Za-z_$]/.test(path)) return true;
  return path.replace(/:[A-Za-z_$][\w$]*\{[^{}]*\}/g, '').includes('{');
}

/**
 * A normalised route as the manifest writes it, its parameters named: `/users/{}` with `id` is
 * `/users/{id}`, and a catch-all is `{*name}`.
 */
export function namedPath(route: NormalizedRoute): string {
  let at = 0;
  return route.path.replace(/\{\*?\}/g, (slot) => {
    const name = route.params[at++] ?? 'value';
    if (slot === '{*}') return `{*${name === '*' ? 'rest' : name}}`;
    return `{${name}}`;
  });
}

/** Express and Koa write parameters as `:id`; the manifest writes `{id}`. */
export function displayPath(path: string): string {
  return path
    .replace(/:([A-Za-z_$][\w$]*)(?:\((?:[^()]|\([^()]*\))*\))?\??/g, '{$1}')
    .replace(/\/\*$/, '/{*}');
}
