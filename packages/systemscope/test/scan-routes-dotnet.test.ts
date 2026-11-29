import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { displayAspNet, neutralizeCSharp } from '../src/scan/routes-dotnet.ts';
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

describe('ASP.NET Core', () => {
  it('reads Minimal APIs, groups, extension methods and attribute-routed controllers', async () => {
    expect(await routes(join(FIXTURES, 'dotnet'))).toEqual([
      'GET /shop/admin/reports/{year} Shop.Api/Areas/Admin/Controllers/ReportsController.cs:9',
      'DELETE /shop/api/admin/products/{id} Shop.Api/Controllers/ProductsController.cs:22',
      'GET /shop/api/orders Shop.Api/Endpoints/OrderEndpoints.cs:7',
      'DELETE /shop/api/orders/{id} Shop.Api/Endpoints/OrderEndpoints.cs:9',
      'GET /shop/api/orders/{id} Shop.Api/Endpoints/OrderEndpoints.cs:8',
      'GET /shop/api/products Shop.Api/Controllers/ProductsController.cs:9',
      'POST /shop/api/products Shop.Api/Controllers/ProductsController.cs:15',
      'GET /shop/api/products/{id} Shop.Api/Controllers/ProductsController.cs:12',
      'PATCH /shop/api/products/{id} Shop.Api/Controllers/ProductsController.cs:18',
      'PUT /shop/api/products/{id} Shop.Api/Controllers/ProductsController.cs:18',
      'GET /shop/api/products/search Shop.Api/Controllers/ProductsController.cs:25',
      'GET /shop/api/products/search/{slug} Shop.Api/Controllers/ProductsController.cs:25',
      'GET /shop/api/todos Shop.Api/Program.cs:12',
      'POST /shop/api/todos Shop.Api/Program.cs:14',
      'GET /shop/api/todos/{id} Shop.Api/Program.cs:13',
      'PATCH /shop/api/todos/{id} Shop.Api/Program.cs:15',
      'PUT /shop/api/todos/{id} Shop.Api/Program.cs:15',
      'GET /shop/health Shop.Api/Program.cs:8',
    ]);
    const result = await scanProject(join(FIXTURES, 'dotnet'));
    expect(new Set(result.routes.map((r) => r.framework))).toEqual(new Set(['aspnet']));
  });

  it('gives each HTTP attribute its own template, and [Route] templates to the ones without', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-dotnet-'));
    made.push(dir);
    const files: Record<string, string> = {
      'Api/ItemsController.cs': [
        '[Route("items")]',
        'public class ItemsController : ControllerBase',
        '{',
        '    [HttpGet("all")]',
        '    [HttpPost("new")]',
        '    public IActionResult Both() => Ok();',
        '',
        '    [Route("legacy")]',
        '    [Route("old")]',
        '    [HttpDelete]',
        '    public IActionResult Remove() => Ok();',
        '}',
      ].join('\n'),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    expect(await routes(dir)).toEqual([
      'GET /items/all Api/ItemsController.cs:4',
      'DELETE /items/legacy Api/ItemsController.cs:8',
      'POST /items/new Api/ItemsController.cs:4',
      'DELETE /items/old Api/ItemsController.cs:8',
    ]);
  });

  it('writes route templates as the manifest does, optional parameters both ways', () => {
    expect(displayAspNet('/a/{id:int:min(1)}')).toEqual(['/a/{id}']);
    expect(displayAspNet('/files/{**path}')).toEqual(['/files/{*path}']);
    expect(displayAspNet('/search/{term=all}/{page?}')).toEqual([
      '/search/{term}',
      '/search/{term}/{page}',
    ]);
  });

  it('blanks comments, keeping verbatim and raw strings', () => {
    const source =
      'app.MapGet("/a"); // app.MapGet("/b")\nvar s = @"c:\\// not a comment";\n/* x */ var r = """//raw""";\n';
    const blank = neutralizeCSharp(source);
    expect(blank).toHaveLength(source.length);
    expect(blank).toContain('app.MapGet("/a")');
    expect(blank).not.toContain('/b');
    expect(blank).toContain('@"c:\\// not a comment"');
    expect(blank).toContain('"""//raw"""');
  });
});
