import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DriftItem } from '@systemscope/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { computeDrift, placeUnreadable } from '../src/drift/drift.ts';
import { loadManifest } from '../src/manifest/load.ts';
import { scanProject } from '../src/scan/scan.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const CODE: Record<string, string> = {
  'api/src/app.ts': [
    "import express from 'express';",
    "import { users } from './users';",
    'const app = express();',
    "app.get('/health', (req, res) => res.send('ok'));",
    "app.use('/users', users);",
    'export default app;',
  ].join('\n'),
  'api/src/users.ts': [
    "import { Router } from 'express';",
    'export const users = Router();',
    "users.get('/', (req, res) => res.json([]));",
    "users.get('/:id', (req, res) => res.json({}));",
  ].join('\n'),
  'worker/main.py': 'print("work")\n',
};

/** A project with the code above and this manifest; returns what drift finds. */
async function drift(manifest: string, extra: Record<string, string> = {}): Promise<DriftItem[]> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-drift-'));
  made.push(dir);
  for (const [path, content] of Object.entries({
    ...CODE,
    ...extra,
    'systemscope.yaml': manifest,
  })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  const loaded = await loadManifest(dir);
  if (!loaded.manifest || !loaded.graph) throw new Error(JSON.stringify(loaded.diagnostics));
  const scan = await scanProject(dir);
  const report = await computeDrift({
    loaded: { ...loaded, manifest: loaded.manifest, graph: loaded.graph },
    scan,
  });
  return report.items;
}

const IN_SYNC = [
  'version: 1',
  'name: Shop',
  'nodes:',
  '  api:',
  '    kind: service',
  '    tech: [typescript, express]',
  '    code: api',
  '    endpoints:',
  '      health: { method: GET, path: /health }',
  '      users.list: { method: GET, path: /users }',
  '      users.get: { method: GET, path: "/users/{id}" }',
  '',
].join('\n');

