import { fileURLToPath } from 'node:url';
import { canonicalize } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { displayRustPath, neutralizeRust } from '../src/scan/routes-rust.ts';
import { scanProject } from '../src/scan/scan.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));

describe('Rust', () => {
  it('reads axum routers and actix-web apps: nests, merges, scopes, services and configure', async () => {
    const result = await scanProject(`${FIXTURES}rust`);
    expect(
      result.routes.map(
        (r) =>
          `${r.method} ${r.path} ${r.evidence} ${r.framework}${r.confidence === 'inferred' ? ' (inferred)' : ''}`,
      ),
    ).toEqual([
      'GET / actix-api/src/main.rs:5 actix',
      'GET / axum-api/src/main.rs:12 axum',
      'GET /api/admin/stats actix-api/src/admin.rs:4 actix',
      'GET /api/files/{*path} axum-api/src/main.rs:25 axum',
      'GET /api/items axum-api/src/main.rs:23 axum',
      'POST /api/items axum-api/src/main.rs:23 axum',
      'DELETE /api/items/{id} axum-api/src/main.rs:24 axum',
      'GET /api/items/{id} axum-api/src/main.rs:24 axum',
      'ALL /api/ping actix-api/src/admin.rs:5 actix',
      'GET /api/users/{user_id} actix-api/src/main.rs:15 actix',
      'POST /echo actix-api/src/main.rs:10 actix',
      'GET /health axum-api/src/main.rs:13 axum',
      'HEAD /health axum-api/src/main.rs:13 axum',
      'GET /hey actix-api/src/main.rs:27 actix',
      'DELETE /items/{id} actix-api/src/main.rs:31 actix',
      'GET /items/{id} actix-api/src/main.rs:30 actix',
      'GET /unused actix-api/src/admin.rs:8 actix (inferred)',
      'GET /users/{id} axum-api/src/users.rs:8 axum',
      'PATCH /users/{id} axum-api/src/users.rs:8 axum',
      'ALL /webhook axum-api/src/users.rs:9 axum',
    ]);
  });

  it('writes both axum path syntaxes and actix tails as the manifest does', () => {
    expect(displayRustPath('/users/:id/files/*rest')).toBe('/users/{id}/files/{*rest}');
    expect(displayRustPath('/users/{id}/files/{*rest}')).toBe('/users/{id}/files/{*rest}');
    // actix: a pattern that crosses slashes is the rest of the path; one that does not is a segment.
    expect(displayRustPath('/static/{tail:.*}')).toBe('/static/{*tail}');
    expect(displayRustPath('/static/{tail:.+}')).toBe('/static/{*tail}');
    expect(canonicalize(displayRustPath('/static/{tail:.*}'), 'openapi')).toBe('/static/{*}');
    expect(displayRustPath('/users/{id:\\d+}')).toBe('/users/{id}');
  });

  it('blanks comments, nested ones too, and keeps strings and raw strings', () => {
    const source =
      'r.route("/a", get(a)); // .route("/b")\n/* outer /* .route("/c") */ still */ let s = r#"// not"#;\n';
    const blank = neutralizeRust(source);
    expect(blank).toHaveLength(source.length);
    expect(blank).toContain('"/a"');
    expect(blank).not.toContain('/b');
    expect(blank).not.toContain('/c');
    expect(blank).not.toContain('still');
    expect(blank).toContain('r#"// not"#');
  });
});
