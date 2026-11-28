import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { resolveUiDir, safeJoin, staticHandler } from '../src/runner/static.ts';

function uiRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-ui-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>ui</title>');
  writeFileSync(join(dir, 'assets', 'app-1a2b.js'), 'console.log(1)');
  writeFileSync(join(dir, 'favicon.svg'), '<svg/>');
  writeFileSync(join(dir, '..', 'secret.txt'), 'do not serve');
  return dir;
}

function app(root: string | undefined) {
  const hono = new Hono();
  hono.get('*', staticHandler(root));
  return hono;
}

describe('safeJoin', () => {
  it.each([
    '/../secret.txt',
    '/assets/../../secret.txt',
    '/%2e%2e/secret.txt',
    '/%2e%2e%2fsecret.txt',
    '/a%00b',
  ])('refuses %s', (path) => {
    expect(safeJoin('/srv/ui', path)).toBeUndefined();
  });
  it('keeps normal paths inside the root', () => {
    expect(safeJoin('/srv/ui', '/assets/app.js')).toBe('/srv/ui/assets/app.js');
  });
});

describe('staticHandler', () => {
  it('serves files with the right type and caching', async () => {
    const root = uiRoot();
    const js = await app(root).request('http://127.0.0.1/assets/app-1a2b.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect(js.headers.get('cache-control')).toContain('immutable');
    const svg = await app(root).request('http://127.0.0.1/favicon.svg');
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(svg.headers.get('cache-control')).toBe('no-cache');
  });

  it('falls back to index.html for client-side routes but not for missing assets', async () => {
    const root = uiRoot();
    const route = await app(root).request('http://127.0.0.1/map/api');
    expect(route.status).toBe(200);
    expect(await route.text()).toContain('<title>ui</title>');
    expect((await app(root).request('http://127.0.0.1/assets/missing.js')).status).toBe(404);
  });

  it('never serves files outside the root', async () => {
    const root = uiRoot();
    const res = await app(root).request('http://127.0.0.1/%2e%2e/secret.txt');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('do not serve');
  });

  it('explains how to build the UI when it is missing', async () => {
    const res = await app(undefined).request('http://127.0.0.1/');
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('pnpm --filter @systemscope/web build');
  });
});

describe('resolveUiDir', () => {
  it('prefers SYSTEMSCOPE_UI_DIR when it contains a build', () => {
    const root = uiRoot();
    expect(resolveUiDir({ SYSTEMSCOPE_UI_DIR: root })).toBe(root);
  });
});
