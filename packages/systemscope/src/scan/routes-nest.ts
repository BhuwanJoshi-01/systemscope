import { posix } from 'node:path';
import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import {
  displayPath,
  isCall,
  isMember,
  type Node,
  propertyName,
  stringOf,
  unwrap,
  walk,
} from './js-ast.ts';

/** NestJS's route decorators, and the method each one answers. */
const VERBS: Record<string, string> = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
  Options: 'OPTIONS',
  Head: 'HEAD',
  Search: 'SEARCH',
  All: 'ALL',
};

/** The versions a controller or route answers under; `neutral` is VERSION_NEUTRAL: no version. */
type Version = string[] | 'neutral';

interface NestRoute {
  method: string;
  /** Undefined when the decorator's path cannot be read. */
  paths: string[] | undefined;
  version: Version | undefined;
  line: number;
}

interface NestController {
  name: string;
  line: number;
  paths: string[] | undefined;
  version: Version | undefined;
  routes: NestRoute[];
}

/** What one file says about NestJS: its controllers, and how its app is set up. */
export interface NestFile {
  path: string;
  controllers: NestController[];
  /** `app.setGlobalPrefix('api', { exclude })`; `value` is undefined when it cannot be read. */
  prefixes: { value: string | undefined; exclude: string[]; line: number }[];
  /** `app.enableVersioning({ type: VersioningType.URI, prefix, defaultVersion })`. */
  versioning: { prefix: string; defaultVersion: Version | undefined }[];
  /** The file registers RouterModule, which adds prefixes per module. */
  routerModule: boolean;
}

/** An import, as the JavaScript detector records it. */
interface Binding {
  source: string;
  imported: string;
}

/**
 * Reads NestJS controllers (`@Controller('users')` with `@Get(':id')` on its methods), the
 * global prefix, URI versioning and RouterModule from a parsed file. Undefined when the file
 * has none of them.
 */
export function readNest(
  path: string,
  ast: Node,
  bindings: ReadonlyMap<string, Binding>,
  constants: ReadonlyMap<string, string>,
): NestFile | undefined {
  const file: NestFile = {
    path,
    controllers: [],
    prefixes: [],
    versioning: [],
    routerModule: false,
  };
  /** The name a decorator has in @nestjs/common: `Get` for `@Get()`, even when imported as another. */
  const nestName = (decorator: Node): string | undefined => {
    const value = unwrap(decorator?.expression ?? decorator);
    const callee = unwrap(isCall(value) ? value.callee : value);
    if (callee?.type !== 'Identifier') return undefined;
    const binding = bindings.get(callee.name);
    return binding?.source === '@nestjs/common' ? binding.imported : undefined;
  };
  const argument = (decorator: Node): Node => {
    const value = unwrap(decorator?.expression ?? decorator);
    return isCall(value) ? unwrap(value.arguments[0]) : undefined;
  };
  const pathOf = (node: Node): string | undefined => {
    const value = unwrap(node);
    return value?.type === 'Identifier' ? constants.get(value.name) : stringOf(value);
  };
  /** A decorator's paths: none given is the root; an array gives several. */
  const pathsOf = (node: Node): string[] | undefined => {
    const value = unwrap(node);
    if (value === undefined || value === null) return [''];
    if (value.type === 'ArrayExpression') {
      const items = value.elements.map(pathOf);
      return items.every((item: string | undefined) => item !== undefined) ? items : undefined;
    }
    const single = pathOf(value);
    return single === undefined ? undefined : [single];
  };
  const versionOf = (node: Node): Version | undefined => {
    const value = unwrap(node);
    if (value === undefined || value === null) return undefined;
    if (value.type === 'Identifier' && bindings.get(value.name)?.imported === 'VERSION_NEUTRAL') {
      return 'neutral';
    }
    const paths = pathsOf(value);
    return paths && paths.length > 0 ? paths : undefined;
  };
  const option = (object: Node, key: string): Node =>
    object?.type === 'ObjectExpression'
      ? object.properties.find((p: Node) => p.key?.name === key || p.key?.value === key)?.value
      : undefined;

  walk(ast.program, (node) => {
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      const controller = (node.decorators ?? []).find((d: Node) => nestName(d) === 'Controller');
      if (!controller) return;
      const given = argument(controller);
      const isOptions = given?.type === 'ObjectExpression';
      const routes: NestRoute[] = [];
      for (const member of node.body?.body ?? []) {
        if (member.type !== 'ClassMethod' && member.type !== 'ClassPrivateMethod') continue;
        const decorators: Node[] = member.decorators ?? [];
        const version = decorators.find((d) => nestName(d) === 'Version');
        for (const decorator of decorators) {
          const method = VERBS[nestName(decorator) ?? ''];
          if (!method) continue;
          routes.push({
            method,
            paths: pathsOf(argument(decorator)),
            version: version ? versionOf(argument(version)) : undefined,
            line: decorator.loc?.start.line ?? member.loc?.start.line ?? 0,
          });
        }
      }
      file.controllers.push({
        name: node.id?.name ?? '(anonymous)',
        line: controller.loc?.start.line ?? node.loc?.start.line ?? 0,
        paths: isOptions ? pathsOf(option(given, 'path')) : pathsOf(given),
        version: isOptions ? versionOf(option(given, 'version')) : undefined,
        routes,
      });
      return;
    }
    if (!isCall(node) || !isMember(node.callee)) return;
    const name = propertyName(node.callee);
    if (name === 'setGlobalPrefix') {
      const exclude = option(unwrap(node.arguments[1]), 'exclude');
      const excluded =
        unwrap(exclude)?.type === 'ArrayExpression'
          ? unwrap(exclude)
              .elements.map((item: Node) =>
                unwrap(item)?.type === 'ObjectExpression'
                  ? pathOf(option(unwrap(item), 'path'))
                  : pathOf(item),
              )
              .filter((item: string | undefined) => item !== undefined)
          : [];
      file.prefixes.push({
        value: pathOf(node.arguments[0]),
        exclude: excluded,
        line: node.loc?.start.line ?? 0,
      });
    } else if (name === 'enableVersioning') {
      const options = unwrap(node.arguments[0]);
      const type = unwrap(option(options, 'type'));
      const uri = isMember(type) ? propertyName(type) === 'URI' : stringOf(type) === 'uri';
      if (!uri) return;
      const prefix = unwrap(option(options, 'prefix'));
      file.versioning.push({
        prefix: prefix?.type === 'BooleanLiteral' && !prefix.value ? '' : (pathOf(prefix) ?? 'v'),
        defaultVersion: versionOf(option(options, 'defaultVersion')),
      });
    } else if (
      (name === 'register' || name === 'forRoutes') &&
      unwrap(node.callee.object)?.type === 'Identifier' &&
      bindings.get(unwrap(node.callee.object).name)?.imported === 'RouterModule'
    ) {
      file.routerModule = true;
    }
  });
  const found =
    file.controllers.length > 0 ||
    file.prefixes.length > 0 ||
    file.versioning.length > 0 ||
    file.routerModule;
  return found ? file : undefined;
}

