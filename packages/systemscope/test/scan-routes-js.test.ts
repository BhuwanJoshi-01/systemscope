import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { isTestPath } from '../src/scan/files.ts';
import { resolveModule, startedFiles } from '../src/scan/routes-js.ts';
import { scanProject } from '../src/scan/scan.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));

/** Routes as one readable line each: method, path, evidence, and whether it was inferred. */
async function routes(dir: string): Promise<string[]> {
  const result = await scanProject(dir);
  return result.routes.map(
    (r) => `${r.method} ${r.path} ${r.evidence}${r.confidence === 'inferred' ? ' (inferred)' : ''}`,
  );
}

describe('Express', () => {
  it('follows named routers through nested mounts, middleware and multi-line calls', async () => {
    expect(await routes(join(FIXTURES, 'express'))).toEqual([
      'GET /health src/routes/health.ts:4',
      'GET /stats src/routes/admin.ts:5 (inferred)',
      'POST /v1/auth/login src/routes/auth.ts:6',
      'DELETE /v1/auth/session src/routes/auth.ts:17',
      'GET /v1/auth/session src/routes/auth.ts:16',
      'GET /v1/members src/routes/users.ts:5',
      'GET /v1/members/{id} src/routes/users.ts:6',
      'PATCH /v1/members/{id} src/routes/users.ts:7',
      'ALL /v1/members/{id}/files/{*} src/routes/users.ts:8',
      'GET /v1/users src/routes/users.ts:5',
      'GET /v1/users/{id} src/routes/users.ts:6',
      'PATCH /v1/users/{id} src/routes/users.ts:7',
      'ALL /v1/users/{id}/files/{*} src/routes/users.ts:8',
    ]);
  });

  it('gives canonical paths for matching, and says why a route is only inferred', async () => {
    const result = await scanProject(join(FIXTURES, 'express'));
    const login = result.routes.find((r) => r.path === '/v1/users/{id}' && r.method === 'GET');
    expect(login).toMatchObject({
      canonical: '/v1/users/{}',
      framework: 'express',
      confidence: 'confirmed',
    });
    expect(result.routes.find((r) => r.path === '/stats')?.note).toBe(
      'Its router is not mounted anywhere the scan could follow.',
    );
  });
});

describe('Hono and Koa', () => {
  it('follows Hono base paths and route() mounts', async () => {
    expect(await routes(join(FIXTURES, 'hono'))).toEqual([
      'GET /api src/index.ts:6',
      'POST /api/books src/books.ts:6',
      'GET /api/books/{id} src/books.ts:5',
    ]);
  });

  it('follows Koa router prefixes and routes() mounts', async () => {
    expect(await routes(join(FIXTURES, 'koa'))).toEqual([
      'POST /v2/items src/server.js:10',
      'GET /v2/items/{id} src/server.js:7',
    ]);
  });
});