describe('drift between the map and the code', () => {
  it('finds nothing when they agree', async () => {
    expect(await drift(IN_SYNC)).toEqual([]);
  });

  it('matches a Rails glob route with the map’s catch-all endpoint', async () => {
    const map = [
      'version: 1',
      'name: Docs',
      'nodes:',
      '  docs:',
      '    kind: service',
      '    tech: [ruby, rails]',
      '    code: docs',
      '    endpoints:',
      '      files: { method: GET, path: "/files/{*path}" }',
      '',
    ].join('\n');
    const rails = {
      'docs/Gemfile': "gem 'rails', '~> 7.1'\n",
      'docs/config/routes.rb':
        "Rails.application.routes.draw do\n  get 'files/*path', to: 'files#show'\nend\n",
    };
    // Only the API's code from the shared files is not on this map: nothing else differs.
    const items = await drift(map, rails);
    expect(items.filter((item) => item.node === 'docs')).toEqual([]);
  });

  it('reports a workload Kubernetes runs that the map has no node for', async () => {
    const manifests = [
      'apiVersion: apps/v1',
      'kind: StatefulSet',
      'metadata: { name: db }',
      'spec: { template: { spec: { containers: [{ name: db, image: "postgres:16" }] } } }',
      '',
    ].join('\n');
    expect(await drift(IN_SYNC, { 'k8s/db.yaml': manifests })).toEqual([
      expect.objectContaining({
        kind: 'node-missing-in-map',
        severity: 'warning',
        message: 'k8s/db.yaml runs db (postgres:16), but the map has no node for it.',
        at: { file: 'k8s/db.yaml', line: 1 },
      }),
    ]);
  });

  it('reports a service Compose runs that the map has no node for, with the node to add', async () => {
    const compose = [
      'services:',
      '  api: { build: ./api, ports: ["3000:3000"] }',
      '  db: { image: "postgres:16" }',
      '  cache: { image: "redis:7" }',
      '  adminer: { image: adminer }',
      '',
    ].join('\n');
    const withDb = IN_SYNC.replace(
      'nodes:\n',
      'nodes:\n  store: { kind: database, tech: [postgresql] }\n',
    );
    const items = await drift(withDb, { 'docker-compose.yml': compose });
    // api is on the map by its folder, and db by its tech; cache and adminer are not.
    expect(items).toEqual([
      {
        kind: 'node-missing-in-map',
        severity: 'warning',
        fingerprint: expect.any(String),
        message: 'docker-compose.yml runs cache (redis:7), but the map has no node for it.',
        at: { file: 'docker-compose.yml', line: 4 },
        suggestion: {
          file: 'systemscope.yaml',
          under: 'nodes',
          yaml: 'cache: { kind: cache, tech: [redis], evidence: "docker-compose.yml:4", confidence: inferred }',
          add: {
            path: ['nodes', 'cache'],
            value: {
              kind: 'cache',
              tech: ['redis'],
              evidence: 'docker-compose.yml:4',
              confidence: 'inferred',
            },
          },
        },
      },
      expect.objectContaining({
        kind: 'node-missing-in-map',
        severity: 'info',
        message: 'docker-compose.yml runs adminer (adminer), but the map has no node for it.',
      }),
    ]);
    // A node of the same name counts, whatever its tech.
    const named = withDb.replace(
      'nodes:\n',
      'nodes:\n  cache: { kind: cache }\n  adminer: { kind: service }\n',
    );
    expect(await drift(named, { 'docker-compose.yml': compose })).toEqual([]);
  });

  it('reports a route missing from the map at its line, with YAML to add', async () => {
    const items = await drift(
      IN_SYNC.replace('      users.get: { method: GET, path: "/users/{id}" }\n', ''),
    );
    expect(items).toEqual([
      {
        kind: 'endpoint-missing-in-map',
        severity: 'error',
        fingerprint: expect.stringMatching(/^[0-9a-f]{12}$/),
        message: "GET /users/{id} is in api's code but not on the map.",
        node: 'api',
        route: { method: 'GET', path: '/users/{id}', canonical: '/users/{}' },
        at: { file: 'api/src/users.ts', line: 4 },
        suggestion: {
          file: 'systemscope.yaml',
          under: 'nodes.api.endpoints',
          yaml: 'users.get: { method: GET, path: "/users/{id}", evidence: "api/src/users.ts:4", confidence: confirmed }',
          add: {
            path: ['nodes', 'api', 'endpoints', 'users.get'],
            value: {
              method: 'GET',
              path: '/users/{id}',
              evidence: 'api/src/users.ts:4',
              confidence: 'confirmed',
            },
          },
        },
      },
    ]);
  });

  it('reports an endpoint missing from the code at its line in the manifest', async () => {
    const items = await drift(
      IN_SYNC.replace(
        '      health: { method: GET, path: /health }',
        '      health: { method: GET, path: /health }\n      orders: { method: POST, path: /orders }\n      maybe: { method: GET, path: /maybe, confidence: inferred }',
      ),
    );
    expect(items.map((i) => [i.kind, i.severity, i.endpoint, i.at])).toEqual([
      [
        'endpoint-missing-in-code',
        'error',
        'api.orders',
        { file: 'systemscope.yaml', line: 10, column: 7 },
      ],
      [
        'endpoint-missing-in-code',
        'warning',
        'api.maybe',
        { file: 'systemscope.yaml', line: 11, column: 7 },
      ],
    ]);
  });

  it('notes parts it cannot check, and code folders that are gone', async () => {
    const items = await drift(
      `${IN_SYNC}  worker:\n    kind: worker\n    tech: [typescript, remix]\n    code: worker\n    endpoints:\n      ping: { method: GET, path: /ping }\n  billing:\n    kind: service\n    endpoints:\n      pay: { method: POST, path: /pay }\n  old:\n    kind: service\n    tech: [express]\n    code: services/old\n`,
    );
    expect(items.map((i) => [i.kind, i.severity, i.node, i.message])).toEqual([
      ['code-folder-missing', 'error', 'old', "old's code folder services/old does not exist."],
      [
        'unverifiable',
        'info',
        'billing',
        "billing's endpoints cannot be checked: it has no code folder. Set code: to the folder of its source.",
      ],
      [
        'unverifiable',
        'info',
        'worker',
        "worker's endpoints cannot be checked yet: the scanner does not read its framework.",
      ],
    ]);
  });

  it('warns about evidence pointing at files that are gone', async () => {
    const items = await drift(
      IN_SYNC.replace(
        '      health: { method: GET, path: /health }',
        '      health: { method: GET, path: /health, evidence: "api/src/old.ts:4" }',
      ),
    );
    expect(items).toMatchObject([
      {
        kind: 'evidence-stale',
        severity: 'warning',
        message: 'Evidence api/src/old.ts:4 points at a file that no longer exists.',
        at: { file: 'systemscope.yaml', line: 9 },
      },
    ]);
  });

  it('counts routes in folders no node claims, without failing on them', async () => {
    const items = await drift(IN_SYNC, {
      'tools/admin.ts': [
        "import express from 'express';",
        'const admin = express();',
        "admin.get('/admin', (req, res) => res.end());",
      ].join('\n'),
    });
    expect(items).toMatchObject([
      {
        kind: 'unverifiable',
        severity: 'info',
        message: "1 route is in folders no node's code: points at, so it was not compared.",
      },
    ]);
  });

  it('keeps fingerprints when only lines move', async () => {
    const before = await drift(
      IN_SYNC.replace('      users.list: { method: GET, path: /users }\n', ''),
    );
    const after = await drift(
      IN_SYNC.replace('      users.list: { method: GET, path: /users }\n', ''),
      {
        'api/src/users.ts': `// moved down\n\n${CODE['api/src/users.ts']}`,
      },
    );
    expect(after[0]?.at?.line).toBe((before[0]?.at?.line ?? 0) + 2);
    expect(after[0]?.fingerprint).toBe(before[0]?.fingerprint);
  });
});

