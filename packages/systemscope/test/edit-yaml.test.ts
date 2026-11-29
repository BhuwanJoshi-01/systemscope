import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EditError, type EditOp, type ManifestPath } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { editYaml } from '../src/edit/yaml-edit.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/edit/', import.meta.url));
const fixture = (name: string) => readFileSync(`${FIXTURES}${name}`, 'utf8');
const DEMO = fileURLToPath(
  new URL('../../../examples/demo-shop/systemscope.yaml', import.meta.url),
);

/** The lines that differ between two texts: what the edit removed and what it added. */
function hunk(before: string, after: string) {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return { removed: a.slice(start, endA), added: b.slice(start, endB) };
}

interface Case {
  fixture: string;
  path: ManifestPath;
  value: string | number | boolean | null;
  from: string;
  to: string;
}

/** One scalar edit per style of YAML, and the one line each may change. */
const CASES: Case[] = [
  {
    fixture: 'basic.yaml',
    path: ['nodes', 'api', 'label'],
    value: 'Shop API',
    from: '    label: API',
    to: '    label: Shop API',
  },
  {
    fixture: 'four-space.yaml',
    path: ['nodes', 'api', 'kind'],
    value: 'worker',
    from: '        kind: service',
    to: '        kind: worker',
  },
  {
    fixture: 'comments.yaml',
    path: ['nodes', 'api', 'label'],
    value: 'Shop API',
    from: '    label: API      # shown on the card',
    to: '    label: Shop API      # shown on the card',
  },
  {
    fixture: 'quoted-double.yaml',
    path: ['name'],
    value: 'Shop & Co',
    from: 'name: "Shop"',
    to: 'name: "Shop & Co"',
  },
  {
    fixture: 'quoted-double.yaml',
    path: ['nodes', 'api', 'label'],
    value: 'API v2',
    from: '  api: { kind: "service", label: "API" }',
    to: '  api: { kind: "service", label: "API v2" }',
  },
  {
    fixture: 'quoted-single.yaml',
    path: ['nodes', 'api', 'label'],
    value: "it's",
    from: "    label: 'API'",
    to: "    label: 'it''s'",
  },
  {
    fixture: 'flow-nodes.yaml',
    path: ['nodes', 'db', 'label'],
    value: 'Orders, live',
    from: '  db: { kind: database, label: Orders }',
    to: '  db: { kind: database, label: "Orders, live" }',
  },
  {
    fixture: 'flow-nodes.yaml',
    path: ['nodes', 'api', 'uses', 0, 'protocol'],
    value: 'grpc',
    from: '  api: { kind: service, label: API, uses: [{ to: db, protocol: sql }] }',
    to: '  api: { kind: service, label: API, uses: [{ to: db, protocol: grpc }] }',
  },
  {
    fixture: 'endpoints-flow.yaml',
    path: ['nodes', 'api', 'endpoints', 'users.get', 'path'],
    value: '/users/{id}',
    from: '      users.get: { method: GET, path: /users, summary: List users }',
    to: '      users.get: { method: GET, path: "/users/{id}", summary: List users }',
  },
  {
    fixture: 'block-scalar.yaml',
    path: ['nodes', 'api', 'label'],
    value: 'Shop API',
    from: '    label: API',
    to: '    label: Shop API',
  },
  {
    fixture: 'anchors.yaml',
    path: ['nodes', 'search', 'label'],
    value: 'Find',
    from: '    label: Search',
    to: '    label: Find',
  },
  {
    fixture: 'document-markers.yaml',
    path: ['nodes', 'api', 'kind'],
    value: 'worker',
    from: '  api: { kind: service }',
    to: '  api: { kind: worker }',
  },
  {
    fixture: 'no-final-newline.yaml',
    path: ['nodes', 'api', 'label'],
    value: 'Shop API',
    from: '    label: API',
    to: '    label: Shop API',
  },
  {
    fixture: 'blank-lines.yaml',
    path: ['nodes', 'api', 'label'],
    value: 'Shop API',
    from: '    label: API',
    to: '    label: Shop API',
  },
  {
    fixture: 'unicode.yaml',
    path: ['nodes', 'api', 'label'],
    value: 'Café crème',
    from: '    label: Café ☕',
    to: '    label: Café crème',
  },
  {
    fixture: 'numbers-bools.yaml',
    path: ['nodes', 'api', 'limits', 'requests'],
    value: 50,
    from: '    limits: { requests: 20, window: 60s }',
    to: '    limits: { requests: 50, window: 60s }',
  },
  {
    fixture: 'numbers-bools.yaml',
    path: ['environments', 'local', 'default'],
    value: false,
    from: '    default: true',
    to: '    default: false',
  },
  {
    fixture: 'numbers-bools.yaml',
    path: ['environments', 'local', 'readOnly'],
    value: null,
    from: '    readOnly: false',
    to: '    readOnly: null',
  },
  {
    fixture: 'looks-like-a-number.yaml',
    path: ['vars', 'release'],
    value: '2.0',
    from: '  release: "1.0"',
    to: '  release: "2.0"',
  },
  {
    fixture: 'looks-like-a-number.yaml',
    path: ['vars', 'region'],
    value: '42',
    from: '  region: eu',
    to: '  region: "42"',
  },
  {
    fixture: 'looks-like-a-number.yaml',
    path: ['vars', 'region'],
    value: 'true',
    from: '  region: eu',
    to: '  region: "true"',
  },
  {
    fixture: 'long-lines.yaml',
    path: ['nodes', 'api', 'endpoints', 'orders.create', 'auth'],
    value: 'admin',
    from: '      orders.create: { method: POST, path: /v1/orders, summary: Create an order for the signed-in shopper, auth: shopper, touches: [db, queue, cache], evidence: "api/src/routes/orders.ts:120", confidence: confirmed }',
    to: '      orders.create: { method: POST, path: /v1/orders, summary: Create an order for the signed-in shopper, auth: admin, touches: [db, queue, cache], evidence: "api/src/routes/orders.ts:120", confidence: confirmed }',
  },
  {
    fixture: 'compact-seq.yaml',
    path: ['nodes', 'web', 'uses', 1, 'protocol'],
    value: 'grpc',
    from: '      protocol: http',
    to: '      protocol: grpc',
  },
  {
    fixture: 'block-seq.yaml',
    path: ['nodes', 'web', 'uses', 0, 'label'],
    value: 'reads',
    from: '        label: calls',
    to: '        label: reads',
  },
  {
    fixture: 'modeline.yaml',
    path: ['name'],
    value: 'Shop & Co',
    from: 'name: Shop',
    to: 'name: Shop & Co',
  },
  {
    fixture: 'starter.yaml',
    path: ['nodes', 'api', 'endpoints', 'users.get', 'evidence'],
    value: 'api/src/users.ts:12',
    from: '      users.get: { method: GET, path: "/users/{id}", evidence: "api/src/users.ts:9", confidence: confirmed }',
    to: '      users.get: { method: GET, path: "/users/{id}", evidence: "api/src/users.ts:12", confidence: confirmed }',
  },
  {
    fixture: 'includes-part.yaml',
    path: ['tests', 'worker-up', 'target'],
    value: 'api',
    from: '  worker-up: { type: health, target: worker }',
    to: '  worker-up: { type: health, target: api }',
  },
];