describe('harder mounts', () => {
  const made: string[] = [];
  afterAll(async () => {
    for (const dir of made) await rm(dir, { recursive: true, force: true });
  });

  async function project(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'ss-routes-'));
    made.push(dir);
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    return dir;
  }

  it('reads Express 5 paths: named wildcards, and each route an optional part stands for', async () => {
    const dir = await project({
      'package.json': '{ "dependencies": { "express": "^5.1.0" } }',
      'src/app.js': [
        "import express from 'express';",
        'const app = express();',
        "app.get('/files/*splat', (req, res) => res.end());",
        "app.get('/users{/:id}', (req, res) => res.end());",
        "app.get('/docs{/*rest}', (req, res) => res.end());",
        "app.get('/old/*', (req, res) => res.end());",
        'app.listen(3000);',
      ].join('\n'),
    });
    const result = await scanProject(dir);
    expect(result.routes.map((r) => `${r.method} ${r.path} ${r.canonical}`)).toEqual([
      'GET /docs /docs',
      'GET /docs/{*rest} /docs/{*}',
      'GET /files/{*splat} /files/{*}',
      // Express 4's bare star reads as it always did.
      'GET /old/{*} /old/{*}',
      'GET /users /users',
      'GET /users/{id} /users/{}',
    ]);
  });

  it('reads prefixes from constants, here or imported, and skips middleware of every kind', async () => {
    const dir = await project({
      'src/config.ts': "export const API = '/api';\n",
      'src/app.ts': [
        "import express from 'express';",
        "import cors from 'cors';",
        "import { API } from './config';",
        "import * as routes from './routes';",
        "import { authenticate } from './auth';",
        'const app = express();',
        "const V2 = '/v2';",
        'app.use(API, cors(), routes.orders);',
        'app.use(V2, authenticate, routes.orders);',
        'app.use(cors, routes.health);',
        'app.use(authenticate, routes.health);',
        'app.use(process.env.PREFIX, routes.reports);',
        'const prefix = loadPrefix();',
        'app.use(prefix, routes.reports);',
        'function loadPrefix() { return "/x"; }',
      ].join('\n'),
      'src/auth.ts': 'export const authenticate = (req, res, next) => next();\n',
      'src/routes/index.ts': [
        "export { orders } from './orders';",
        "export { default as health } from './health';",
        "export { reports } from './reports';",
      ].join('\n'),
      'src/routes/reports.ts': [
        "import { Router } from 'express';",
        'export const reports = Router();',
        "reports.get('/reports', (req, res) => res.json([]));",
      ].join('\n'),
      'src/routes/orders.ts': [
        "import { Router } from 'express';",
        'export const orders = Router();',
        "orders.get('/orders', (req, res) => res.json([]));",
      ].join('\n'),
      'src/routes/health.ts': [
        "import { Router } from 'express';",
        'const health = Router();',
        "health.get('/health', (req, res) => res.send('ok'));",
        'export default health;',
      ].join('\n'),
    });
    expect(await routes(dir)).toEqual([
      'GET /api/orders src/routes/orders.ts:3',
      'GET /health src/routes/health.ts:3',
      'GET /reports src/routes/reports.ts:3 (inferred)',
      'GET /v2/orders src/routes/orders.ts:3',
    ]);
    const result = await scanProject(dir);
    expect(result.routes.find((r) => r.confidence === 'inferred')).toMatchObject({
      note: 'It is mounted at a prefix the scan cannot read.',
      // Where the prefix is set, so drift can read it from the map instead.
      unreadablePrefix: { at: 'src/app.ts:12', before: '' },
    });
  });

  it('survives routers that mount each other, and files that do not parse', async () => {
    const dir = await project({
      'a.js': [
        "const { Router } = require('express');",
        "const b = require('./b');",
        'const a = Router();',
        "a.get('/a', (req, res) => res.end());",
        "a.use('/b', b);",
        'module.exports = a;',
      ].join('\n'),
      'b.js': [
        "const { Router } = require('express');",
        "const a = require('./a');",
        'const b = Router();',
        "b.get('/b', (req, res) => res.end());",
        "b.use('/a', a);",
        'module.exports = b;',
      ].join('\n'),
      'broken.ts': "import express from 'express';\nconst app = express(\napp.get('/x', h);\n",
    });
    const found = await routes(dir);
    expect(found).toContain('GET /a a.js:4 (inferred)');
    expect(found).toContain('GET /b/b b.js:4 (inferred)');
  });
});

describe('routers handed to functions', () => {
  const made: string[] = [];
  afterAll(async () => {
    for (const dir of made) await rm(dir, { recursive: true, force: true });
  });

  it('follows a router handed to an anonymous default-exported function', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-routes-fn-'));
    made.push(dir);
    const files: Record<string, string> = {
      'src/app.js': [
        "import express from 'express';",
        "import routes from './routes.js';",
        'const app = express();',
        'routes(app);',
      ].join('\n'),
      'src/routes.js': [
        'export default function (app) {',
        "  app.get('/items', (req, res) => res.json([]));",
        '}',
      ].join('\n'),
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    expect(await routes(dir)).toEqual(['GET /items src/routes.js:2']);
  });

  it("follows registerRoutes(app) and require('./x')(app), and leaves out tests", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-routes-fn-'));
    made.push(dir);
    const files: Record<string, string> = {
      'src/app.ts': [
        "import { Hono } from 'hono';",
        "import { registerRoutes } from './routes.ts';",
        'const app = new Hono();',
        'registerRoutes(app, { verbose: true });',
        "require('./legacy')(app);",
        'export default app;',
      ].join('\n'),
      'src/routes.ts': [
        "import type { Hono } from 'hono';",
        'export function registerRoutes(app: Hono, _options: object) {',
        "  app.get('/items', (c) => c.json([]));",
        "  app.post('/items', (c) => c.json({}, 201));",
        '}',
        'export function unused(router: Hono) {',
        "  router.get('/never', (c) => c.text('x'));",
        '}',
      ].join('\n'),
      'src/legacy.js': [
        'module.exports = function (app) {',
        "  app.get('/legacy', (c) => c.text('old'));",
        '};',
      ].join('\n'),
      'src/app.test.ts': [
        "import { Hono } from 'hono';",
        'const fake = new Hono();',
        "fake.get('/fake', (c) => c.text('test'));",
      ].join('\n'),
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    expect(await routes(dir)).toEqual([
      'GET /items src/routes.ts:3',
      'POST /items src/routes.ts:4',
      'GET /legacy src/legacy.js:2',
      'GET /never src/routes.ts:7 (inferred)',
    ]);
    const result = await scanProject(dir);
    expect(result.routes.find((r) => r.path === '/items')?.framework).toBe('hono');
  });
});

