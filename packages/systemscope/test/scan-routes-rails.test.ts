import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize } from '@systemscope/spec';
import { afterAll, describe, expect, it } from 'vitest';
import { railsRoutes, statementsOf } from '../src/scan/routes-rails.ts';
import { scanProject } from '../src/scan/scan.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));
const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

async function routes(dir: string): Promise<string[]> {
  const result = await scanProject(dir);
  return result.routes.map((r) => `${r.method} ${r.path} ${r.evidence}`);
}

describe('Rails', () => {
  it('reads routes.rb: resources, nesting, concerns, namespaces, scopes, mounts and drawn files', async () => {
    expect(await routes(join(FIXTURES, 'rails'))).toEqual([
      'GET / config/routes.rb:5',
      'GET /admin config/routes.rb:28',
      'GET /admin/users config/routes.rb:25',
      'POST /admin/users config/routes.rb:25',
      'GET /admin/users/{slug} config/routes.rb:25',
      'PATCH /admin/users/{slug} config/routes.rb:25',
      'PUT /admin/users/{slug} config/routes.rb:25',
      'GET /admin/users/{user_slug}/keys config/routes.rb:26',
      'GET /api/orders/{id} config/routes.rb:36',
      'GET /articles config/routes.rb:11',
      'POST /articles config/routes.rb:11',
      'DELETE /articles/{id} config/routes.rb:11',
      'GET /articles/{id} config/routes.rb:11',
      'PATCH /articles/{id} config/routes.rb:11',
      'PUT /articles/{id} config/routes.rb:11',
      'GET /articles/{article_id}/comments config/routes.rb:8',
      'POST /articles/{article_id}/comments config/routes.rb:8',
      'GET /articles/{id}/edit config/routes.rb:11',
      'GET /articles/{id}/preview config/routes.rb:19',
      'POST /articles/{id}/publish config/routes.rb:13',
      'GET /articles/{article_id}/tags config/routes.rb:18',
      'DELETE /articles/{article_id}/tags/{id} config/routes.rb:18',
      'GET /articles/new config/routes.rb:11',
      'GET /articles/search config/routes.rb:16',
      'ALL /letters config/routes.rb:41',
      'GET /old-home config/routes/legacy.rb:1',
      'GET /profile config/routes.rb:22',
      'PATCH /profile config/routes.rb:22',
      'PUT /profile config/routes.rb:22',
      'DELETE /sessions/{id} config/routes/legacy.rb:2',
      'ALL /sidekiq config/routes.rb:44',
      'GET /up config/routes.rb:3',
      'GET /v1/ping config/routes.rb:32',
      'HEAD /v1/ping config/routes.rb:32',
    ]);
    const result = await scanProject(join(FIXTURES, 'rails'));
    expect(new Set(result.routes.map((r) => r.framework))).toEqual(new Set(['rails']));
  });

  it('makes no new and edit routes in an API-only app', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-rails-'));
    made.push(dir);
    const files: Record<string, string> = {
      'api/config/application.rb':
        'module Api\n  class Application < Rails::Application\n    config.api_only = true\n  end\nend\n',
      'api/config/routes.rb': 'Rails.application.routes.draw do\n  resources :notes\nend\n',
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    expect((await routes(dir)).map((r) => r.split(' ').slice(0, 2).join(' '))).toEqual([
      'GET /notes',
      'POST /notes',
      'DELETE /notes/{id}',
      'GET /notes/{id}',
      'PATCH /notes/{id}',
      'PUT /notes/{id}',
    ]);
  });

  it('joins a call that goes on over several lines, and drops comments', () => {
    expect(
      statementsOf(
        'routes.rb',
        'resources :orders, # the orders\n  only: [:show,\n    :index]\nget "a#b" # "#"\n',
      ),
    ).toEqual([
      { text: 'resources :orders, only: [:show, :index]', line: 1, file: 'routes.rb' },
      { text: 'get "a#b"', line: 4, file: 'routes.rb' },
    ]);
  });

  it('reads a glob as the rest of the path, as a map endpoint with {*path} is', () => {
    const routes = railsRoutes(
      'config/routes.rb',
      "Rails.application.routes.draw do\n  get 'files/*path', to: 'files#show'\nend\n",
      new Map(),
      false,
    );
    expect(routes.map((r) => [r.path, r.canonical])).toEqual([['/files/{*path}', '/files/{*}']]);
    // The same canonical path as the map's own endpoint, so check matches them.
    expect(canonicalize('/files/{*path}', 'openapi')).toBe('/files/{*}');
  });
});
