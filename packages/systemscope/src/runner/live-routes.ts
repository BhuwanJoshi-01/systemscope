import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type LiveService, MAX_BODY } from '../live/service.ts';
import { securityHeaders } from './security.ts';

/** The OTLP/HTTP path for traces, as every OpenTelemetry exporter defaults to. */
export const OTLP_TRACES = '/v1/traces';

const BROWSER_REFUSED = "Only the map's own frontends may send spans from a browser.";

/**
 * `POST /v1/traces`, where OpenTelemetry exporters send spans, and its CORS preflight. Exporters
 * have no session, so it needs none. A browser page may send spans only from one of the map's
 * frontends, at the addresses the manifest gives them.
 */
export function registerOtlpRoutes(app: Hono, live: LiveService): void {
  const cors = (origin: string | undefined): Record<string, string> =>
    origin && live.allowsOrigin(origin)
      ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
      : {};

  app.options(OTLP_TRACES, (c) => {
    const origin = c.req.header('origin');
    if (!origin || !live.allowsOrigin(origin)) return c.json({ error: BROWSER_REFUSED }, 403);
    return c.body(null, 204, {
      ...cors(origin),
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'content-type, content-encoding',
      'Access-Control-Max-Age': '600',
    });
  });

  app.post(
    OTLP_TRACES,
    bodyLimit({
      maxSize: MAX_BODY,
      onError: (c) =>
        c.json({ error: `An export may be at most ${MAX_BODY / 1024 / 1024} MB.` }, 413),
    }),
    async (c) => {
      const origin = c.req.header('origin');
      if (origin && !live.allowsOrigin(origin)) return c.json({ error: BROWSER_REFUSED }, 403);
      // Refused before the body is read: an export over the rate costs nothing to turn away.
      const answer =
        live.admit(c.req.header('content-type')) ??
        (await live.receive(
          new Uint8Array(await c.req.arrayBuffer()),
          c.req.header('content-type'),
          c.req.header('content-encoding'),
        ));
      const headers = { 'Content-Type': answer.type, ...answer.headers, ...cors(origin) };
      const status = answer.status as 200;
      return typeof answer.body === 'string'
        ? c.body(answer.body, status, headers)
        : c.body(new Uint8Array(answer.body), status, headers);
    },
  );
}

/**
 * Live mode's routes on the runner: spans in at `/v1/traces`, and the page's view of them under
 * `/api/live`, behind the session like the rest of the API. The runner's other protections
 * still apply to both: it only answers requests addressed to this machine.
 */
export function registerLiveRoutes(app: Hono, live: LiveService): void {
  registerOtlpRoutes(app, live);

  app.get('/api/live', (c) => c.json(live.payload()));

  app.get('/api/live/traces', (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
    return c.json({ traces: live.traces(limit) });
  });

  app.get('/api/live/traces/:id', (c) => {
    const spans = live.trace(c.req.param('id').toLowerCase());
    if (!spans) {
      return c.json({ error: 'That trace is not here: it never came, or it is gone.' }, 404);
    }
    return c.json({ spans });
  });

  app.get('/api/live/findings', (c) => c.json({ findings: live.findings.list() }));

  app.post('/api/live/clear', (c) => {
    live.store.clear();
    live.findings.clear();
    return c.json({ ok: true });
  });
}

/**
 * A listener that takes spans and nothing else, for exporters that cannot reach 127.0.0.1, such
 * as services in containers. It has no page, no API and no Host check: whatever can reach its
 * address may send spans. Spans are only ever shown, and the same limits apply as on the runner.
 */
export function createOtlpApp(live: LiveService): Hono {
  const app = new Hono();
  app.use('*', securityHeaders());
  registerOtlpRoutes(app, live);
  app.notFound((c) =>
    c.json({ error: `This address only takes spans: POST ${OTLP_TRACES}.` }, 404),
  );
  return app;
}