describe('resolveModule', () => {
  const files = new Set(['src/a.ts', 'src/routes/index.ts', 'src/b.mjs', 'lib/c.js']);
  it.each([
    ['src/app.ts', './a', 'src/a.ts'],
    ['src/app.ts', './a.js', 'src/a.ts'],
    ['src/app.ts', './routes', 'src/routes/index.ts'],
    ['src/app.ts', './b.mjs', 'src/b.mjs'],
    ['src/app.ts', '../lib/c', 'lib/c.js'],
    ['src/app.ts', 'express', undefined],
    ['src/app.ts', './missing', undefined],
  ])('%s imports %s', (from, source, file) => {
    expect(resolveModule(from, source, files)).toBe(file);
  });
});

describe('isTestPath', () => {
  it.each([
    ['src/app.test.ts', true],
    ['src/app.spec.js', true],
    ['test/server.ts', true],
    ['packages/api/__tests__/x.ts', true],
    ['e2e/login.ts', true],
    ['pkg/handler_test.go', true],
    ['tests/test_api.py', true],
    ['app/test_views.py', true],
    ['src/main/java/UserTest.java', true],
    ['src/app.ts', false],
    ['src/latest.ts', false],
    ['src/contest/rules.ts', false],
  ])('%s: %s', (path, expected) => {
    expect(isTestPath(path)).toBe(expected);
  });
});

describe('Fastify', () => {
  const made: string[] = [];
  afterAll(async () => {
    for (const dir of made) await rm(dir, { recursive: true, force: true });
  });
  async function project(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'ss-fastify-'));
    made.push(dir);
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    return dir;
  }

  it('follows a fastify-cli app: autoload folders, plugins, register prefixes and route()', async () => {
    expect(await routes(join(FIXTURES, 'fastify'))).toEqual([
      'GET / routes/root.js:2',
      'DELETE /admin/maintenance/cache routes/admin/index.js:7',
      'GET /admin/reports lib/reports.js:2 (inferred)',
      'POST /admin/v1/users lib/admin-routes.js:2',
      'GET /products routes/products/index.js:2',
      'GET /products/{id} routes/products/index.js:3',
      'PATCH /products/{id} routes/products/index.js:4',
      'PUT /products/{id} routes/products/index.js:4',
      'GET /products/{id}/reviews routes/products/_id/reviews.js:2',
    ]);
    const result = await scanProject(join(FIXTURES, 'fastify'));
    expect(new Set(result.routes.map((r) => r.framework))).toEqual(new Set(['fastify']));
    expect(result.routes.find((r) => r.path === '/admin/reports')?.unreadablePrefix).toEqual({
      at: 'routes/admin/index.js:11',
      before: '/admin',
    });
  });

  it('follows Fastify(), typed plugins, and fastify-plugin, which ignores its prefix', async () => {
    const dir = await project({
      'src/server.ts': [
        "import Fastify, { type FastifyInstance } from 'fastify';",
        "import fp from 'fastify-plugin';",
        "import users from './users.js';",
        'const app = Fastify({ logger: true });',
        "app.register(users, { prefix: '/users' });",
        "app.register(fp(async (f: FastifyInstance) => { f.get('/ping', async () => 'pong'); }), { prefix: '/ignored' });",
        "app.register(require('./orders'), { prefix: '/orders' });",
        "app.get('/health', async () => ({ ok: true }));",
        'app.listen({ port: 3000 });',
      ].join('\n'),
      'src/users.ts': [
        "import type { FastifyInstance } from 'fastify';",
        'export default async function users(app: FastifyInstance) {',
        "  app.get('/:id', async () => ({}));",
        "  app.route({ method: 'DELETE', url: '/:id', handler: async () => ({}) });",
        '}',
      ].join('\n'),
      'src/orders.js': [
        'module.exports = async function (fastify) {',
        "  fastify.all('/sync', async () => ({}));",
        '};',
      ].join('\n'),
    });
    expect(await routes(dir)).toEqual([
      'GET /health src/server.ts:8',
      'ALL /orders/sync src/orders.js:2',
      'GET /ping src/server.ts:6',
      'DELETE /users/{id} src/users.ts:4',
      'GET /users/{id} src/users.ts:3',
    ]);
    const result = await scanProject(dir);
    expect(new Set(result.routes.map((r) => r.framework))).toEqual(new Set(['fastify']));
  });

  it('finds the files fastify start runs, and the source of a TypeScript build', () => {
    const json = JSON.stringify({
      scripts: {
        start: 'npm run build:ts && fastify start -l info dist/app.js',
        dev: 'fastify start --watch -P app.mjs',
        test: 'node --test',
      },
    });
    expect(startedFiles('api/package.json', json)).toEqual([
      'api/dist/app.js',
      'api/src/app.ts',
      'api/app.mjs',
    ]);
    expect(startedFiles('package.json', 'not json')).toEqual([]);
  });
});

