import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Server as NetServer } from 'node:net';

/** Credentials the demo shop accepts; the demo command makes new ones for every run. */
export interface DemoCredentials {
  /** Password of shopper@example.com. */
  password: string;
  /** Bearer token of the admin app. */
  adminToken: string;
}

export function demoCredentials(): DemoCredentials {
  return {
    password: `demo-${randomBytes(6).toString('base64url')}`,
    adminToken: `admin-${randomBytes(12).toString('base64url')}`,
  };
}

const SHOPPER = 'shopper@example.com';

const PRODUCTS = [
  { id: 1, name: 'Desk lamp', price: 39, stock: 12 },
  { id: 2, name: 'Oak shelf', price: 129, stock: 4 },
  { id: 3, name: 'Wool throw', price: 59, stock: 20 },
  { id: 4, name: 'Floor lamp', price: 89, stock: 7 },
  { id: 5, name: 'Linen cushion', price: 25, stock: 33 },
];

interface Order {
  id: string;
  items: { productId: number; qty: number }[];
  total: number;
  status: 'pending' | 'paid';
  createdAt: string;
}

/** A little latency, so timings on the map look like a real service. */
const jitter = (min: number, max: number) =>
  new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64 * 1024) return undefined;
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return undefined;
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * The Demo Shop API, in memory: sign-in, a product catalogue, a cart and orders that become
 * paid a moment after they are placed, as if the background worker had charged the card.
 */
export function createDemoApi(credentials: DemoCredentials, paidAfterMs = 1500): Server {
  const sessions = new Set<string>();
  const cart: { productId: number; qty: number }[] = [];
  const orders: Order[] = [];

  const bearer = (req: IncomingMessage) =>
    /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  const shopper = (req: IncomingMessage) => {
    const token = bearer(req);
    return token !== undefined && sessions.has(token);
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';
    try {
      if (method === 'GET' && path === '/health') {
        await jitter(1, 4);
        return send(res, 200, { status: 'ok' });
      }
      if (method === 'POST' && path === '/auth/login') {
        await jitter(20, 60);
        const body = (await readJson(req)) as { email?: unknown; password?: unknown } | undefined;
        if (body?.email !== SHOPPER || body.password !== credentials.password) {
          return send(res, 401, { error: 'The email or password is wrong.' });
        }
        const token = randomBytes(18).toString('base64url');
        sessions.add(token);
        return send(res, 200, { token, user: { email: SHOPPER, name: 'Demo Shopper' } });
      }
      if (method === 'GET' && path === '/auth/me') {
        if (!shopper(req)) return send(res, 401, { error: 'Sign in first.' });
        return send(res, 200, { email: SHOPPER, name: 'Demo Shopper' });
      }
      if (method === 'GET' && path === '/products') {
        await jitter(5, 15);
        const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
        const size = 3;
        return send(res, 200, {
          items: PRODUCTS.slice((page - 1) * size, page * size),
          page,
          total: PRODUCTS.length,
        });
      }
      if (method === 'GET' && path === '/products/search') {
        await jitter(15, 40);
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        return send(res, 200, { items: PRODUCTS.filter((p) => p.name.toLowerCase().includes(q)) });
      }
      const product = /^\/products\/(\d+)$/.exec(path);
      if (method === 'GET' && product) {
        await jitter(3, 10);
        const found = PRODUCTS.find((p) => p.id === Number(product[1]));
        return found
          ? send(res, 200, found)
          : send(res, 404, { error: 'There is no such product.' });
      }
      if (method === 'POST' && path === '/cart/items') {
        if (!shopper(req)) return send(res, 401, { error: 'Sign in first.' });
        const body = (await readJson(req)) as { productId?: unknown; qty?: unknown } | undefined;
        const item = PRODUCTS.find((p) => p.id === Number(body?.productId));
        const qty = Number(body?.qty ?? 1);
        if (!item || !Number.isInteger(qty) || qty < 1) {
          return send(res, 400, { error: 'Send a productId and a qty of at least 1.' });
        }
        cart.push({ productId: item.id, qty });
        return send(res, 200, { items: cart });
      }
      if (method === 'POST' && path === '/orders') {
        if (!shopper(req)) return send(res, 401, { error: 'Sign in first.' });
        await jitter(40, 120);
        const items = cart.length > 0 ? cart.splice(0) : [{ productId: 1, qty: 1 }];
        const total = items.reduce(
          (sum, i) => sum + (PRODUCTS.find((p) => p.id === i.productId)?.price ?? 0) * i.qty,
          0,
        );
        const order: Order = {
          id: String(orders.length + 1),
          items,
          total,
          status: 'pending',
          createdAt: new Date().toISOString(),
        };
        orders.push(order);
        // The worker takes the order from the queue and charges the card a moment later.
        setTimeout(() => {
          order.status = 'paid';
        }, paidAfterMs).unref();
        return send(res, 201, order);
      }
      const orderPath = /^\/orders\/([^/]+)$/.exec(path);
      if (method === 'GET' && orderPath) {
        if (!shopper(req)) return send(res, 401, { error: 'Sign in first.' });
        const order = orders.find((o) => o.id === orderPath[1]);
        return order ? send(res, 200, order) : send(res, 404, { error: 'There is no such order.' });
      }
      if (method === 'GET' && path === '/orders') {
        if (bearer(req) !== credentials.adminToken) {
          return send(res, 401, { error: 'This needs the admin token.' });
        }
        return send(res, 200, { items: orders });
      }
      return send(res, 404, { error: `Demo Shop has no ${method} ${path}.` });
    } catch {
      return send(res, 500, { error: 'The demo API failed.' });
    }
  });
}

/** A one-page stand-in for the web shop and admin apps. */
export function createDemoPage(title: string): Server {
  return createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui;padding:2rem">` +
        `<h1>${title}</h1><p>A stand-in page served by <code>systemscope demo</code>.</p></body>`,
    );
  });
}

/** A stand-in for the search service: it only answers health checks. */
export function createDemoSearch(): Server {
  return createServer((req, res) => {
    if ((req.url ?? '/').startsWith('/health')) return send(res, 200, { status: 'ok' });
    return send(res, 404, { error: 'The demo search service only answers /health.' });
  });
}

/** Starts a server on 127.0.0.1; resolves to its port. */
export function listenOn(server: NetServer, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}
