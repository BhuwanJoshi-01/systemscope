import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type LiveService, MAX_BODY } from '../live/service.ts';

/** The OTLP/HTTP path for traces, as every OpenTelemetry exporter defaults to. */
export const OTLP_TRACES = '/v1/traces';

/**
 * Live mode's routes. `POST /v1/traces` is where OpenTelemetry exporters send spans: exporters
 * have no session, so it needs none. The runner's other protections still apply: it only answers
 * requests addressed to this machine, and a browser page may send spans only from one of the
 * map's frontends. The `/api/live` routes are the page's, behind the session like the rest.
 */
export function registerLiveRoutes(app: Hono, live: LiveService): void {
  const cors = (origin: string | undefined): Record<string, string> =>
    origin && live.allowsOrigin(origin)
      ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
      : {};

  app.options(OTLP_TRACES, (c) => {
    const origin = c.req.header('origin');
    if (!origin || !live.allowsOrigin(origin)) {
      return c.json({ error: "Only the map's own frontends may send spans from a browser." }, 403);
    }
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
      if (origin && !live.allowsOrigin(origin)) {
        return c.json(
          { error: "Only the map's own frontends may send spans from a browser." },
          403,
        );
      }
      const answer = live.receive(
        new Uint8Array(await c.req.arrayBuffer()),
        c.req.header('content-type'),
        c.req.header('content-encoding'),
      );
      const headers = { 'Content-Type': answer.type, ...answer.headers, ...cors(origin) };
      const status = answer.status as 200;
      return typeof answer.body === 'string'
        ? c.body(answer.body, status, headers)
        : c.body(new Uint8Array(answer.body), status, headers);
    },
  );

  app.get('/api/live', (c) => c.json(live.payload()));

  app.get('/api/live/traces', (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
    return c.json({ traces: live.traces(limit) });
  });

  app.get('/api/live/traces/:id', (c) => {
    const spans = live.trace(c.req.param('id').toLowerCase());
    if (!spans)
      return c.json({ error: 'That trace is not here: it never came, or it is gone.' }, 404);
    return c.json({ spans });
  });

  app.post('/api/live/clear', (c) => {
    live.store.clear();
    return c.json({ ok: true });
  });
}