describe('routes mounted at a prefix the scan cannot read', () => {
  const PREFIXED = {
    'api/src/app.ts': [
      "import express from 'express';",
      "import { users } from './users';",
      'const app = express();',
      "app.get('/health', (req, res) => res.send('ok'));",
      'app.use(process.env.API_PREFIX, users);',
      'export default app;',
    ].join('\n'),
  };
  const map = (...endpoints: string[]) =>
    [
      'version: 1',
      'name: Shop',
      'nodes:',
      '  api:',
      '    kind: service',
      '    tech: [typescript, express]',
      '    code: api',
      '    endpoints:',
      '      health: { method: GET, path: /health }',
      ...endpoints.map((e) => `      ${e}`),
      '',
    ].join('\n');

  it('takes the prefix from the map, so a map that has it right passes', async () => {
    const items = await drift(
      map(
        'users.list: { method: GET, path: /api/v1/users }',
        'users.get: { method: GET, path: "/api/v1/users/{id}" }',
      ),
      PREFIXED,
    );
    expect(items).toEqual([]);
  });

  it('suggests what is missing with the prefix the map uses', async () => {
    const items = await drift(map('users.list: { method: GET, path: /api/v1/users }'), PREFIXED);
    expect(items.map((i) => [i.kind, i.severity, i.message, i.suggestion?.yaml])).toEqual([
      [
        'endpoint-missing-in-map',
        'warning',
        "GET /api/v1/users/{id} is in api's code but not on the map.",
        'api.v1.users.get: { method: GET, path: "/api/v1/users/{id}", evidence: "api/src/users.ts:4", confidence: inferred }',
      ],
    ]);
  });

  it('does not fail on endpoints it cannot be sure are gone', async () => {
    const items = await drift(map('orders.list: { method: GET, path: /orders }'), {
      ...PREFIXED,
      'api/src/users.ts': [
        "import { Router } from 'express';",
        'export const users = Router();',
        "users.get('/profile', (req, res) => res.json({}));",
      ].join('\n'),
    });
    expect(items.map((i) => [i.kind, i.severity, i.message])).toEqual([
      [
        'endpoint-missing-in-code',
        'warning',
        "GET /orders is on the map but not in api's code. Some of api's routes are mounted at a prefix the scan cannot read, so it may be one of them.",
      ],
      ['endpoint-missing-in-map', 'warning', "GET /profile is in api's code but not on the map."],
    ]);
  });

  it('places a prefix that sits in the middle of a path', () => {
    const route = {
      method: 'GET',
      path: '/api/items/{id}',
      canonical: '/api/items/{}',
      framework: 'express',
      evidence: 'src/items.ts:3',
      confidence: 'inferred' as const,
      note: 'It is mounted at a prefix the scan cannot read.',
      unreadablePrefix: { at: 'src/app.ts:9', before: '/api' },
    };
    const { routes, unplaced } = placeUnreadable(
      [route],
      [{ method: 'GET', canonical: '/api/v2/items/{}', path: '/api/v2/items/{itemId}' }],
    );
    expect(unplaced).toBe(0);
    expect(routes[0]).toMatchObject({
      path: '/api/v2/items/{id}',
      canonical: '/api/v2/items/{}',
      note: 'It is mounted at a prefix the scan cannot read. The map puts it under /v2.',
    });
  });
});

