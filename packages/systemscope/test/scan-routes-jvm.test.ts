import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { neutralizeJvm, settingsOf } from '../src/scan/routes-jvm.ts';
import { scanProject } from '../src/scan/scan.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));

describe('Java and Kotlin', () => {
  it('reads Spring, JAX-RS on Quarkus and Micronaut, with context paths, constants and settings', async () => {
    const result = await scanProject(`${FIXTURES}jvm`);
    expect(
      result.routes.map(
        (r) =>
          `${r.method} ${r.path} ${r.evidence} ${r.framework}${r.confidence === 'inferred' ? ' (inferred)' : ''}`,
      ),
    ).toEqual([
      'GET /m/books micronaut/src/main/kotlin/books/BookController.kt:10 micronaut',
      'POST /m/books micronaut/src/main/kotlin/books/BookController.kt:16 micronaut',
      'GET /m/books/{isbn} micronaut/src/main/kotlin/books/BookController.kt:13 micronaut',
      'GET /q-api/hello quarkus/src/main/java/org/acme/GreetingResource.java:9 quarkus',
      'POST /q-api/hello/{name} quarkus/src/main/java/org/acme/GreetingResource.java:15 quarkus',
      'GET /q-api/pets/{id} quarkus/src/main/java/org/acme/PetsApi.java:9 quarkus',
      'GET /shop/admin/stats/daily spring/src/main/kotlin/com/example/shop/AdminController.kt:11 spring',
      'GET /shop/admin/stats/today spring/src/main/kotlin/com/example/shop/AdminController.kt:11 spring',
      'GET /shop/admin/stats/v/v1 spring/src/main/kotlin/com/example/shop/AdminController.kt:14 spring',
      'POST /shop/api/orders spring/src/main/java/com/example/shop/api/OrdersApi.java:11 spring (inferred)',
      'GET /shop/api/orders/{orderId} spring/src/main/java/com/example/shop/api/OrdersApi.java:8 spring (inferred)',
      'ALL /shop/health spring/src/main/java/com/example/shop/HealthController.java:10 spring',
      'GET /shop/products spring/src/main/java/com/example/shop/ProductController.java:10 spring',
      'POST /shop/products spring/src/main/java/com/example/shop/ProductController.java:20 spring',
      'DELETE /shop/products/{id} spring/src/main/java/com/example/shop/ProductController.java:30 spring',
      'GET /shop/products/{id} spring/src/main/java/com/example/shop/ProductController.java:15 spring',
      'PATCH /shop/products/{id} spring/src/main/java/com/example/shop/ProductController.java:25 spring',
      'PUT /shop/products/{id} spring/src/main/java/com/example/shop/ProductController.java:25 spring',
      'PATCH /shop/products/by-id/{id} spring/src/main/java/com/example/shop/ProductController.java:25 spring',
      'PUT /shop/products/by-id/{id} spring/src/main/java/com/example/shop/ProductController.java:25 spring',
    ]);
    // A Feign client and a MicroProfile REST client describe calls out, not routes in.
    expect(
      result.routes.some((r) => r.path.includes('charges') || r.path.includes('forecast')),
    ).toBe(false);
    expect(result.routes.find((r) => r.path === '/shop/api/orders')?.note).toBe(
      "It uses a setting's default value, which the environment can change.",
    );
  });

  it('reads settings from YAML, nested or dotted, and from properties files', () => {
    const yaml = settingsOf(
      'application.yml',
      'server:\n  servlet:\n    context-path: /api\nspring.webflux.base-path: /flux\n---\nserver:\n  port: 9\n',
    );
    expect(yaml.get('server.servlet.context-path')).toBe('/api');
    expect(yaml.get('spring.webflux.base-path')).toBe('/flux');
    expect(yaml.has('server.port')).toBe(false);
    const properties = settingsOf(
      'application.properties',
      '# a comment\nquarkus.http.root-path=/q\nserver.servlet.context-path : /ctx\n',
    );
    expect([...properties]).toEqual([
      ['quarkus.http.root-path', '/q'],
      ['server.servlet.context-path', '/ctx'],
    ]);
  });

  it('blanks comments, keeping strings and lines', () => {
    const source =
      '@GetMapping("/a") // @GetMapping("/b")\n/** @GetMapping("/c") */ String s = "//x";\n';
    const blank = neutralizeJvm(source);
    expect(blank).toHaveLength(source.length);
    expect(blank).toContain('@GetMapping("/a")');
    expect(blank).not.toContain('/b');
    expect(blank).not.toContain('/c');
    expect(blank).toContain('"//x"');
  });
});
