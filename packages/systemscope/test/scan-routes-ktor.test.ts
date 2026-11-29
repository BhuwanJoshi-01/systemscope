import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { displayKtorPath, resolveKtorRoutes, summarizeKtor } from '../src/scan/routes-ktor.ts';
import { scanProject } from '../src/scan/scan.ts';

const shop = fileURLToPath(new URL('./fixtures/scan/ktor', import.meta.url));
const lines = (routes: { method: string; path: string; evidence: string; confidence: string }[]) =>
  routes.map(
    (r) => `${r.method} ${r.path} ${r.evidence}${r.confidence === 'inferred' ? ' (inferred)' : ''}`,
  );

describe('Ktor routes', () => {
  it('follows routing blocks, route prefixes and route functions in other files', async () => {
    const result = await scanProject(shop);
    expect(result.tech.map((t) => t.id)).toEqual(['ktor', 'postgresql']);
    expect(lines(result.routes)).toEqual([
      // Inside authenticate("jwt") { route("/orders") { … } }: the block keeps the prefix.
      'GET /api/orders src/main/kotlin/shop/Application.kt:15',
      'POST /api/orders src/main/kotlin/shop/Application.kt:16',
      'GET /api/orders/{id} src/main/kotlin/shop/Application.kt:17',
      // productRoutes() is called inside route("/api"), from another file.
      'GET /api/products src/main/kotlin/shop/Products.kt:8',
      'GET /api/products/{id} src/main/kotlin/shop/Products.kt:9',
      'PUT /api/products/{id} src/main/kotlin/shop/Products.kt:11',
      'GET /api/products/files/{*path} src/main/kotlin/shop/Products.kt:10',
      'GET /health src/main/kotlin/shop/Application.kt:10',
      // Called from nowhere routing reaches: a guess, without a prefix.
      'GET /legacy src/main/kotlin/shop/Products.kt:16 (inferred)',
    ]);
    expect(result.routes.find((r) => r.path === '/api/products/files/{*path}')?.canonical).toBe(
      '/api/products/files/{*}',
    );
  });

  it('writes Ktor parameters as the manifest does', () => {
    expect(displayKtorPath('/users/{id?}')).toBe('/users/{id}');
    expect(displayKtorPath('/files/{path...}')).toBe('/files/{*path}');
    expect(displayKtorPath('/all/{...}')).toBe('/all/{*rest}');
    expect(displayKtorPath('')).toBe('/');
  });

  it('follows functions that call functions, once each, however they recurse', () => {
    const app = summarizeKtor(
      'App.kt',
      'fun Application.m() { routing { route("/v1") { outer() } } }\n' +
        'fun Route.outer() { route("/a") { inner() } }\n' +
        'fun Route.inner() { get("/b") { }\n inner() }\n',
    );
    expect(lines(resolveKtorRoutes([app]))).toEqual(['GET /v1/a/b App.kt:3']);
  });
});