describe('editing a scalar in place', () => {
  it.each(CASES)('$fixture: $path', ({ fixture: name, path, value, from, to }) => {
    const source = fixture(name);
    const after = editYaml(source, { op: 'set', path, value });
    expect(hunk(source, after)).toEqual({ removed: [from], added: [to] });
  });

  it('keeps Windows line endings, a byte order mark and a missing final newline', () => {
    const lf = fixture('basic.yaml');
    const crlf = lf.replace(/\n/g, '\r\n');
    const edit: EditOp = { op: 'set', path: ['nodes', 'api', 'label'], value: 'Shop API' };
    expect(hunk(crlf, editYaml(crlf, edit))).toEqual({
      removed: ['    label: API\r'],
      added: ['    label: Shop API\r'],
    });
    const bom = `﻿${crlf.slice(0, -2)}`;
    const after = editYaml(bom, edit);
    expect(after.startsWith('﻿version: 1\r\n')).toBe(true);
    expect(after.endsWith('}')).toBe(true);
    expect(hunk(bom, after).added).toEqual(['    label: Shop API\r']);
  });

  it('changes one line of the demo manifest', () => {
    const source = readFileSync(DEMO, 'utf8');
    const after = editYaml(source, {
      op: 'set',
      path: ['nodes', 'api', 'label'],
      value: 'The API',
    });
    const { removed, added } = hunk(source, after);
    expect(removed).toHaveLength(1);
    expect(added).toEqual([removed[0]?.replace(/label: .*/, 'label: The API')]);
  });
});