describe('arrows the calls show', () => {
  const WEB = {
    'web/src/api.ts': [
      "export const me = () => fetch('/users/1');",
      "export const pay = () => fetch('https://api.stripe.com/v1/charges', { method: 'POST' });",
    ].join('\n'),
  };
  const map = (uses: string) =>
    [
      'version: 1',
      'name: Shop',
      'nodes:',
      '  web:',
      '    kind: frontend',
      '    code: web',
      uses,
      '  api:',
      '    kind: service',
      '    tech: [typescript, express]',
      '    code: api',
      '    endpoints:',
      '      health: { method: GET, path: /health }',
      '      users.list: { method: GET, path: /users }',
      '      users.get: { method: GET, path: "/users/{id}" }',
      '  payments:',
      '    kind: external',
      '    hosts: [api.stripe.com]',
      '',
    ]
      .filter((line) => line !== '')
      .join('\n');

  it('says when a part calls another, or an outside service, with no arrow on the map', async () => {
    const items = await drift(map(''), WEB);
    expect(items.map((i) => [i.kind, i.severity, i.message, i.suggestion?.yaml])).toEqual([
      [
        'edge-missing-in-map',
        'error',
        'web calls api (GET /users/1), but the map has no arrow from web to api.',
        '- { to: api, protocol: http, evidence: "web/src/api.ts:1", confidence: confirmed }',
      ],
      [
        'edge-missing-in-map',
        'error',
        'web calls payments (POST /v1/charges), but the map has no arrow from web to payments.',
        '- { to: payments, protocol: http, evidence: "web/src/api.ts:2", confidence: confirmed }',
      ],
    ]);
  });

  const SEARCH = {
    node: [
      '  search:',
      '    kind: service',
      '    tech: [typescript, express]',
      '    code: search',
      '    endpoints:',
      '      health: { method: GET, path: /health }',
    ].join('\n'),
    code: [
      "import express from 'express';",
      'const app = express();',
      "app.get('/health', (req, res) => res.send('ok'));",
      'export default app;',
    ].join('\n'),
  };
  const withSearch = `${map('    uses: [{ to: api, protocol: http }, { to: payments, protocol: http }]')}\n${SEARCH.node}\n`;

  it('draws no arrow for a call to the caller itself, or one several parts could answer', async () => {
    const items = await drift(withSearch, {
      ...WEB,
      // The API's smoke script checks its own service; the web app's status page could mean
      // the API or search: neither says which part calls which.
      'api/scripts/smoke.mjs': 'await fetch(`${BASE}/health`);',
      'web/src/status.ts': "export const up = () => fetch('/health');",
      'search/src/app.ts': SEARCH.code,
    });
    expect(items.filter((i) => i.kind === 'edge-missing-in-map')).toEqual([]);
  });

  it('takes the part a call names when several answer it, and only warns', async () => {
    const items = await drift(withSearch, {
      ...WEB,
      'web/src/search.ts':
        'export const up = () => fetch(`${import.meta.env.VITE_SEARCH_URL}/health`);',
      'search/src/app.ts': SEARCH.code,
    });
    expect(
      items
        .filter((i) => i.kind === 'edge-missing-in-map')
        .map((i) => [i.severity, i.message, i.suggestion?.yaml]),
    ).toEqual([
      [
        'warning',
        'web calls search (GET /health), but the map has no arrow from web to search.',
        '- { to: search, protocol: http, evidence: "web/src/search.ts:1", confidence: inferred }',
      ],
    ]);
  });

  it("links calls to the map's endpoints of a part no detector reads", async () => {
    const gallery = [
      '  gallery:',
      '    kind: service',
      '    tech: [python]',
      '    code: gallery',
      '    endpoints:',
      '      photos.get: { method: GET, path: "/api/photos/{id}" }',
    ].join('\n');
    const code = {
      ...WEB,
      'web/src/gallery.ts': 'export const photo = (id: string) => fetch(`/api/photos/${id}`);',
      'gallery/server.py': 'import http.server\n',
      // The API has a route that ends alike: alone, the call would look like one to the API.
      'api/src/app.ts': [
        "import express from 'express';",
        "import { users } from './users';",
        'const app = express();',
        "app.get('/health', (req, res) => res.send('ok'));",
        "app.get('/photos/:id', (req, res) => res.json({}));",
        "app.use('/users', users);",
        'export default app;',
      ].join('\n'),
    };
    const uses = '{ to: api, protocol: http }, { to: payments, protocol: http }';
    const missing = await drift(`${map(`    uses: [${uses}]`)}\n${gallery}\n`, code);
    expect(
      missing.filter((i) => i.kind === 'edge-missing-in-map').map((i) => [i.severity, i.message]),
    ).toEqual([
      [
        'error',
        'web calls gallery (GET /api/photos/{id}), but the map has no arrow from web to gallery.',
      ],
    ]);
    const drawn = await drift(
      `${map(`    uses: [${uses}, { to: gallery, protocol: http }]`)}\n${gallery}\n`,
      code,
    );
    expect(drawn.filter((i) => i.kind === 'edge-missing-in-map')).toEqual([]);
  });

  it('says what to add as data too, for the map to add it', async () => {
    const items = await drift(map(''), WEB);
    expect(items.map((i) => i.suggestion?.add)).toEqual([
      {
        path: ['nodes', 'web', 'uses'],
        value: {
          to: 'api',
          protocol: 'http',
          evidence: 'web/src/api.ts:1',
          confidence: 'confirmed',
        },
        append: true,
      },
      {
        path: ['nodes', 'web', 'uses'],
        value: {
          to: 'payments',
          protocol: 'http',
          evidence: 'web/src/api.ts:2',
          confidence: 'confirmed',
        },
        append: true,
      },
    ]);
  });

  it('is content when the arrows are there', async () => {
    const items = await drift(
      map('    uses: [{ to: api, protocol: http }, { to: payments, protocol: http }]'),
      WEB,
    );
    expect(items.filter((i) => i.kind === 'edge-missing-in-map')).toEqual([]);
  });
});
