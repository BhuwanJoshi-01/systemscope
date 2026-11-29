import { Hono } from 'hono';
import type { LiveService } from '../live/service.ts';
import { VERSION } from '../version.ts';
import { registerCallRoutes } from './call-routes.ts';
import type { CallService } from './calls.ts';
import { registerDriftRoutes } from './drift-routes.ts';
import { registerEditRoutes } from './edit-routes.ts';
import { EventHub } from './events.ts';
import { registerExportRoutes } from './export-routes.ts';
import { registerLayoutRoutes } from './layout-routes.ts';
import { OTLP_TRACES, registerLiveRoutes } from './live-routes.ts';
import { loopbackOnly, securityHeaders } from './security.ts';
import { createSessions, type Sessions, sameOriginWrites, sessionAuth } from './session.ts';
import { staticHandler } from './static.ts';
import { eventStream } from './stream.ts';
import type { Workspace } from './workspace.ts';

/** What the runner knows about the workspace it serves. */
export interface RunnerContext {
  /** The port the runner listens on; requests for other ports are refused. */
  port: number;
  /** Absolute path of the manifest being served. */
  manifestPath: string;
  /** Sessions; a fresh token is made when omitted. */
  sessions?: Sessions;
  /** Live events for the UI; a new hub is made when omitted. */
  hub?: EventHub;
  /** The manifest being served; /api/workspace is only available with one. */
  workspace?: Workspace;
  /** Folder of the built web UI; without it, pages explain how to build the UI. */
  uiDir?: string;
  /** Trust, calls and runs; those API routes exist only with it. */
  calls?: CallService;
  /** Compares the map with the code at /api/drift. On by default; off for a project with no code. */
  drift?: boolean;
  /** Live mode: spans from OpenTelemetry exporters at /v1/traces, and /api/live for the page. */
  live?: LiveService;
}

/** Builds the runner's HTTP app. Kept free of I/O so tests can call it directly. */
export function createApp(ctx: RunnerContext): Hono {
  const sessions = ctx.sessions ?? createSessions(ctx.port);
  const hub = ctx.hub ?? new EventHub();
  const app = new Hono();
  app.use('*', securityHeaders());
  app.use('*', loopbackOnly(ctx.port));
  app.use('*', sessionAuth(sessions));
  // Exporters send spans with no Origin and in protobuf: /v1/traces makes its own checks.
  app.use('*', sameOriginWrites(ctx.port, ctx.live ? [OTLP_TRACES] : []));

  app.get('/api/health', (c) =>
    c.json({ ok: true, name: 'systemscope', version: VERSION, manifest: ctx.manifestPath }),
  );

  app.get('/api/stream', (c) => eventStream(c, hub, { manifest: ctx.manifestPath }));

  app.get('/api/workspace', (c) => {
    if (!ctx.workspace?.current) return c.json({ error: 'No workspace is loaded.' }, 503);
    return c.json(ctx.workspace.payload());
  });

  if (ctx.calls) registerCallRoutes(app, ctx.calls);
  if (ctx.workspace && ctx.drift !== false) registerDriftRoutes(app, ctx.workspace);
  if (ctx.workspace) registerEditRoutes(app, ctx.workspace);
  if (ctx.workspace) registerLayoutRoutes(app, ctx.workspace);
  if (ctx.workspace) registerExportRoutes(app, ctx.workspace);
  if (ctx.live) registerLiveRoutes(app, ctx.live);

  // Everything that is not the API is the web UI.
  const ui = staticHandler(ctx.uiDir);
  app.get('*', (c, next) => (new URL(c.req.url).pathname.startsWith('/api/') ? next() : ui(c)));

  app.notFound((c) => c.json({ error: `Not found: ${new URL(c.req.url).pathname}` }, 404));
  if (!ctx.calls) {
    app.onError((error, c) => {
      console.error(error);
      return c.json({ error: 'Internal error in the SystemScope runner.' }, 500);
    });
  }
  return app;
}