interface Addition {
  fixture: string;
  edit: EditOp;
  removed?: string[];
  added: string[];
}

/** New entries and items, in the style of what is around them, and nothing else changed. */
const ADDITIONS: Addition[] = [
  {
    fixture: 'basic.yaml',
    edit: { op: 'set', path: ['nodes', 'db'], value: { kind: 'database', label: 'Orders' } },
    added: ['  db:', '    kind: database', '    label: Orders'],
  },
  {
    fixture: 'basic.yaml',
    edit: {
      op: 'set',
      path: ['nodes', 'api', 'endpoints', 'orders.list'],
      value: { method: 'GET', path: '/orders' },
    },
    added: ['      orders.list: { method: GET, path: /orders }'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'append', path: ['nodes', 'web', 'uses'], value: { to: 'cdn', protocol: 'http' } },
    added: ['      - { to: cdn, protocol: http }'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'append', path: ['nodes', 'api', 'uses'], value: { to: 'db', protocol: 'sql' } },
    added: ['    uses:', '      - { to: db, protocol: sql }'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'owner'], value: 'team-a' },
    added: ['    owner: team-a'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'set', path: ['tests'], value: { up: { type: 'health', target: 'api' } } },
    added: ['tests:', '  up: { type: health, target: api }'],
  },
  {
    fixture: 'four-space.yaml',
    edit: {
      op: 'set',
      path: ['nodes', 'api', 'endpoints', 'ready'],
      value: { method: 'GET', path: '/ready' },
    },
    added: ['            ready: { method: GET, path: /ready }'],
  },
  {
    fixture: 'four-space.yaml',
    edit: { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } },
    added: ['    db:', '        kind: database'],
  },
  {
    fixture: 'comments.yaml',
    edit: { op: 'set', path: ['nodes', 'web'], value: { kind: 'frontend' } },
    added: ['  web:', '    kind: frontend'],
  },
  {
    fixture: 'flow-nodes.yaml',
    edit: { op: 'set', path: ['nodes', 'cache'], value: { kind: 'cache' } },
    added: ['  cache: { kind: cache }'],
  },
  {
    fixture: 'flow-nodes.yaml',
    edit: { op: 'set', path: ['nodes', 'db', 'tech'], value: ['postgresql'] },
    removed: ['  db: { kind: database, label: Orders }'],
    added: ['  db: { kind: database, label: Orders, tech: [postgresql] }'],
  },
  {
    fixture: 'flow-nodes.yaml',
    edit: { op: 'append', path: ['nodes', 'api', 'uses'], value: { to: 'cache' } },
    removed: ['  api: { kind: service, label: API, uses: [{ to: db, protocol: sql }] }'],
    added: [
      '  api: { kind: service, label: API, uses: [{ to: db, protocol: sql }, { to: cache }] }',
    ],
  },
  {
    fixture: 'quoted-double.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'owner'], value: 'team-a' },
    removed: ['  api: { kind: "service", label: "API" }'],
    added: ['  api: { kind: "service", label: "API", owner: team-a }'],
  },
  {
    fixture: 'compact-seq.yaml',
    edit: {
      op: 'append',
      path: ['nodes', 'web', 'uses'],
      value: { to: 'queue', protocol: 'amqp' },
    },
    added: ['    - to: queue', '      protocol: amqp'],
  },
  {
    fixture: 'block-seq.yaml',
    edit: { op: 'append', path: ['nodes', 'web', 'uses'], value: { to: 'queue' } },
    added: ['      - to: queue'],
  },
  {
    fixture: 'includes-part.yaml',
    edit: {
      op: 'set',
      path: ['tests', 'worker-ready'],
      value: { type: 'health', target: 'worker' },
    },
    added: ['  worker-ready: { type: health, target: worker }'],
  },
  {
    fixture: 'document-markers.yaml',
    edit: { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } },
    added: ['  db: { kind: database }'],
  },
  {
    fixture: 'blank-lines.yaml',
    edit: { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } },
    added: ['  db:', '    kind: database'],
  },
  {
    fixture: 'block-scalar.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'owner'], value: 'team-a' },
    added: ['    owner: team-a'],
  },
  {
    fixture: 'modeline.yaml',
    edit: { op: 'set', path: ['nodes', 'web'], value: { kind: 'frontend' } },
    added: ['  web: { kind: frontend }'],
  },
  {
    fixture: 'unicode.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'description'], value: 'Serves café orders ☕' },
    added: ['    description: Serves café orders ☕'],
  },
  {
    fixture: 'starter.yaml',
    edit: {
      op: 'set',
      path: ['nodes', 'api', 'endpoints', 'users.list'],
      value: { method: 'GET', path: '/users', confidence: 'inferred' },
    },
    added: ['      users.list: { method: GET, path: /users, confidence: inferred }'],
  },
  {
    fixture: 'no-final-newline.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'owner'], value: 'team-a' },
    added: ['    owner: team-a'],
  },
  {
    fixture: 'starter.yaml',
    edit: {
      op: 'append',
      path: ['nodes', 'api', 'uses'],
      value: { to: 'db', protocol: 'sql', evidence: 'api/src/db.ts:3' },
    },
    added: ['    uses:', '      - { to: db, protocol: sql, evidence: "api/src/db.ts:3" }'],
  },
  {
    fixture: 'looks-like-a-number.yaml',
    edit: { op: 'set', path: ['vars', 'my key'], value: 'yes' },
    added: ['  "my key": yes'],
  },
  {
    fixture: 'empty-sections.yaml',
    edit: { op: 'set', path: ['groups', 'core'], value: { label: 'Core' } },
    removed: ['groups: {}'],
    added: ['groups:', '  core: { label: Core }'],
  },
  {
    fixture: 'empty-sections.yaml',
    edit: { op: 'set', path: ['nodes', 'web', 'owner'], value: 'team-a' },
    removed: ['    owner:'],
    added: ['    owner: team-a'],
  },
  {
    fixture: 'empty-sections.yaml',
    edit: { op: 'set', path: ['nodes', 'web', 'tech'], value: ['react'] },
    removed: ['    tech:'],
    added: ['    tech: [react]'],
  },
  {
    fixture: 'empty-sections.yaml',
    edit: { op: 'append', path: ['nodes', 'web', 'uses'], value: { to: 'api', protocol: 'http' } },
    removed: ['    uses: []'],
    added: ['    uses:', '      - { to: api, protocol: http }'],
  },
  {
    fixture: 'empty-sections.yaml',
    edit: { op: 'set', path: ['tests', 'up'], value: { type: 'health', target: 'web' } },
    removed: ['tests: {}'],
    added: ['tests:', '  up: { type: health, target: web }'],
  },
];

