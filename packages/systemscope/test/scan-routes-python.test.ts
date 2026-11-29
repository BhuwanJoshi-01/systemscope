import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCommand } from '../src/cli/check.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { isTestPath } from '../src/scan/files.ts';
import {
  evaluate,
  fromRegex,
  joinPython,
  ModuleIndex,
  neutralizePython,
} from '../src/scan/routes-python.ts';
import { scanProject } from '../src/scan/scan.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));
const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

/** Routes as one readable line each: method, path, evidence, and whether it was inferred. */
async function routes(dir: string): Promise<string[]> {
  const result = await scanProject(dir);
  return result.routes.map(
    (r) => `${r.method} ${r.path} ${r.evidence}${r.confidence === 'inferred' ? ' (inferred)' : ''}`,
  );
}

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-python-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

describe('FastAPI', () => {
  it('follows routers through include_router, module attributes and prefixes from constants', async () => {
    expect(await routes(join(FIXTURES, 'fastapi'))).toEqual([
      'GET /admin/stats app/admin.py:6 (inferred)',
      'GET /api/v1/items app/api/routes/items.py:6',
      'DELETE /api/v1/items/{item_id} app/api/routes/items.py:11',
      'GET /api/v1/items/export app/api/routes/items.py:23',
      'GET /api/v1/users/ app/api/routes/users.py:6',
      'POST /api/v1/users/ app/api/routes/users.py:11',
      'GET /api/v1/users/{user_id} app/api/routes/users.py:16',
      'PATCH /api/v1/users/{user_id} app/api/routes/users.py:21',
      'PUT /api/v1/users/{user_id} app/api/routes/users.py:21',
      'GET /files/{*file_path} app/files.py:6 (inferred)',
      'GET /health app/main.py:13',
      'GET /metrics app/internal.py:6 (inferred)',
      'GET /v2/status/live app/status.py:7',
    ]);
  });

  it('says why a route is only inferred, and matches without the trailing slash', async () => {
    const result = await scanProject(join(FIXTURES, 'fastapi'));
    const at = (path: string) => result.routes.find((r) => r.path === path);
    expect(at('/metrics')).toMatchObject({
      framework: 'fastapi',
      note: 'It is mounted at a prefix the scan cannot read.',
      unreadablePrefix: { at: 'app/main.py:25', before: '' },
    });
    expect(at('/admin/stats')?.unreadablePrefix).toBeUndefined();
    expect(at('/admin/stats')?.note).toBe(
      "It uses a setting's default value, which the environment can change.",
    );
    expect(at('/files/{*file_path}')).toMatchObject({
      canonical: '/files/{*}',
      note: 'Its router is not mounted anywhere the scan could follow.',
    });
    expect(at('/api/v1/users/')).toMatchObject({
      canonical: '/api/v1/users',
      confidence: 'confirmed',
    });
  });
});

describe('Flask', () => {
  it('follows blueprints into other modules and through register_blueprints(app)', async () => {
    expect(await routes(join(FIXTURES, 'flask'))).toEqual([
      'GET / app/main/routes.py:4',
      'GET /admin/dashboard app/admin.py:6 (inferred)',
      'DELETE /api/tokens app/api/tokens.py:9',
      'POST /api/tokens app/api/tokens.py:4',
      'GET /api/users app/api/users.py:11',
      'POST /api/users app/api/users.py:11',
      'GET /api/users/{id} app/api/users.py:6',
      'ALL /api/users/{id}/followers app/api/users.py:21',
      'GET /api/v2/ping app/api/v2.py:6',
      'GET /files/{*name} app/main/routes.py:15',
      'GET /health app/__init__.py:10',
      'GET /index app/main/routes.py:5',
      'GET /user/{username} app/main/routes.py:10',
    ]);
  });
});