describe('NestJS', () => {
  const made: string[] = [];
  afterAll(async () => {
    for (const dir of made) await rm(dir, { recursive: true, force: true });
  });
  async function project(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'ss-nest-'));
    made.push(dir);
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    return dir;
  }
  const USERS = [
    "import { Controller, Get } from '@nestjs/common';",
    "@Controller('users')",
    'export class UsersController {',
    "  @Get(':id')",
    '  findOne() {}',
    '}',
  ].join('\n');

  it('reads controllers with the global prefix, its exclusions, and URI versions', async () => {
    expect(await routes(join(FIXTURES, 'nest'))).toEqual([
      'GET /api/v1 src/app.controller.ts:5',
      'GET /api/v1/users src/users/users.controller.ts:7',
      'POST /api/v1/users src/users/users.controller.ts:17',
      'DELETE /api/v1/users/{id} src/users/users.controller.ts:28',
      'GET /api/v1/users/{id} src/users/users.controller.ts:12',
      'PATCH /api/v1/users/{id} src/users/users.controller.ts:22',
      'ALL /api/v2/admin/proxy/{*} src/admin/admin.controller.ts:10',
      'GET /api/v2/admin/stats src/admin/admin.controller.ts:5',
      'ALL /api/v2/staff/proxy/{*} src/admin/admin.controller.ts:10',
      'GET /api/v2/staff/stats src/admin/admin.controller.ts:5',
      'PATCH /api/v2/users/{id} src/users/users.controller.ts:22',
      'GET /health src/health/health.controller.ts:5',
    ]);
    const result = await scanProject(join(FIXTURES, 'nest'));
    expect(new Set(result.routes.map((r) => r.framework))).toEqual(new Set(['nestjs']));
  });

  it('says when a prefix or a controller path cannot be read, and where it is set', async () => {
    const dir = await project({
      'src/main.ts': [
        "import { NestFactory } from '@nestjs/core';",
        'const app = await NestFactory.create(AppModule);',
        'app.setGlobalPrefix(process.env.API_PREFIX);',
      ].join('\n'),
      'src/users.controller.ts': USERS,
      'src/orders.controller.ts': [
        "import { Controller, Post } from '@nestjs/common';",
        "import { PATHS } from './paths';",
        '@Controller(PATHS.orders)',
        'export class OrdersController {',
        '  @Post()',
        '  create() {}',
        '}',
      ].join('\n'),
    });
    const result = await scanProject(dir);
    expect(result.routes.map((r) => [r.method, r.path, r.note, r.unreadablePrefix])).toEqual([
      [
        'POST',
        '/',
        'Its global prefix and controller path are ones the scan cannot read.',
        { at: 'src/orders.controller.ts:3', before: '' },
      ],
      [
        'GET',
        '/users/{id}',
        'Its global prefix is one the scan cannot read.',
        { at: 'src/main.ts:3', before: '' },
      ],
    ]);
  });

  it('marks routes inferred when RouterModule may add prefixes, and ignores header versioning', async () => {
    const dir = await project({
      'src/main.ts': [
        "import { VersioningType } from '@nestjs/common';",
        "import { NestFactory } from '@nestjs/core';",
        'const app = await NestFactory.create(AppModule);',
        "app.enableVersioning({ type: VersioningType.HEADER, header: 'X-Version' });",
      ].join('\n'),
      'src/app.module.ts': [
        "import { Module } from '@nestjs/common';",
        "import { RouterModule } from '@nestjs/core';",
        "@Module({ imports: [RouterModule.register([{ path: 'admin', module: AdminModule }])] })",
        'export class AppModule {}',
      ].join('\n'),
      'src/users.controller.ts': USERS,
    });
    const result = await scanProject(dir);
    expect(result.routes.map((r) => [r.path, r.confidence, r.note])).toEqual([
      [
        '/users/{id}',
        'inferred',
        'The app uses RouterModule, which can add a prefix per module that the scan does not read yet.',
      ],
    ]);
  });

  it('parses files that only import a scoped package, such as @koa/router', async () => {
    const dir = await project({
      'src/routes.js': [
        "import Router from '@koa/router';",
        'const router = new Router();',
        "router.get('/scoped', (ctx) => { ctx.body = 'ok'; });",
      ].join('\n'),
    });
    expect(await routes(dir)).toEqual(['GET /scoped src/routes.js:3 (inferred)']);
  });
});
