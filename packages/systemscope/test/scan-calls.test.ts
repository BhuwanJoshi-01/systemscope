import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { urlParts } from '../src/scan/calls-js.ts';
import { scanProject } from '../src/scan/scan.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/scan/', import.meta.url));
const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

describe('calls to APIs', () => {
  it('reads fetch, axios instances, SWR, WebSocket, EventSource and project clients', async () => {
    const result = await scanProject(join(FIXTURES, 'calls'));
    expect(
      result.calls.map(
        (c) =>
          `${c.method} ${c.path} ${c.client}${c.base ? ` ${c.base}` : ''} ${c.evidence} ${c.confidence}`,
      ),
    ).toEqual([
      'GET /api/events eventsource web/src/api.ts:20 confirmed',
      'GET /api/me swr web/src/Profile.tsx:5 confirmed',
      'PUT /api/me client web/src/Profile.tsx:6 inferred',
      'GET /live websocket ${import.meta.env.VITE_WS_URL} web/src/api.ts:19 confirmed',
      'POST /orders axios ${API_URL} web/src/api.ts:8 confirmed',
      'DELETE /orders/{orderId} fetch ${API_URL} web/src/api.ts:16 confirmed',
      'GET /products axios ${API_URL} web/src/api.ts:6 confirmed',
      'GET /products/{id} axios ${API_URL} web/src/api.ts:7 confirmed',
      'GET /search fetch ${API_URL} web/src/api.ts:11 confirmed',
      'POST /v1/charges fetch https://api.stripe.com web/src/api.ts:21 confirmed',
    ]);
    expect(result.calls.find((c) => c.client === 'websocket')?.protocol).toBe('websocket');
    expect(result.calls.find((c) => c.path === '/orders/{orderId}')?.canonical).toBe('/orders/{}');
  });

  it('never takes a route for a call, nor a path only known when the code runs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-calls-'));
    made.push(dir);
    const files: Record<string, string> = {
      'src/server.ts': [
        "import express from 'express';",
        "import { api } from './routes';",
        'const app = express();',
        "app.get('/health', (req, res) => res.send('ok'));",
        "api.post('/users', async (req, res) => res.json({}));",
        'export default app;',
      ].join('\n'),
      'src/load.ts': [
        'export const load = (endpoint: string) => fetch(endpoint);',
        'export const more = (base: string, path: string) => fetch(`${base}${path}`);',
      ].join('\n'),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    expect((await scanProject(dir)).calls).toEqual([]);
  });

  it('follows wrappers across files, wrappers of wrappers and the methods they pass on', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-calls-wrap-'));
    made.push(dir);
    const files: Record<string, string> = {
      'src/client.ts': [
        'type Fetch = typeof fetch;',
        'export async function getJson<T>(path: string, fetcher: Fetch = fetch): Promise<T> {',
        '  return (await fetcher(path, { credentials: "same-origin" })).json();',
        '}',
        "export async function sendJson(method: 'POST' | 'PUT', path: string, body: unknown = {}) {",
        '  return fetch(path, { method, body: JSON.stringify(body) });',
        '}',
        "export const postJson = (path: string, body: unknown) => sendJson('POST', path, body);",
        'const BASE = import.meta.env.VITE_API;',
        'export const request = (path: string) => fetch(`${BASE}${path}`);',
        'export const product = (id: string) => fetch(`/products/${id}`);',
      ].join('\n'),
      'src/index.ts': "export { getJson, postJson, request } from './client';\n",
      'src/page.ts': [
        "import { getJson, postJson, request } from './index';",
        "import { sendJson } from './client';",
        "getJson('/api/me');",
        "postJson(`/api/orders/${'1'}`, {});",
        "sendJson('PUT', '/api/me', {});",
        "request('/v2/items');",
      ].join('\n'),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    const result = await scanProject(dir);
    expect(
      result.calls.map((c) => `${c.method} ${c.path}${c.base ? ` ${c.base}` : ''} ${c.evidence}`),
    ).toEqual([
      'GET /api/me src/page.ts:3',
      'PUT /api/me src/page.ts:5',
      'POST /api/orders/1 src/page.ts:4',
      'GET /products/{id} src/client.ts:11',
      'GET /v2/items ${BASE} src/page.ts:6',
    ]);
  });

  it('splits a URL into its base and its path, with a parameter where a value goes', () => {
    expect(urlParts([{ text: '/users/' }, { expr: 'user.id' }, { text: '/orders?x=1' }])).toEqual({
      path: '/users/{id}/orders',
      whole: true,
    });
    expect(urlParts([{ expr: 'API' }, { text: '/v1/items' }])).toEqual({
      path: '/v1/items',
      base: '${API}',
      whole: true,
    });
    expect(urlParts([{ text: 'https://api.example.com/v2/x' }])).toEqual({
      path: '/v2/x',
      base: 'https://api.example.com',
      whole: true,
    });
    // A value at the end may hold several segments: the path is a guess.
    expect(urlParts([{ text: '/files/' }, { expr: 'rest' }])?.whole).toBe(false);
    expect(urlParts([{ expr: 'base' }, { expr: 'path' }])).toBeUndefined();
    expect(urlParts([{ text: 'https://example.com' }])).toBeUndefined();
  });
});
