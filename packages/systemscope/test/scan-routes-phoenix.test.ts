import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { phoenixRoutes } from '../src/scan/routes-phoenix.ts';
import { scanProject } from '../src/scan/scan.ts';

const shop = fileURLToPath(new URL('./fixtures/scan/phoenix', import.meta.url));
const shown = (routes: { method: string; path: string; evidence: string }[]) =>
  routes.map((route) => `${route.method} ${route.path} ${route.evidence.split(':').pop()}`);

describe('Phoenix routes', () => {
  it('reads the router: scopes, verbs, live views, forwards and nested resources', async () => {
    const { routes } = await scanProject(shop);
    expect(new Set(routes.map((route) => route.framework))).toEqual(new Set(['phoenix']));
    expect(routes.every((route) => route.evidence.startsWith('lib/shop_web/router.ex:'))).toBe(
      true,
    );
    expect(shown(routes)).toEqual([
      'ALL /api/admin/jobs 28',
      'PUT /api/admin/settings 27',
      // Written over three lines, found at the first.
      'POST /api/orders 19',
      'GET /api/products 17',
      'GET /api/products/{id} 18',
      // only: [:index, :show]
      'GET /api/users 22',
      'GET /api/users/{id} 22',
      // Nested under the user, except: [:new, :edit, :delete]
      'GET /api/users/{user_id}/posts 23',
      'POST /api/users/{user_id}/posts 23',
      'GET /api/users/{user_id}/posts/{id} 23',
      'PATCH /api/users/{user_id}/posts/{id} 23',
      'PUT /api/users/{user_id}/posts/{id} 23',
      'GET /dashboard 11',
      // Inside a block that only dev turns on: still a route of the code.
      'GET /dev/mailbox 34',
      'GET /health 10',
    ]);
    expect(routes.find((route) => route.path === '/api/products/{id}')?.canonical).toBe(
      '/api/products/{}',
    );
  });

  it('knows singletons, scope paths given as path:, and globs', () => {
    const routes = phoenixRoutes(
      'lib/app_web/router.ex',
      [
        'defmodule AppWeb.Router do',
        '  use Phoenix.Router',
        '  scope path: "/v2", alias: AppWeb do',
        '    resources "/profile", ProfileController, singleton: true, only: [:show, :update]',
        '    get "/files/*path", FileController, :show',
        '  end',
        'end',
      ].join('\n'),
    );
    expect(routes.map((route) => `${route.method} ${route.path} ${route.canonical}`)).toEqual([
      'GET /v2/profile /v2/profile',
      'PATCH /v2/profile /v2/profile',
      'PUT /v2/profile /v2/profile',
      'GET /v2/files/{*path} /v2/files/{*}',
    ]);
  });

  it('guesses no path built at runtime, and reads no file that is not a Phoenix router', async () => {
    const built = phoenixRoutes(
      'lib/app_web/router.ex',
      'scope "/api" do\n  get "/#{@version}/items", ItemController, :index\n  get "/ok", OkController, :index\nend\n',
    );
    expect(built.map((route) => route.path)).toEqual(['/api/ok']);
  });
});
