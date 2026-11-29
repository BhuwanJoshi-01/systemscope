import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { neutralizePhp } from '../src/scan/routes-laravel.ts';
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

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-laravel-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

describe('Laravel', () => {
  it('reads web and API routes, groups, resources and required files, under the API prefix', async () => {
    expect(await routes(join(FIXTURES, 'laravel'))).toEqual([
      'GET / routes/web.php:6',
      'GET /about routes/web.php:10',
      'GET /admin/dashboard routes/web.php:16',
      'GET /admin/settings routes/web.php:17',
      'POST /admin/settings routes/web.php:17',
      'GET /api/v1/orders/{order} routes/api.php:24',
      'GET /api/v1/posts/{post}/comments routes/api.php:12',
      'POST /api/v1/posts/{post}/comments routes/api.php:12',
      'GET /api/v1/reports/{year} routes/api.php:19',
      'GET /api/v1/reports/{year}/{month} routes/api.php:19',
      'ALL /api/v1/reports/export routes/api.php:20',
      'GET /api/v1/tags routes/api.php:14',
      'POST /api/v1/tags routes/api.php:14',
      'DELETE /api/v1/tags/{tag} routes/api.php:14',
      'GET /api/v1/tags/{tag} routes/api.php:14',
      'PATCH /api/v1/tags/{tag} routes/api.php:14',
      'PUT /api/v1/tags/{tag} routes/api.php:14',
      'GET /api/v1/user routes/api.php:8',
      'ALL /home routes/web.php:11',
      'GET /login routes/auth.php:5',
      'POST /logout routes/auth.php:6',
      'GET /photos routes/web.php:13',
      'POST /photos routes/web.php:13',
      'GET /photos/{photo} routes/web.php:13',
      'PATCH /photos/{photo} routes/web.php:13',
      'PUT /photos/{photo} routes/web.php:13',
      'GET /photos/{photo}/edit routes/web.php:13',
      'GET /photos/create routes/web.php:13',
      'GET /up bootstrap/app.php:10',
    ]);
  });

  it('takes the API prefix from an older RouteServiceProvider, and needs an artisan file', async () => {
    const files = {
      'app/Providers/RouteServiceProvider.php': [
        '<?php',
        '$this->routes(function () {',
        "    Route::middleware(['api', 'throttle:api'])",
        "                                ->prefix('rest')",
        "                                ->group(base_path('routes/api.php'));",
        '});',
      ].join('\n'),
      'routes/api.php': "<?php\nRoute::get('/ping', fn () => 'pong');\n",
    };
    expect(await routes(await project(files))).toEqual([]);
    expect(
      await routes(await project({ ...files, artisan: '#!/usr/bin/env php\n<?php\n' })),
    ).toEqual(['GET /rest/ping routes/api.php:2']);
  });

  it('blanks comments but keeps attributes and strings', () => {
    const source =
      "<?php\n// Route::get('/a');\n# Route::get('/b');\n#[Attr]\n$x = '# not a comment';\n";
    const blank = neutralizePhp(source);
    expect(blank).toHaveLength(source.length);
    expect(blank).not.toContain('/a');
    expect(blank).not.toContain('/b');
    expect(blank).toContain('#[Attr]');
    expect(blank).toContain("'# not a comment'");
  });
});
