import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { exportedHandlers, folderPaths } from '../src/scan/routes-files.ts';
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
  const dir = await mkdtemp(join(tmpdir(), 'ss-file-routes-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

describe('SvelteKit', () => {
  it('reads +server endpoints by their handlers, under paths.base', async () => {
    expect(await routes(join(FIXTURES, 'sveltekit'))).toEqual([
      'GET /store/{lang}/api/health src/routes/[[lang]]/api/health/+server.ts:1',
      'PUT /store/api/cart src/routes/(app)/api/cart/+server.js:1',
      'GET /store/api/files/{*path} src/routes/api/files/[...path]/+server.ts:1',
      'GET /store/api/health src/routes/[[lang]]/api/health/+server.ts:1',
      'GET /store/api/products src/routes/api/products/+server.ts:4',
      'POST /store/api/products src/routes/api/products/+server.ts:6',
      'ALL /store/api/products/{id} src/routes/api/products/[id=integer]/+server.ts:11',
      'DELETE /store/api/products/{id} src/routes/api/products/[id=integer]/+server.ts:7',
      'GET /store/api/products/{id} src/routes/api/products/[id=integer]/+server.ts:3',
    ]);
    const result = await scanProject(join(FIXTURES, 'sveltekit'));
    expect(new Set(result.routes.map((r) => r.framework))).toEqual(new Set(['sveltekit']));
  });
});

describe('Nuxt', () => {
  it('reads server routes, their method suffixes, index files and catch-alls', async () => {
    expect(await routes(join(FIXTURES, 'nuxt'))).toEqual([
      'ALL /api/files/{*path} server/api/files/[...path].ts:1',
      'ALL /api/health server/api/health.ts:1',
      'GET /api/products server/api/products/index.get.ts:1',
      'POST /api/products server/api/products/index.post.ts:1',
      'DELETE /api/products/{id} server/api/products/[id].delete.ts:1',
      'GET /api/products/{id} server/api/products/[id].get.ts:1',
      'ALL /sitemap.xml server/routes/sitemap.xml.ts:1',
    ]);
  });
});

describe('file-based routes', () => {
  it('only reads the routes folders of a project of that framework', async () => {
    const dir = await project({
      'src/routes/api/x/+server.ts': 'export const GET = () => new Response();\n',
      'server/api/y.get.ts': 'export default defineEventHandler(() => 1);\n',
    });
    expect(await routes(dir)).toEqual([]);
  });

  it('writes a path once for each way its optional folders can be left out', () => {
    expect(folderPaths(['[[lang]]', 'about'])).toEqual([['about'], ['[lang]', 'about']]);
    expect(folderPaths(['(admin)', 'docs', '[[...slug]]'])).toEqual([
      ['docs'],
      ['docs', '[...slug]'],
    ]);
    expect(folderPaths(['@modal', 'photos', '[id]'])).toEqual([['photos', '[id]']]);
  });

  it('reads exported handlers by the names a framework gives them', () => {
    expect(
      exportedHandlers(
        'export const GET: RequestHandler = () => r;\nexport function fallback() {}',
        {
          GET: 'GET',
          fallback: 'ALL',
        },
      ),
    ).toEqual([
      { method: 'GET', line: 1 },
      { method: 'ALL', line: 2 },
    ]);
  });
});
