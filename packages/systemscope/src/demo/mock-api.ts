import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Server as NetServer } from 'node:net';
import { newSpanId } from '../engine/trace.ts';
import {
  type DemoAttributes,
  type DemoSpan,
  type DemoTracer,
  Kind,
  parentOf,
  type TraceContext,
} from './tracing.ts';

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

/** The demo shopper's email; the password is new for every run. */
export const DEMO_SHOPPER = 'shopper@example.com';
const SHOPPER = DEMO_SHOPPER;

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

/** What Demo Shop's services call themselves in their spans: the map's `otel` names. */
export const DEMO_SERVICES = { api: 'shop-api', worker: 'shop-worker' } as const;

/** Where the demo manifest's local environment says each part a span calls is. */
const AT = {
  db: { 'server.address': '127.0.0.1', 'server.port': 4432 },
  cache: { 'server.address': '127.0.0.1', 'server.port': 4379 },
  search: { 'server.address': '127.0.0.1', 'server.port': 4402 },
} as const;

const sql = (operation: string, table: string): DemoAttributes => ({
  'db.system.name': 'postgresql',
  'db.operation.name': operation,
  'db.collection.name': table,
  ...AT.db,
});

const redis = (operation: string): DemoAttributes => ({
  'db.system.name': 'redis',
  'db.operation.name': operation,
  ...AT.cache,
});

/**
 * The Demo Shop API, in memory: sign-in, a product catalogue, a cart and orders that become
 * paid a moment after they are placed, as if the background worker had charged the card. With a
 * tracer, it traces every request as an instrumented service would: a server span under the
 * caller's traceparent, a span for each database, cache, search and storage call it makes, and,
 * for an order, the worker's side too.
 */
