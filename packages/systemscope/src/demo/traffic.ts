import { newSpanId } from '../engine/trace.ts';
import { DEMO_SHOPPER, type DemoCredentials } from './mock-api.ts';
import { type DemoTracer, Kind, type TraceContext, traceparentOf } from './tracing.ts';

export interface DemoTrafficOptions {
  tracer: DemoTracer;
  /** The demo API's address, such as http://127.0.0.1:4401. */
  api: string;
  credentials: DemoCredentials;
  /** How long to wait between calls, in ms: random within this range. */
  pace?: [number, number];
  random?: () => number;
}

interface Client {
  /** The service name its spans carry: the part's id on the demo map. */
  service: 'web' | 'admin' | 'mobile';
}

/**
 * Shoppers for `systemscope demo --live`. Now and then the web shop, the admin app and the mobile
 * app call the demo API for real, and each call is traced as a browser or app SDK would trace it:
 * a client span whose traceparent the API carries on. So the map moves with nobody running a
 * test. A checkout is one trace: signing in, filling the cart and placing the order.
 */
export function startDemoTraffic(options: DemoTrafficOptions): { stop(): void } {
  const { tracer, api, credentials } = options;
  const random = options.random ?? Math.random;
  const [least, most] = options.pace ?? [600, 1400];
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  /** One call, traced as the client's span under `within`, or as a trace of its own. */
  const call = async (
    client: Client,
    method: string,
    path: string,
    within?: TraceContext,
    body?: unknown,
    token?: string,
  ): Promise<unknown> => {
    const context = within ? { traceId: within.traceId, spanId: newSpanId() } : tracer.newTrace();
    const start = Date.now();
    let status = 0;
    let answer: unknown;
    try {
      const response = await fetch(`${api}${path}`, {
        method,
        headers: {
          traceparent: traceparentOf(context),
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      status = response.status;
      answer = await response.json().catch(() => undefined);
    } catch {
      // The demo API is gone: the span says the call failed.
    }
    tracer.record({
      service: client.service,
      traceId: context.traceId,
      spanId: context.spanId,
      ...(within ? { parentSpanId: within.spanId } : {}),
      name: method,
      kind: Kind.client,
      start,
      end: Date.now(),
      attributes: {
        'http.request.method': method,
        'url.full': `${api}${path}`,
        'http.response.status_code': status,
      },
      ...(status === 0 || status >= 500 ? { error: 'The call failed.' } : {}),
    });
    return answer;
  };

  const web: Client = { service: 'web' };
  const checkout = async () => {
    const trace = tracer.newTrace();
    const start = Date.now();
    const signedIn = (await call(web, 'POST', '/auth/login', trace, {
      email: DEMO_SHOPPER,
      password: credentials.password,
    })) as { token?: string } | undefined;
    const token = signedIn?.token;
    if (token) {
      const productId = 1 + Math.floor(random() * 5);
      await call(web, 'POST', '/cart/items', trace, { productId, qty: 1 }, token);
      await call(web, 'POST', '/orders', trace, {}, token);
    }
    tracer.record({
      service: web.service,
      traceId: trace.traceId,
      spanId: trace.spanId,
      name: 'checkout',
      kind: Kind.internal,
      start,
      end: Date.now(),
      attributes: {},
    });
  };

  /** What the shoppers do, and how often: mostly browsing, now and then an order. */
  const actions: [number, () => Promise<unknown>][] = [
    [35, () => call(web, 'GET', `/products?page=${1 + Math.floor(random() * 2)}`)],
    [20, () => call(web, 'GET', `/products/${1 + Math.floor(random() * 5)}`)],
    [10, () => call(web, 'GET', '/products/search?q=lamp')],
    [15, () => call({ service: 'mobile' }, 'GET', '/products')],
    [
      8,
      () =>
        call({ service: 'admin' }, 'GET', '/orders', undefined, undefined, credentials.adminToken),
    ],
    [12, checkout],
  ];
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);
  /** An action, each as likely as its weight says. */
  const choose = () => {
    let pick = random() * total;
    for (const [weight, action] of actions) {
      pick -= weight;
      if (pick < 0) return action;
    }
    return actions[0]?.[1];
  };

  const next = () => {
    if (stopped) return;
    timer = setTimeout(
      async () => {
        try {
          await choose()?.();
        } finally {
          next();
        }
      },
      least + random() * (most - least),
    );
    timer.unref?.();
  };
  next();

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
