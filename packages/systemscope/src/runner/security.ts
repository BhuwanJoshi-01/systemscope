import type { MiddlewareHandler } from 'hono';
import { isApiPath } from './session.ts';

/** Host names that mean "this machine". */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Rejects requests whose Host is not a loopback name on our port. A web page
 * on another site cannot reach the runner through DNS rebinding, because its
 * requests carry that site's host name.
 */
export function loopbackOnly(port: number): MiddlewareHandler {
  return async (c, next) => {
    const url = new URL(c.req.url);
    const hostname = url.hostname;
    const requestPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (!LOOPBACK.has(hostname) || requestPort !== port) {
      return c.json({ error: 'SystemScope only answers requests addressed to this machine.' }, 403);
    }
    await next();
  };
}

/** Headers that stop other sites from framing the UI or sniffing responses. */
export function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    if (isApiPath(c.req.path)) c.header('Cache-Control', 'no-store');
  };
}