const UNREADABLE_PREFIX = 'Its global prefix is one the scan cannot read.';
const UNREADABLE_PATH = 'Its controller path is one the scan cannot read.';
const UNREADABLE_BOTH = 'Its global prefix and controller path are ones the scan cannot read.';
const ROUTER_MODULE =
  'The app uses RouterModule, which can add a prefix per module that the scan does not read yet.';

/** How many leading path characters two files share, by whole folders. */
function sharedFolders(a: string, b: string): number {
  const x = posix.dirname(a).split('/');
  const y = posix.dirname(b).split('/');
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n += 1;
  return n;
}

/**
 * Every controller's routes, full paths included: the global prefix and URI version of the app
 * whose setup sits nearest the controller (a monorepo has several), then the controller's path,
 * then the route's.
 */
export function nestRoutes(files: readonly NestFile[]): ScanRoute[] {
  const prefixes = files.flatMap((f) => f.prefixes.map((p) => ({ ...p, file: f.path })));
  const versionings = files.flatMap((f) => f.versioning.map((v) => ({ ...v, file: f.path })));
  const routerModule = files.some((f) => f.routerModule);
  const nearest = <T extends { file: string }>(items: T[], to: string): T | undefined =>
    [...items].sort((a, b) => sharedFolders(b.file, to) - sharedFolders(a.file, to))[0];

  const found: ScanRoute[] = [];
  for (const file of files) {
    for (const controller of file.controllers) {
      const prefix = nearest(prefixes, file.path);
      const versioning = nearest(versionings, file.path);
      for (const route of controller.routes) {
        if (route.paths === undefined) continue;
        const versions = route.version ?? controller.version ?? versioning?.defaultVersion;
        const segments =
          versioning && versions && versions !== 'neutral'
            ? versions.map((v) => `${versioning.prefix}${v}`)
            : [''];
        for (const own of controller.paths ?? ['']) {
          for (const path of route.paths) {
            const local = joinRoute(own, path);
            const excluded = prefix?.exclude.some(
              (e) => canonicalize(joinRoute(e), 'express') === canonicalize(local, 'express'),
            );
            const global = excluded ? '' : (prefix?.value ?? '');
            const unreadable = prefix !== undefined && prefix.value === undefined && !excluded;
            const pathUnknown = controller.paths === undefined;
            const note =
              pathUnknown && unreadable
                ? UNREADABLE_BOTH
                : pathUnknown
                  ? UNREADABLE_PATH
                  : unreadable
                    ? UNREADABLE_PREFIX
                    : routerModule
                      ? ROUTER_MODULE
                      : undefined;
            for (const segment of segments) {
              const full = joinRoute(global, segment, local);
              // Where the path the scan cannot read is set, and what comes before it.
              const before = canonicalize(joinRoute(global, segment), 'express');
              // Each controller's unknown path is its own, so it is set at the controller,
              // even when the global prefix before it is unknown too.
              const where = pathUnknown
                ? {
                    at: `${file.path}:${controller.line}`,
                    before: unreadable || before === '/' ? '' : before,
                  }
                : unreadable && prefix
                  ? { at: `${prefix.file}:${prefix.line}`, before: '' }
                  : undefined;
              found.push({
                method: route.method,
                path: displayPath(full),
                canonical: canonicalize(full, 'express'),
                framework: 'nestjs',
                evidence: `${file.path}:${route.line}`,
                confidence: note ? 'inferred' : 'confirmed',
                ...(note ? { note } : {}),
                ...(where ? { unreadablePrefix: where } : {}),
              });
            }
          }
        }
      }
    }
  }
  return found;
}
