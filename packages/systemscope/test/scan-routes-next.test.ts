import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { exportedMethods } from '../src/scan/routes-next.ts';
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
  const dir = await mkdtemp(join(tmpdir(), 'ss-next-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

describe('Next.js', () => {
  it('reads App Router handlers and Pages Router API routes, under the basePath', async () => {
    expect(await routes(join(FIXTURES, 'next'))).toEqual([
      'GET /shop/api/admin/stats src/app/(admin)/api/admin/stats/route.ts:1',
      'GET /shop/api/auth/{*nextauth} src/app/api/auth/[...nextauth]/route.ts:3',
      'POST /shop/api/auth/{*nextauth} src/app/api/auth/[...nextauth]/route.ts:3',
      'GET /shop/api/docs src/app/api/docs/[[...slug]]/route.ts:1',
      'GET /shop/api/docs/{*slug} src/app/api/docs/[[...slug]]/route.ts:1',
      'ALL /shop/api/legacy src/pages/api/legacy/index.ts:3',
      'ALL /shop/api/legacy/{id} src/pages/api/legacy/[id].ts:3',
      'GET /shop/api/products src/app/api/products/route.ts:3',
      'POST /shop/api/products src/app/api/products/route.ts:7',
      'DELETE /shop/api/products/{id} src/app/api/products/[id]/route.ts:6',
      'GET /shop/api/products/{id} src/app/api/products/[id]/route.ts:1',
    ]);
    const result = await scanProject(join(FIXTURES, 'next'));
    expect(new Set(result.routes.map((r) => r.framework))).toEqual(new Set(['nextjs']));
    expect(result.routes.find((r) => r.path === '/shop/api/docs/{*slug}')?.canonical).toBe(
      '/shop/api/docs/{*}',
    );
  });

  it('reads the methods a handler exports, in every form', () => {
    expect(
      exportedMethods(
        [
          'export async function GET() {}',
          'export const POST = async () => {};',
          'export function helper() {}',
          'const handler = () => {};',
          'export { handler as PUT, handler as PATCH };',
          "export { DELETE } from './delete';",
          'export const { handlers: { HEAD, OPTIONS }, auth } = NextAuth(config);',
        ].join('\n'),
      ),
    ).toEqual([
      { method: 'GET', line: 1 },
      { method: 'POST', line: 2 },
      { method: 'PUT', line: 5 },
      { method: 'PATCH', line: 5 },
      { method: 'DELETE', line: 6 },
      { method: 'HEAD', line: 7 },
      { method: 'OPTIONS', line: 7 },
    ]);
  });

  it('only reads folders of a Next.js project, and never a page', async () => {
    const handler = 'export function GET() { return Response.json({}); }\n';
    const plain = await project({ 'app/api/x/route.ts': handler });
    expect(await routes(plain)).toEqual([]);
    const next = await project({
      'web/package.json': JSON.stringify({ devDependencies: { next: '15.5.3' } }),
      'web/app/api/x/route.ts': handler,
      'web/pages/api.ts': 'export default function Page() { return null; }\n',
      'web/pages/about.tsx': 'export default function About() { return null; }\n',
    });
    expect(await routes(next)).toEqual(['GET /api/x web/app/api/x/route.ts:1']);
  });
});
