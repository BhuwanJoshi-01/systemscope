import { Hono } from 'hono';
import { VERSION } from '../version.ts';
import { loopbackOnly, securityHeaders } from './security.ts';
import { createSessions, type Sessions, sameOriginWrites, sessionAuth } from './session.ts';

/** What the runner knows about the workspace it serves. */
export interface RunnerContext {
  /** The port the runner listens on; requests for other ports are refused. */
  port: number;
  /** Absolute path of the manifest being served. */
  manifestPath: string;
  /** Sessions; a fresh token is made when omitted. */
  sessions?: Sessions;
}

/** Builds the runner's HTTP app. Kept free of I/O so tests can call it directly. */
export function createApp(ctx: RunnerContext): Hono {
  const sessions = ctx.sessions ?? createSessions(ctx.port);
  const app = new Hono();
  app.use('*', securityHeaders());
  app.use('*', loopbackOnly(ctx.port));
  app.use('*', sessionAuth(sessions));
  app.use('*', sameOriginWrites(ctx.port));

  app.get('/api/health', (c) =>
    c.json({ ok: true, name: 'systemscope', version: VERSION, manifest: ctx.manifestPath }),
  );

  app.notFound((c) => c.json({ error: `Not found: ${new URL(c.req.url).pathname}` }, 404));
  app.onError((error, c) => {
    console.error(error);
    return c.json({ error: 'Internal error in the SystemScope runner.' }, 500);
  });
  return app;
}
