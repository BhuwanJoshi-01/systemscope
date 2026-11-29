import type { DriftItem, LiveFinding } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { LIVE_SECTION, liveSection, shownPath, trayCount, traySections } from './drift.ts';

let made = 0;
const item = (over: Partial<DriftItem>): DriftItem => ({
  kind: 'endpoint-missing-in-map',
  severity: 'error',
  fingerprint: `f${++made}`,
  message: 'something',
  ...over,
});

const ITEMS: DriftItem[] = [
  item({
    kind: 'endpoint-missing-in-code',
    node: 'api',
    endpoint: 'api.users.old',
    message: "GET /old is on the map but not in api's code.",
    at: { file: 'systemscope.yaml', line: 20, column: 7 },
  }),
  item({
    kind: 'endpoint-missing-in-map',
    node: 'api',
    route: { method: 'ALL', path: '/files/{*}', canonical: '/files/{*}' },
    at: { file: 'api/src/files.ts', line: 3 },
    suggestion: { file: 'systemscope.yaml', under: 'nodes.api.endpoints', yaml: 'files: {}' },
  }),
  item({
    kind: 'edge-missing-in-map',
    severity: 'warning',
    node: 'web',
    at: { file: 'web/src/api.ts', line: 9 },
    suggestion: {
      file: 'systemscope.yaml',
      under: 'nodes.web.uses',
      yaml: '- { to: api, protocol: http }',
    },
  }),
  item({ kind: 'unverifiable', severity: 'info', node: 'worker' }),
  item({ kind: 'code-folder-missing', node: 'admin', at: { file: 'systemscope.yaml', line: 12 } }),
];

describe('the differences tray', () => {
  it('lists services Compose runs that the map lacks, by the node to add', () => {
    const sections = traySections(
      [
        item({
          kind: 'node-missing-in-map',
          severity: 'warning',
          message: 'docker-compose.yml runs cache (redis:7), but the map has no node for it.',
          at: { file: 'docker-compose.yml', line: 4 },
          suggestion: {
            file: 'systemscope.yaml',
            under: 'nodes',
            yaml: 'cache: { kind: cache, tech: [redis], evidence: "docker-compose.yml:4", confidence: inferred }',
          },
        }),
      ],
      () => undefined,
    );
    expect(sections.map((s) => [s.title, s.hint, s.items.map((i) => i.label)])).toEqual([
      [
        'Services not on the map',
        'Add a node for each, or ignore one that is only a tool.',
        ['cache'],
      ],
    ]);
  });

  it('lists what the code has first, then what the map has, then code that moved', () => {
    const sections = traySections(ITEMS, (ref) =>
      ref === 'api.users.old' ? { method: 'GET', path: '/old' } : undefined,
    );
    expect(
      sections.map((s) => [s.title, s.items.map((i) => [i.label, i.at ?? null, i.node ?? null])]),
    ).toEqual([
      ['Routes not on the map', [['ANY /files/{*}', 'api/src/files.ts:3', 'api']]],
      ['Calls not on the map', [['web → api', 'web/src/api.ts:9', 'web']]],
      ['Endpoints not in the code', [['GET /old', 'systemscope.yaml:20', 'api']]],
      ['Moved or deleted code', [['something', 'systemscope.yaml:12', 'admin']]],
    ]);
    expect(sections[0]?.items[0]?.paste).toEqual({
      yaml: 'files: {}',
      under: 'nodes.api.endpoints',
      file: 'systemscope.yaml',
    });
  });

  it('names an endpoint by its reference when the map no longer has it', () => {
    const [section] = traySections(ITEMS.slice(0, 1));
    expect(section?.items[0]?.label).toBe('api.users.old');
  });

  it("shows the manifest's files from its folder, and code from the project root", () => {
    expect(shownPath('../maps/systemscope.yaml', '../maps')).toBe('systemscope.yaml');
    expect(shownPath('api/src/app.ts', '../maps')).toBe('api/src/app.ts');
    expect(shownPath('systemscope.yaml', '')).toBe('systemscope.yaml');
    const outside: DriftItem = {
      ...(ITEMS[1] as DriftItem),
      suggestion: { file: '../maps/shop.yaml', under: 'nodes.api.endpoints', yaml: 'x: {}' },
    };
    const [section] = traySections([outside], undefined, '../maps');
    expect(section?.items[0]).toMatchObject({
      at: 'api/src/files.ts:3',
      paste: { file: 'shop.yaml' },
    });
  });

  it('counts the lines it shows, and the errors among them', () => {
    expect(trayCount(traySections(ITEMS))).toEqual({ total: 4, errors: 3 });
    expect(trayCount(traySections([ITEMS[3] as DriftItem]))).toEqual({ total: 0, errors: 0 });
  });
});

describe('what live traffic showed, in the tray', () => {
  const finding: LiveFinding = {
    kind: 'edge',
    key: 'edge:api->search',
    label: 'api → search',
    node: 'api',
    message: 'api calls search, but the map has no arrow between them.',
    count: 12,
    lastAt: '2026-11-29T10:00:00.000Z',
    suggestion: {
      file: 'systemscope.yaml',
      under: 'nodes.api.uses',
      yaml: '- { to: search, protocol: http }',
      add: {
        path: ['nodes', 'api', 'uses'],
        value: { to: 'search', protocol: 'http' },
        append: true,
      },
    },
  };

  it('makes a section of the same rows, saying how often each was seen', () => {
    const section = liveSection([
      finding,
      { ...finding, key: 'service:x', label: 'x', count: 1, suggestion: undefined },
    ]);
    expect(section?.title).toBe(LIVE_SECTION);
    expect(section?.items).toEqual([
      {
        key: 'live:edge:api->search',
        node: 'api',
        label: 'api → search',
        at: 'seen 12 times',
        severity: 'info',
        paste: {
          yaml: '- { to: search, protocol: http }',
          under: 'nodes.api.uses',
          file: 'systemscope.yaml',
        },
        add: finding.suggestion?.add,
        message: finding.message,
      },
      {
        key: 'live:service:x',
        node: 'api',
        label: 'x',
        at: 'seen 1 time',
        severity: 'info',
        message: finding.message,
      },
    ]);
    expect(trayCount(section ? [section] : [])).toEqual({ total: 2, errors: 0 });
  });

  it('makes no section when live traffic showed nothing missing', () => {
    expect(liveSection([])).toBeUndefined();
  });
});