export function createDemoApi(
  credentials: DemoCredentials,
  paidAfterMs = 1500,
  tracer?: DemoTracer,
): Server {
  const sessions = new Set<string>();
  const cart: { productId: number; qty: number }[] = [];
  const orders: Order[] = [];

  const bearer = (req: IncomingMessage) =>
    /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  const shopper = (req: IncomingMessage) => {
    const token = bearer(req);
    return token !== undefined && sessions.has(token);
  };

  /**
   * The worker's side of an order, as the trace of a real queue would show it: the job taken
   * from the queue under the API's publish span, then the card charged, the order saved and the
   * receipt sent. Recorded when the order is paid.
   */
  const workOn = (publish: TraceContext) => {
    if (!tracer?.started) return;
    const end = Date.now();
    const start = end - 300;
    const job = tracer.record({
      service: DEMO_SERVICES.worker,
      traceId: publish.traceId,
      parentSpanId: publish.spanId,
      name: 'order.created process',
      kind: Kind.consumer,
      start,
      end,
      attributes: {
        'messaging.system': 'bullmq',
        'messaging.destination.name': 'order.created',
        'messaging.operation': 'process',
      },
    });
    const step = (
      name: string,
      kind: DemoSpan['kind'],
      from: number,
      to: number,
      attributes: DemoAttributes,
    ) =>
      tracer.record({
        service: DEMO_SERVICES.worker,
        traceId: publish.traceId,
        parentSpanId: job.spanId,
        name,
        kind,
        start: start + from,
        end: start + to,
        attributes,
      });
    step('POST', Kind.client, 10, 190, {
      'http.request.method': 'POST',
      'server.address': 'api.stripe.com',
      'url.path': '/v1/charges',
      'http.response.status_code': 200,
    });
    step('UPDATE shop.orders', Kind.client, 195, 215, sql('UPDATE', 'orders'));
    step('send receipt', Kind.client, 220, 290, {
      'server.address': 'mail',
      'network.protocol.name': 'smtp',
    });
  };

  return createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';
    // This request's span: under the caller's, as its traceparent says, or a trace of its own.
    const parent = parentOf(req.headers.traceparent);
    const here: TraceContext | undefined = tracer?.started
      ? { traceId: parent?.traceId ?? tracer.newTrace().traceId, spanId: newSpanId() }
      : undefined;
    let route = path;
    /** Work this request does, timed as a span under the request's own. */
    const call = async <T>(
      name: string,
      kind: DemoSpan['kind'],
      attributes: DemoAttributes,
      work: () => Promise<T>,
      spanId?: string,
    ): Promise<T> => {
      const start = Date.now();
      const result = await work();
      if (here) {
        tracer?.record({
          service: DEMO_SERVICES.api,
          traceId: here.traceId,
          ...(spanId ? { spanId } : {}),
          parentSpanId: here.spanId,
          name,
          kind,
          start,
          end: Date.now(),
          attributes,
        });
      }
      return result;
    };
    res.on('finish', () => {
      if (!here || !tracer) return;
      tracer.record({
        service: DEMO_SERVICES.api,
        traceId: here.traceId,
        spanId: here.spanId,
        ...(parent ? { parentSpanId: parent.spanId } : {}),
        name: `${method} ${route}`,
        kind: Kind.server,
        start: started,
        end: Date.now(),
        attributes: {
          'http.request.method': method,
          'http.route': route,
          'url.path': path,
          'http.response.status_code': res.statusCode,
        },
        ...(res.statusCode >= 500 ? { error: 'The demo API failed.' } : {}),
      });
    });
    try {
      if (method === 'GET' && path === '/health') {
        await jitter(1, 4);
        return send(res, 200, { status: 'ok' });
      }
      if (method === 'POST' && path === '/auth/login') {
        const body = (await readJson(req)) as { email?: unknown; password?: unknown } | undefined;
        await call('SELECT shop.users', Kind.client, sql('SELECT', 'users'), () => jitter(15, 45));
        if (body?.email !== SHOPPER || body.password !== credentials.password) {
          return send(res, 401, { error: 'The email or password is wrong.' });
        }
        const token = randomBytes(18).toString('base64url');
        await call('SET', Kind.client, redis('SET'), () => jitter(1, 3));
        sessions.add(token);
        return send(res, 200, { token, user: { email: SHOPPER, name: 'Demo Shopper' } });
      }
      if (method === 'GET' && path === '/auth/me') {
        await call('GET', Kind.client, redis('GET'), () => jitter(1, 2));
        if (!shopper(req)) return send(res, 401, { error: 'Sign in first.' });
        return send(res, 200, { email: SHOPPER, name: 'Demo Shopper' });
      }
      if (method === 'GET' && path === '/products') {
        await call('GET', Kind.client, redis('GET'), () => jitter(1, 2));
        await call('SELECT shop.products', Kind.client, sql('SELECT', 'products'), () =>
          jitter(4, 13),
        );
        const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
        const size = 3;
        return send(res, 200, {
          items: PRODUCTS.slice((page - 1) * size, page * size),
          page,
          total: PRODUCTS.length,
        });
      }
      if (method === 'GET' && path === '/products/search') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        await call(
          'GET',
          Kind.client,
          { 'http.request.method': 'GET', 'url.path': '/search', ...AT.search },
          () => jitter(15, 40),
        );
        return send(res, 200, { items: PRODUCTS.filter((p) => p.name.toLowerCase().includes(q)) });
      }
      const product = /^\/products\/(\d+)$/.exec(path);
      if (method === 'GET' && product) {
        route = '/products/:id';
        await call('SELECT shop.products', Kind.client, sql('SELECT', 'products'), () =>
          jitter(2, 7),
        );
        await call(
          'GetObject',
          Kind.client,
          {
            'rpc.system': 'aws-api',
            'rpc.service': 'S3',
            'rpc.method': 'GetObject',
            'server.address': 'images',
          },
          () => jitter(1, 4),
        );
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
        await call('HSET', Kind.client, redis('HSET'), () => jitter(1, 2));
        cart.push({ productId: item.id, qty });
        return send(res, 200, { items: cart });
      }
      if (method === 'POST' && path === '/orders') {
        if (!shopper(req)) return send(res, 401, { error: 'Sign in first.' });
        await call('INSERT shop.orders', Kind.client, sql('INSERT', 'orders'), () =>
          jitter(30, 90),
        );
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
        // The order goes on the queue; the worker takes it and charges the card a moment later,
        // its job a child of the publish, as a queue's trace context carries it.
        const publishId = newSpanId();
        await call(
          'order.created publish',
          Kind.producer,
          {
            'messaging.system': 'bullmq',
            'messaging.destination.name': 'order.created',
            'messaging.operation': 'publish',
          },
          () => jitter(1, 3),
          publishId,
        );
        const published = here ? { traceId: here.traceId, spanId: publishId } : undefined;
        setTimeout(() => {
          order.status = 'paid';
          if (published) workOn(published);
        }, paidAfterMs).unref();
        return send(res, 201, order);
      }
      const orderPath = /^\/orders\/([^/]+)$/.exec(path);
      if (method === 'GET' && orderPath) {
        route = '/orders/:id';
        if (!shopper(req)) return send(res, 401, { error: 'Sign in first.' });
        await call('SELECT shop.orders', Kind.client, sql('SELECT', 'orders'), () => jitter(2, 6));
        const order = orders.find((o) => o.id === orderPath[1]);
        return order ? send(res, 200, order) : send(res, 404, { error: 'There is no such order.' });
      }
      if (method === 'GET' && path === '/orders') {
        if (bearer(req) !== credentials.adminToken) {
          return send(res, 401, { error: 'This needs the admin token.' });
        }
        await call('SELECT shop.orders', Kind.client, sql('SELECT', 'orders'), () => jitter(3, 9));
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