describe('Django', () => {
  it('follows ROOT_URLCONF through include(), pattern lists and REST framework routers', async () => {
    expect(await routes(join(FIXTURES, 'django'))).toEqual([
      'ALL / mysite/urls.py:14',
      'ALL /api/customers/ shop/api.py:7 (inferred)',
      'ALL /api/customers/{pk}/ shop/api.py:7 (inferred)',
      'ALL /api/orders/ shop/api.py:6 (inferred)',
      'ALL /api/orders/{pk}/ shop/api.py:6 (inferred)',
      'ALL /archive/{year}/ mysite/urls.py:24',
      'ALL /docs/ mysite/urls.py:8',
      'ALL /docs/{page}/ mysite/urls.py:9',
      'ALL /help/faq/ mysite/urls.py:21',
      'ALL /legacy/{arg}/ mysite/urls.py:25 (inferred)',
      'ALL /posts/ blog/urls.py:5 (inferred)',
      'ALL /shop/cart/ shop/urls.py:10',
      'ALL /shop/products/ shop/urls.py:7',
      'ALL /shop/products/{pk}/ shop/urls.py:8',
    ]);
  });

  it('says why: view sets, approximate regexes, and URL confs nothing includes', async () => {
    const result = await scanProject(join(FIXTURES, 'django'));
    const note = (path: string) => result.routes.find((r) => r.path === path)?.note;
    expect(note('/api/orders/{pk}/')).toBe(
      "It comes from a view set: its methods, and whether it has an item route, depend on the view set's actions.",
    );
    expect(note('/legacy/{arg}/')).toBe(
      'Its path is a regular expression, so the scan shows an approximation.',
    );
    expect(note('/posts/')).toBe('Its URL conf is not included anywhere the scan could follow.');
    expect(result.routes.find((r) => r.path === '/archive/{year}/')).toMatchObject({
      canonical: '/archive/{}',
      confidence: 'confirmed',
    });
  });

  it('reads routers without trailing slashes, at the root, and in a namespaced include', async () => {
    const dir = await project({
      'proj/settings.py': 'ROOT_URLCONF = "proj.urls"\n',
      'proj/urls.py': [
        'from django.urls import include, path',
        'from rest_framework.routers import SimpleRouter',
        'from .api import router as api',
        'router = SimpleRouter(trailing_slash=False)',
        'router.register("tags", TagViewSet)',
        'urlpatterns = [path("v1/", include((api.urls, "api"), namespace="v1"))]',
        'urlpatterns += router.urls',
      ].join('\n'),
      'proj/api.py': [
        'from rest_framework import routers',
        'router = routers.DefaultRouter()',
        'router.register(r"notes", NoteViewSet)',
      ].join('\n'),
    });
    expect(await routes(dir)).toEqual([
      'ALL /tags proj/urls.py:5 (inferred)',
      'ALL /tags/{pk} proj/urls.py:5 (inferred)',
      'ALL /v1/notes/ proj/api.py:3 (inferred)',
      'ALL /v1/notes/{pk}/ proj/api.py:3 (inferred)',
    ]);
  });

  it('treats URL confs nothing includes as roots when there is no ROOT_URLCONF', async () => {
    const dir = await project({
      'site/urls.py':
        'from django.urls import include, path\nurlpatterns = [path("blog/", include("blog.urls"))]\n',
      'blog/urls.py':
        'from django.urls import path\nfrom . import views\nurlpatterns = [path("<int:year>/", views.year)]\n',
    });
    expect(await routes(dir)).toEqual(['ALL /blog/{year}/ blog/urls.py:3']);
  });
});

