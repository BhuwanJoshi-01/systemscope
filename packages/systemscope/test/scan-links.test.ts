import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScanCall, ScanRoute } from '@systemscope/spec';
import { afterAll, describe, expect, it } from 'vitest';
import { initCommand } from '../src/cli/init.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { loadManifest } from '../src/manifest/load.ts';
import { crossLinks, folderLinks, linkCalls } from '../src/scan/links.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));
const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

const route = (method: string, canonical: string, evidence = 'api/app.ts:1'): ScanRoute => ({
  method,
  path: canonical,
  canonical,
  framework: 'express',
  evidence,
  confidence: 'confirmed',
});
const call = (method: string, canonical: string, evidence = 'web/a.ts:1'): ScanCall => ({
  method,
  path: canonical,
  canonical,
  client: 'fetch',
  protocol: 'http',
  evidence,
  confidence: 'confirmed',
});

describe('linking calls to routes', () => {
  it('prefers the same path, then the longest shared end, with methods that agree', () => {
    const routes = [
      route('GET', '/api/users/{}'),
      route('GET', '/users/{}', 'admin/app.ts:1'),
      route('POST', '/api/users/{}'),
      route('ALL', '/api/files/{*}'),
    ];
    const exact = linkCalls(routes, [call('GET', '/users/{}')]);
    expect(exact.map((l) => [l.route.evidence, l.match])).toEqual([['admin/app.ts:1', 'exact']]);
    // Without an exact match: the route whose path ends with the call's (its base holds /api).
    const suffix = linkCalls(routes.slice(0, 1), [call('GET', '/users/{}')]);
    expect(suffix.map((l) => l.match)).toEqual(['suffix']);
    expect(linkCalls(routes, [call('DELETE', '/api/users/{}')])).toEqual([]);
    expect(linkCalls(routes, [call('GET', '/api/files/{*}')]).map((l) => l.route.method)).toEqual([
      'ALL',
    ]);
  });

  it('fits a written-out value to a parameter, and prefers a route that writes it out', () => {
    const routes = [route('GET', '/users/{}'), route('GET', '/users/me', 'api/me.ts:1')];
    expect(linkCalls(routes, [call('GET', '/users/42')]).map((l) => l.route.canonical)).toEqual([
      '/users/{}',
    ]);
    expect(linkCalls(routes, [call('GET', '/users/me')]).map((l) => l.route.evidence)).toEqual([
      'api/me.ts:1',
    ]);
    // A value the call does not know never fits a route's written-out segment.
    expect(linkCalls([route('GET', '/users/me')], [call('GET', '/users/{}')])).toEqual([]);
  });

  it('needs a written-out segment in the shared end, on a segment boundary', () => {
    expect(linkCalls([route('GET', '/orders/{}')], [call('GET', '/{}')])).toEqual([]);
    expect(linkCalls([route('GET', '/xusers')], [call('GET', '/users')])).toEqual([]);
  });

  it('turns links into arrows between folders, confirmed only for exact matches', () => {
    const owner = (file: string) => file.split('/')[0];
    const links = linkCalls(
      [route('GET', '/api/me'), route('GET', '/api/self', 'web/api/self.ts:1')],
      [call('GET', '/api/me'), call('GET', '/me', 'web/b.ts:9'), call('GET', '/api/self')],
    );
    expect(folderLinks(links, owner)).toEqual([
      {
        from: 'web',
        to: 'api',
        protocol: 'http',
        evidence: 'web/a.ts:1',
        confidence: 'confirmed',
        calls: 2,
      },
    ]);
  });

  it('draws no arrow for a call its own part answers, or one several parts answer', () => {
    const owner = (file: string) => file.split('/')[0];
    const routes = [
      route('GET', '/health', 'api/app.ts:3'),
      route('GET', '/health', 'images/main.py:9'),
      route('GET', '/health', 'search/main.go:4'),
      route('GET', '/v1/me', 'api/routes/me.ts:2'),
    ];
    const calls = [
      // A smoke script in the API's folder checks its own service.
      call('GET', '/health', 'api/scripts/smoke.mjs:26'),
      // The web app could mean any of three services.
      call('GET', '/health', 'web/status.ts:5'),
      call('GET', '/v1/me', 'web/session.ts:12'),
    ];
    const cross = crossLinks(linkCalls(routes, calls), owner);
    expect(cross.map(({ link, from, to }) => [from, to, link.call.evidence])).toEqual([
      ['web', 'api', 'web/session.ts:12'],
    ]);
    expect(folderLinks(linkCalls(routes, calls), owner).map((a) => `${a.from}->${a.to}`)).toEqual([
      'web->api',
    ]);
  });

  it('lets the base of a call pick between parts that answer it alike, as a guess', () => {
    const owner = (file: string) => file.split('/')[0];
    const routes = [
      route('POST', '/query', 'search/main.py:9'),
      route('POST', '/query', 'reco/main.py:30'),
      route('GET', '/health', 'api/app.ts:3'),
      route('GET', '/health', 'search/main.py:4'),
    ];
    const based = (path: string, evidence: string, base: string): ScanCall => ({
      ...call(path === '/health' ? 'GET' : 'POST', path, evidence),
      base,
    });
    const calls = [
      based('/query', 'api/services/search.ts:21', '${env.searchUrl}'),
      // Nothing in `BASE` says which of the two it is.
      based('/query', 'api/services/both.ts:8', '${BASE}'),
      // The API has /health too, but the base names the search service.
      based('/health', 'api/scripts/check.mjs:2', '${process.env.SEARCH_URL}'),
      based('/query', 'api/services/reco.ts:17', '${env.recoUrl}'),
    ];
    const cross = crossLinks(linkCalls(routes, calls), owner, (folder) => [folder]);
    expect(cross.map(({ link, from, to, named }) => [from, to, named, link.call.evidence])).toEqual(
      [
        ['api', 'search', true, 'api/services/search.ts:21'],
        ['api', 'search', true, 'api/scripts/check.mjs:2'],
        ['api', 'reco', true, 'api/services/reco.ts:17'],
      ],
    );
    const arrows = folderLinks(linkCalls(routes, calls), owner);
    expect(arrows.map((a) => [a.from, a.to, a.confidence, a.calls])).toEqual([
      ['api', 'reco', 'inferred', 1],
      ['api', 'search', 'inferred', 2],
    ]);
  });

  it('gives init --scan the arrows between a web app and the API it calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-links-'));
    made.push(dir);
    await cp(join(FIXTURES, 'calls'), dir, { recursive: true });
    const out = {
      text: '',
      color: false,
      write(t: string) {
        out.text += t;
      },
    };
    expect(await initCommand(dir, { scan: true }, out)).toBe(ExitCode.Ok);
    const yaml = await readFile(join(dir, 'systemscope.yaml'), 'utf8');
    expect(yaml).toContain(
      '      - { to: api, protocol: http, evidence: "web/src/Profile.tsx:5", confidence: confirmed }',
    );
    expect(yaml).toContain(
      '      - { to: api, name: sse, protocol: sse, evidence: "web/src/api.ts:20", confidence: confirmed }',
    );
    const loaded = await loadManifest(join(dir, 'systemscope.yaml'));
    expect(loaded.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});