describe('adding entries and items', () => {
  it.each(ADDITIONS)(
    '$fixture: $edit.op $edit.path',
    ({ fixture: name, edit, removed = [], added }) => {
      const source = fixture(name);
      expect(hunk(source, editYaml(source, edit))).toEqual({ removed, added });
    },
  );

  it("adds lines with the file's own line endings, and keeps a missing final newline missing", () => {
    const crlf = fixture('basic.yaml').replace(/\n/g, '\r\n');
    const after = editYaml(crlf, { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } });
    expect(hunk(crlf, after).added).toEqual(['  db:\r', '    kind: database\r']);
    const bare = fixture('no-final-newline.yaml');
    expect(
      editYaml(bare, { op: 'set', path: ['nodes', 'api', 'owner'], value: 'a' }).endsWith(
        'owner: a',
      ),
    ).toBe(true);
  });
});

/** Removals and replacements: the lines of what goes, and what takes its place. */
const CHANGES: Addition[] = [
  {
    fixture: 'basic.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'endpoints', 'users.get'] },
    removed: ['      users.get: { method: GET, path: "/users/{id}" }'],
    added: [],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'remove', path: ['nodes', 'web'] },
    removed: [
      '  web:',
      '    kind: frontend',
      '    label: Web shop',
      '    uses:',
      '      - { to: api, protocol: http }',
    ],
    added: [],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'remove', path: ['nodes', 'web', 'uses', 0] },
    removed: ['    uses:', '      - { to: api, protocol: http }'],
    added: ['    uses: []'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'tech', 0] },
    removed: ['    tech: [typescript, express]'],
    added: ['    tech: [express]'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'tech', 1] },
    removed: ['    tech: [typescript, express]'],
    added: ['    tech: [typescript]'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'remove', path: ['name'] },
    removed: ['name: Shop'],
    added: [],
  },
  {
    fixture: 'comments.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'label'] },
    removed: ['    label: API      # shown on the card'],
    added: [],
  },
  {
    fixture: 'flow-nodes.yaml',
    edit: { op: 'remove', path: ['nodes', 'db', 'label'] },
    removed: ['  db: { kind: database, label: Orders }'],
    added: ['  db: { kind: database }'],
  },
  {
    fixture: 'flow-nodes.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'uses', 0] },
    removed: ['  api: { kind: service, label: API, uses: [{ to: db, protocol: sql }] }'],
    added: ['  api: { kind: service, label: API, uses: [] }'],
  },
  {
    fixture: 'compact-seq.yaml',
    edit: { op: 'remove', path: ['nodes', 'web', 'uses', 0] },
    removed: ['    - to: api', '      protocol: http'],
    added: [],
  },
  {
    fixture: 'block-seq.yaml',
    edit: { op: 'remove', path: ['nodes', 'web', 'uses', 0, 'to'] },
    removed: ['      - to: api', '        protocol: http'],
    added: ['      - protocol: http'],
  },
  {
    fixture: 'block-scalar.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'description'] },
    removed: ['    description: >', '      Answers the web shop', '      and the mobile app.'],
    added: [],
  },
  {
    fixture: 'empty-sections.yaml',
    edit: { op: 'remove', path: ['nodes', 'web', 'owner'] },
    removed: ['    owner:'],
    added: [],
  },
  {
    fixture: 'four-space.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'endpoints', 'health'] },
    removed: ['        endpoints:', '            health: { method: GET, path: /health }'],
    added: ['        endpoints: {}'],
  },
  {
    fixture: 'includes-part.yaml',
    edit: { op: 'remove', path: ['tests', 'worker-up'] },
    removed: ['tests:', '  worker-up: { type: health, target: worker }'],
    added: ['tests: {}'],
  },
  {
    fixture: 'document-markers.yaml',
    edit: { op: 'remove', path: ['nodes', 'api'] },
    removed: ['nodes:', '  api: { kind: service }'],
    added: ['nodes: {}'],
  },
  {
    fixture: 'no-final-newline.yaml',
    edit: { op: 'remove', path: ['nodes', 'api', 'label'] },
    removed: ['    label: API'],
    added: [],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'tech'], value: ['node', 'hono'] },
    removed: ['    tech: [typescript, express]'],
    added: ['    tech: [node, hono]'],
  },
  {
    fixture: 'basic.yaml',
    edit: {
      op: 'set',
      path: ['nodes', 'web', 'uses'],
      value: [{ to: 'api', protocol: 'websocket' }],
    },
    removed: ['      - { to: api, protocol: http }'],
    added: ['      - { to: api, protocol: websocket }'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'label'], value: { text: 'API' } },
    removed: ['    label: API'],
    added: ['    label: { text: API }'],
  },
  {
    fixture: 'basic.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'endpoints'], value: 'none' },
    removed: [
      '    endpoints:',
      '      health: { method: GET, path: /health }',
      '      users.get: { method: GET, path: "/users/{id}" }',
    ],
    added: ['    endpoints: none'],
  },
  {
    fixture: 'numbers-bools.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'limits'], value: { requests: 50 } },
    removed: ['    limits: { requests: 20, window: 60s }'],
    added: ['    limits: { requests: 50 }'],
  },
  {
    fixture: 'compact-seq.yaml',
    edit: { op: 'set', path: ['nodes', 'web', 'uses', 1], value: { to: 'cdn', protocol: 'https' } },
    removed: ['      protocol: http'],
    added: ['      protocol: https'],
  },
  {
    fixture: 'flow-nodes.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'uses', 0], value: { to: 'cache' } },
    removed: ['  api: { kind: service, label: API, uses: [{ to: db, protocol: sql }] }'],
    added: ['  api: { kind: service, label: API, uses: [{ to: cache }] }'],
  },
  {
    fixture: 'block-scalar.yaml',
    edit: { op: 'set', path: ['nodes', 'api', 'description'], value: 'Answers everyone.\n' },
    removed: ['    description: >', '      Answers the web shop', '      and the mobile app.'],
    added: ['    description: |', '      Answers everyone.'],
  },
  {
    fixture: 'block-scalar.yaml',
    edit: { op: 'set', path: ['description'], value: 'A small shop.\nIt sells more things.\n' },
    removed: ['  It sells things.'],
    added: ['  It sells more things.'],
  },
  {
    fixture: 'block-scalar.yaml',
    edit: { op: 'set', path: ['description'], value: '  Indented first.' },
    removed: ['description: |', '  A small shop.', '  It sells things.'],
    added: ['description: "  Indented first."'],
  },
];