describe('Python imports and calls', () => {
  it('follows re-exports, relative imports, keyword arguments, helper chains and mounted apps', async () => {
    const dir = await project({
      'app/__init__.py': '',
      'app/main.py': [
        'from fastapi import FastAPI',
        'from app.api import router as api_router',
        'from . import setup',
        'app = FastAPI()',
        'app.include_router(api_router, prefix="/api")',
        'setup.install(app=app)',
        'app.mount("/v2", setup.v2)',
      ].join('\n'),
      'app/api/__init__.py': 'from .routes import router  # re-exported\n',
      'app/api/routes.py': [
        'from fastapi import APIRouter',
        'router = APIRouter()',
        '@router.get("/things")',
        'def things(): ...',
      ].join('\n'),
      'app/setup.py': [
        'from fastapi import APIRouter, FastAPI',
        'v2 = FastAPI()',
        'extra = APIRouter(prefix="/extra")',
        '@v2.get("/ping")',
        'def ping(): ...',
        '@extra.get(f"/{settings.NAME}")',
        'def hidden(): ...',
        '@extra.api_route("/any", methods=METHODS)',
        'def any_method(): ...',
        'def install(app):',
        '    register(app)',
        'def register(target):',
        '    target.include_router(extra)',
      ].join('\n'),
    });
    // The route whose path is read from settings at runtime has no path to show: it is left out.
    expect(await routes(dir)).toEqual([
      'GET /api/things app/api/routes.py:3',
      'ALL /extra/any app/setup.py:8',
      'GET /v2/ping app/setup.py:4',
    ]);
  });

  it('leaves out tests and conftest.py', async () => {
    expect(isTestPath('conftest.py')).toBe(true);
    expect(isTestPath('app/conftest.py')).toBe(true);
    const dir = await project({
      'app.py': 'from flask import Flask\napp = Flask(__name__)\n@app.get("/ok")\ndef ok(): ...\n',
      'conftest.py':
        'from flask import Flask\napp = Flask(__name__)\n@app.get("/fixture")\ndef f(): ...\n',
      'tests/test_app.py':
        'from flask import Flask\napp = Flask(__name__)\n@app.get("/t")\ndef t(): ...\n',
    });
    expect(await routes(dir)).toEqual(['GET /ok app.py:3']);
  });

  it("reads a setting's default value, and says the environment can change it", async () => {
    const dir = await project({
      'app/core/config.py': [
        'from pydantic import Field',
        'from pydantic_settings import BaseSettings, SettingsConfigDict',
        '',
        'class Settings(BaseSettings):',
        '    model_config = SettingsConfigDict(',
        '        env_file=".env",',
        '    )',
        '    API_V1_STR: str = "/api/v1"',
        '    DOCS: str = Field(default="/docs")',
        '',
        '    def url(self):',
        '        return self.API_V1_STR',
        '',
        'settings = Settings()',
        '',
        'class Paths:',
        '    HEALTH = "/health"',
      ].join('\n'),
      'app/api.py':
        'from fastapi import APIRouter\nrouter = APIRouter(prefix="/users")\n@router.get("/")\ndef users(): ...\n',
      'app/main.py': [
        'from fastapi import FastAPI',
        'from app.api import router',
        'from app.core.config import Paths, settings',
        '@app.get(Paths.HEALTH)',
        'def health(): ...',
        '@app.get(settings.DOCS)',
        'def docs(): ...',
        'app = FastAPI()',
        'app.include_router(router, prefix=settings.API_V1_STR)',
      ].join('\n'),
    });
    const result = await scanProject(dir);
    expect(result.routes.map((r) => [r.method, r.path, r.confidence, r.note])).toEqual([
      [
        'GET',
        '/api/v1/users/',
        'inferred',
        "It uses a setting's default value, which the environment can change.",
      ],
      [
        'GET',
        '/docs',
        'inferred',
        "It uses a setting's default value, which the environment can change.",
      ],
      ['GET', '/health', 'confirmed', undefined],
    ]);
  });

  it('lets check compare a FastAPI part with its code', async () => {
    const dir = await project({
      'api/main.py':
        'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/health")\ndef health(): ...\n',
      'systemscope.yaml': [
        'version: 1',
        'name: Shop',
        'nodes:',
        '  api:',
        '    kind: service',
        '    tech: [python, fastapi]',
        '    code: api',
        '    endpoints:',
        '      health: { method: GET, path: /health }',
        '      gone: { method: GET, path: /gone }',
        '',
      ].join('\n'),
    });
    let text = '';
    const out = {
      write: (t: string) => {
        text += t;
      },
      color: false,
    };
    expect(await checkCommand(undefined, { cwd: dir }, out)).toBe(ExitCode.Failed);
    expect(text).toContain("GET /gone is on the map but not in api's code.");
  });
});

