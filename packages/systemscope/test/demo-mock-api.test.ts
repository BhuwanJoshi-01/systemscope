import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDemoApi,
  createDemoPage,
  createDemoSearch,
  demoCredentials,
  listenOn,
} from '../src/demo/mock-api.ts';

const credentials = demoCredentials();
const servers: Server[] = [];
let api = '';

beforeAll(async () => {
  const server = createDemoApi(credentials, 50);
  servers.push(server);
  api = `http://127.0.0.1:${await listenOn(server, 0)}`;
});
afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function signIn(): Promise<string> {
  const login = await call('POST', '/auth/login', {
    email: 'shopper@example.com',
    password: credentials.password,
  });
  return login.body.token as string;
}

describe('the demo API', () => {
  it('answers health checks and serves the catalogue', async () => {
    expect(await call('GET', '/health')).toEqual({ status: 200, body: { status: 'ok' } });
    const page = await call('GET', '/products?page=1');
    expect((page.body.items as unknown[]).length).toBe(3);
    expect((await call('GET', '/products/2')).body).toMatchObject({ name: 'Oak shelf' });
    expect((await call('GET', '/products/search?q=lamp')).body.items).toHaveLength(2);
    expect((await call('GET', '/products/99')).status).toBe(404);
  });

  it('signs the shopper in only with the right password', async () => {
    expect(
      (await call('POST', '/auth/login', { email: 'shopper@example.com', password: 'nope' }))
        .status,
    ).toBe(401);
    const token = await signIn();
    expect((await call('GET', '/auth/me', undefined, token)).body).toMatchObject({
      email: 'shopper@example.com',
    });
    expect((await call('GET', '/auth/me')).status).toBe(401);
  });

  it('places an order that becomes paid a moment later', async () => {
    const token = await signIn();
    expect((await call('POST', '/cart/items', { productId: 2, qty: 2 }, token)).status).toBe(200);
    const placed = await call('POST', '/orders', {}, token);
    expect(placed).toMatchObject({ status: 201, body: { status: 'pending', total: 258 } });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect((await call('GET', `/orders/${placed.body.id}`, undefined, token)).body).toMatchObject({
      status: 'paid',
    });
  });

  it('lists orders only for the admin token', async () => {
    expect((await call('GET', '/orders')).status).toBe(401);
    const all = await call('GET', '/orders', undefined, credentials.adminToken);
    expect(all.status).toBe(200);
  });

  it('explains unknown routes and bad carts', async () => {
    expect(await call('GET', '/nope')).toEqual({
      status: 404,
      body: { error: 'Demo Shop has no GET /nope.' },
    });
    const token = await signIn();
    expect((await call('POST', '/cart/items', { productId: 1, qty: 0 }, token)).status).toBe(400);
  });

  it('makes new credentials every time', () => {
    expect(demoCredentials()).not.toEqual(demoCredentials());
  });
});

describe('the stand-in apps', () => {
  it('serve a page and a health check', async () => {
    const page = createDemoPage('Demo web shop');
    const search = createDemoSearch();
    servers.push(page, search);
    const pagePort = await listenOn(page, 0);
    const searchPort = await listenOn(search, 0);
    expect(await (await fetch(`http://127.0.0.1:${pagePort}/`)).text()).toContain('Demo web shop');
    expect((await fetch(`http://127.0.0.1:${searchPort}/health`)).status).toBe(200);
  });
});