describe('removing and replacing', () => {
  it.each(CHANGES)(
    '$fixture: $edit.op $edit.path',
    ({ fixture: name, edit, removed = [], added }) => {
      const source = fixture(name);
      expect(hunk(source, editYaml(source, edit))).toEqual({ removed, added });
    },
  );

  it('keeps a missing final newline missing when the last line goes', () => {
    const after = editYaml(fixture('no-final-newline.yaml'), {
      op: 'remove',
      path: ['nodes', 'api', 'label'],
    });
    expect(after.endsWith('    kind: service')).toBe(true);
  });
});

describe('what the writer refuses', () => {
  it('will not edit through an alias', () => {
    const source = fixture('anchors.yaml');
    const edit = () =>
      editYaml(source, { op: 'set', path: ['nodes', 'search', 'budget', 'p95'], value: '50ms' });
    expect(edit).toThrow(EditError);
    expect(edit).toThrow(
      'nodes.search.budget.p95 is written with an alias (*fast). Change it by hand, so every place that uses it changes on purpose.',
    );
  });

  it('will not change an anchor that other places share without saying so', () => {
    const source = fixture('anchors.yaml');
    expect(() =>
      editYaml(source, { op: 'set', path: ['nodes', 'api', 'budget', 'p95'], value: '50ms' }),
    ).toThrow(
      'nodes.api.budget.p95: the change could not be written without changing something else.',
    );
  });

  it('says what it cannot write, rather than guess', () => {
    expect(() => editYaml('only: 1\n', { op: 'remove', path: ['only'] })).toThrow(
      'only: this kind of change cannot be written yet.',
    );
  });

  it('will not remove an anchor that an alias still needs', () => {
    expect(() =>
      editYaml(fixture('anchors.yaml'), { op: 'remove', path: ['nodes', 'api', 'budget'] }),
    ).toThrow('nodes.api.budget: the change could not be written without changing something else.');
  });

  it('refuses text that is not one valid YAML document', () => {
    expect(() => editYaml('a: [1\n', { op: 'set', path: ['a'], value: 1 })).toThrow(
      /^The file is not valid YAML/,
    );
    expect(() => editYaml('a: 1\n---\nb: 2\n', { op: 'set', path: ['a'], value: 2 })).toThrow(
      'The file holds more than one YAML document.',
    );
  });
});