describe('Python path helpers', () => {
  it('turns re_path regexes into paths, and says when that is approximate', () => {
    expect(fromRegex('^users/(?P<pk>\\d+)/$')).toEqual({ path: 'users/<pk>/', approximate: false });
    expect(fromRegex('^export\\.csv$')).toEqual({ path: 'export.csv', approximate: false });
    expect(fromRegex('^api/?$')).toEqual({ path: 'api/', approximate: false });
    expect(fromRegex('^files/(?P<rest>.+)$')).toEqual({ path: 'files/<rest>', approximate: false });
    expect(fromRegex('^(en|fr)/news/$')).toEqual({ path: '<arg>/news/', approximate: true });
    expect(fromRegex('^[a-z-]+/[\\w.-]+/team/$')).toEqual({
      path: '<arg>/<arg>/team/',
      approximate: true,
    });
    expect(fromRegex('^(?P<lang>[a-z-]+)/(?P<url>.*)$')).toEqual({
      path: '<lang>/<url>',
      approximate: false,
    });
    expect(fromRegex('^item/(?P<id>[0-9]+)(?:/print)?/$')).toEqual({
      path: 'item/<id>/',
      approximate: true,
    });
  });

  it('joins paths keeping the trailing slash of the last part', () => {
    expect(joinPython('/users', '/')).toBe('/users/');
    expect(joinPython('/users', '')).toBe('/users');
    expect(joinPython('', '/')).toBe('/');
    expect(joinPython('api/', '')).toBe('/api/');
    expect(joinPython('/api/', 'notes/')).toBe('/api/notes/');
    expect(joinPython('/v1', '/items/{id}')).toBe('/v1/items/{id}');
  });

  it('reads literals, constants, f-strings and +, and nothing that depends on run time', () => {
    const constants: Record<string, string> = { VERSION: 'v2', PREFIX: '/api' };
    const lookup = (ref: { name: string; attr?: string }) =>
      ref.attr ? undefined : constants[ref.name];
    expect(evaluate('"/api"', lookup)).toBe('/api');
    expect(evaluate("r'^x/$'", lookup)).toBe('^x/$');
    expect(evaluate('f"/{VERSION}/status"', lookup)).toBe('/v2/status');
    expect(evaluate('PREFIX + "/users"', lookup)).toBe('/api/users');
    expect(evaluate('(PREFIX)', lookup)).toBe('/api');
    expect(evaluate('f"/{{literal}}"', lookup)).toBe('/{literal}');
    expect(evaluate('settings.API_PREFIX', lookup)).toBeUndefined();
    expect(evaluate('f"{settings.API_PREFIX}/users"', lookup)).toBeUndefined();
    expect(evaluate('"/a" if DEBUG else "/b"', lookup)).toBeUndefined();
    expect(evaluate('get_prefix()', lookup)).toBeUndefined();
  });

  it('blanks comments and docstrings, keeping strings, offsets and lines', () => {
    const source = 'x = "#not a comment"  # a comment\n"""doc\n@app.get("/x")\n"""\ny = 1\n';
    const blank = neutralizePython(source);
    expect(blank).toHaveLength(source.length);
    expect(blank.split('\n')).toHaveLength(source.split('\n').length);
    expect(blank).toContain('"#not a comment"');
    expect(blank).not.toContain('a comment\n');
    expect(blank).not.toContain('@app');
    expect(blank.indexOf('y = 1')).toBe(source.indexOf('y = 1'));
  });

  it('finds the file a module names: relative, by tail, nearest first', () => {
    const index = new ModuleIndex([
      'a/app/api/users.py',
      'b/app/api/users.py',
      'a/app/main.py',
      'pkg/__init__.py',
      'pkg/sub/mod.py',
    ]);
    expect(index.resolve('a/app/main.py', 'app.api.users')).toBe('a/app/api/users.py');
    expect(index.resolve('b/app/main.py', 'app.api.users')).toBe('b/app/api/users.py');
    expect(index.resolve('x.py', 'pkg')).toBe('pkg/__init__.py');
    expect(index.resolve('pkg/sub/mod.py', '..')).toBe('pkg/__init__.py');
    expect(index.resolve('pkg/sub/mod.py', '..sub.mod')).toBe('pkg/sub/mod.py');
    expect(index.resolve('pkg/sub/mod.py', '.')).toBeUndefined();
    expect(index.resolve('x.py', 'missing.module')).toBeUndefined();
  });
});
