import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

/**
 * Who may use the runner. `serve` prints a link with a one-time token; opening
 * it exchanges the token for an HttpOnly session cookie (the same idea
 * Jupyter uses). Other local programs and web pages never see the cookie.
 */
export interface Sessions {
  /** The startup token printed in the link. */
  readonly token: string;
  /** Cookie name, per port: cookies on 127.0.0.1 are shared across ports. */
  readonly cookie: string;
  has(id: string | undefined): boolean;
  create(): string;
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createSessions(port: number, token: string = randomToken()): Sessions {
  const ids = new Set<string>();
  return {
    token,
    cookie: `systemscope_${port}`,
    has: (id) => id !== undefined && ids.has(id),
    create: () => {
      const id = randomToken(32);
      ids.add(id);
      return id;
    },
  };
}

/** Paths anyone on this machine may call without a session. */
const PUBLIC_API = new Set(['/api/health', '/api/session']);

/**
 * Whether a request is for the API. It takes the path the router matches (`c.req.path`), never
 * the URL as written: the router decodes `/%61pi/workspace` to `/api/workspace`, so a check on
 * the written form would let that spelling reach an API route without a session.
 */
export function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

/**
 * Exchanges `?token=…` for a session cookie on page loads, and requires a
 * session for every API call except the public ones.
 */
export function sessionAuth(sessions: Sessions): MiddlewareHandler {
  return async (c, next) => {
    const url = new URL(c.req.url);
    const path = c.req.path;
    const token = url.searchParams.get('token');
    if (c.req.method === 'GET' && token !== null && !isApiPath(path)) {
      if (!sameSecret(token, sessions.token)) {
        return c.text(
          'This SystemScope link is not valid any more. Use the link printed by the latest `systemscope serve`.',
          403,
        );
      }
      setCookie(c, sessions.cookie, sessions.create(), {
        httpOnly: true,
        sameSite: 'Strict',
        path: '/',
      });
      url.searchParams.delete('token');
      return c.redirect(`${url.pathname}${url.search}`, 302);
    }
    if (isApiPath(path) && !PUBLIC_API.has(path)) {
      if (!sessions.has(getCookie(c, sessions.cookie))) {
        return c.json(
          { error: 'Open SystemScope with the link printed by `systemscope serve`.' },
          401,
        );
      }
    }
    await next();
  };
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Changing requests must come from the UI itself: a matching Origin and a
 * JSON body. A form or script on another site can do neither. Paths in
 * `except` make their own checks: OpenTelemetry exporters send no Origin, and
 * send protobuf.
 */
export function sameOriginWrites(port: number, except: readonly string[] = []): MiddlewareHandler {
  const allowed = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
  ]);
  const own = new Set(except);
  return async (c, next) => {
    if (MUTATING.has(c.req.method) && !own.has(c.req.path)) {
      const origin = c.req.header('origin');
      if (!origin || !allowed.has(origin)) {
        return c.json({ error: 'Changes must come from the SystemScope page itself.' }, 403);
      }
      const type = c.req.header('content-type') ?? '';
      if (!type.toLowerCase().startsWith('application/json')) {
        return c.json({ error: 'Send changes as application/json.' }, 415);
      }
    }
    await next();
  };
}
