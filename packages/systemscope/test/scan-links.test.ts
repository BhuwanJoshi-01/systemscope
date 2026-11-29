import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScanCall, ScanRoute } from '@systemscope/spec';
import { afterAll, describe, expect, it } from 'vitest';
import { initCommand } from '../src/cli/init.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { loadManifest } from '../src/manifest/load.ts';
import { folderLinks, linkCalls } from '../src/scan/links.ts';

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
