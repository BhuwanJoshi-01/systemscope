import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { displayGoPath, neutralizeGo } from '../src/scan/routes-go.ts';
import { scanProject } from '../src/scan/scan.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));
const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

async function routes(dir: string): Promise<string[]> {
  const result = await scanProject(dir);
  return result.routes.map(
    (r) =>
      `${r.method} ${r.path} ${r.evidence} ${r.framework}${r.confidence === 'inferred' ? ' (inferred)' : ''}`,
  );
}

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-go-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

describe('Go', () => {
  it('reads gin, chi, echo, fiber, gorilla/mux and net/http, through groups, mounts and packages', async () => {
    expect(await routes(join(FIXTURES, 'go'))).toEqual([
      'GET / cmd/echo/main.go:7 echo',
      'DELETE /admin/cache internal/ginroutes/routes.go:8 gin',
      'GET /admin/stats internal/ginroutes/routes.go:7 gin',
      'POST /admin/users cmd/echo/main.go:9 echo',
      'GET /api/books cmd/fiber/main.go:8 fiber',
      'PUT /api/books/{id} cmd/fiber/main.go:9 fiber',
      'GET /api/files/{*} cmd/chi/main.go:33 chi',
      'ALL /api/health cmd/gorilla/main.go:24 gorilla-mux',
      'GET /api/items/{id} cmd/chi/main.go:34 chi',
      'POST /api/login cmd/chi/main.go:31 chi',
      'GET /api/time cmd/stdlib/main.go:12 net-http',
      'GET /articles cmd/gorilla/main.go:21 gorilla-mux',
      'PATCH /articles/{id} cmd/gorilla/main.go:22 gorilla-mux',
      'PUT /articles/{id} cmd/gorilla/main.go:22 gorilla-mux',
      'ALL /files/{*path} cmd/stdlib/main.go:10 net-http',
      'GET /health cmd/gin/main.go:13 gin',
      'ALL /legacy cmd/stdlib/main.go:14 net-http',
      'GET /orders cmd/chi/main.go:14 chi',
      'POST /orders cmd/chi/main.go:15 chi',
      'DELETE /orders/{orderID} cmd/chi/main.go:18 chi',
      'GET /orders/{orderID} cmd/chi/main.go:17 chi',
      'GET /ping cmd/chi/main.go:26 chi',
      'ALL /static/ cmd/stdlib/main.go:9 net-http',
      'GET /status cmd/echo/main.go:10 echo',
      'HEAD /status cmd/echo/main.go:10 echo',
      'POST /users cmd/stdlib/main.go:8 net-http',
      'GET /users/{id} cmd/stdlib/main.go:7 net-http',
      'GET /v1/products cmd/gin/main.go:17 gin',
      'POST /v1/products cmd/gin/main.go:18 gin',
      'GET /v1/users/{id} cmd/gin/main.go:20 gin',
      'ALL /v1/users/{id}/files/{*path} cmd/gin/main.go:21 gin',
      'ALL /v2/proxy/{*} cmd/fiber/main.go:11 fiber',
      'GET /version cmd/chi/main.go:27 chi',
    ]);
  });

  it('says why a route is inferred: a prefix from the environment, or a router nothing uses', async () => {
    const dir = await project({
      'go.mod': 'module example.com/svc\n\ngo 1.23\n',
      'main.go': [
        'package main',
        '',
        'import (',
        '\t"os"',
        '',
        '\t"github.com/gin-gonic/gin"',
        ')',
        '',
        'func main() {',
        '\tr := gin.New()',
        '\tapi := r.Group(os.Getenv("API_PREFIX"))',
        '\tapi.GET("/items", items)',
        '}',
      ].join('\n'),
      'unused.go': [
        'package main',
        '',
        'import "github.com/gin-gonic/gin"',
        '',
        'func adminRoutes(r *gin.Engine) {',
        '\tr.GET("/admin", admin)',
        '}',
      ].join('\n'),
    });
    const result = await scanProject(dir);
    expect(result.routes.map((r) => [r.path, r.note, r.unreadablePrefix])).toEqual([
      ['/admin', 'Its router is not mounted anywhere the scan could follow.', undefined],
      [
        '/items',
        'It is mounted at a prefix the scan cannot read.',
        { at: 'main.go:11', before: '' },
      ],
    ]);
  });

  it('follows a router handed to a method, found by its name', async () => {
    const dir = await project({
      'go.mod': 'module example.com/svc\n\ngo 1.23\n',
      'main.go': [
        'package main',
        '',
        'import "github.com/go-chi/chi/v5"',
        '',
        'func main() {',
        '\tr := chi.NewRouter()',
        '\th := &Handler{}',
        '\th.Register(r)',
        '}',
      ].join('\n'),
      'handler.go': [
        'package main',
        '',
        'import "github.com/go-chi/chi/v5"',
        '',
        'type Handler struct{}',
        '',
        'func (h *Handler) Register(r chi.Router) {',
        '\tr.Get("/things", h.list)',
        '}',
      ].join('\n'),
    });
    expect(await routes(dir)).toEqual(['GET /things handler.go:8 chi']);
  });

  it('blanks comments, keeping strings and lines', () => {
    const source = 'r.GET("/a") // r.GET("/b")\n/* r.GET("/c")\n*/ s := `// not a comment`\n';
    const blank = neutralizeGo(source);
    expect(blank).toHaveLength(source.length);
    expect(blank).toContain('r.GET("/a")');
    expect(blank).not.toContain('/b');
    expect(blank).not.toContain('/c');
    expect(blank).toContain('`// not a comment`');
  });

  it('writes every router style of path as the manifest does', () => {
    expect(displayGoPath('/users/:id/files/*path')).toBe('/users/{id}/files/{*path}');
    expect(displayGoPath('/items/{id:[0-9]{4}}')).toBe('/items/{id}');
    expect(displayGoPath('/files/{path...}')).toBe('/files/{*path}');
    expect(displayGoPath('/exact/{$}')).toBe('/exact/');
    expect(displayGoPath('/proxy/*')).toBe('/proxy/{*}');
    expect(displayGoPath('/books/:id?')).toBe('/books/{id}');
  });
});
