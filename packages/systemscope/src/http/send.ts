import type { HostAllowlist } from '../guards/hosts.ts';
import {
  type HttpRequest,
  type HttpResponse,
  type SendOptions,
  sendOnce,
  type Timings,
} from './client.ts';

export const MAX_REDIRECTS = 5;

/** One redirect on the way to the final answer. */
export interface Hop {
  status: number;
  url: string;
  timings: Timings;
}

export interface SentResponse extends HttpResponse {
  /** The address of the final answer. */
  url: string;
  /** Redirects followed to get there, in order. */
  redirects: Hop[];
}

export type BlockedCode = 'not-allowed' | 'blocked-address' | 'bad-url' | 'too-many-redirects';

/** A call the guards stopped before it was sent. */
export class RequestBlockedError extends Error {
  readonly code: BlockedCode;
  constructor(code: BlockedCode, message: string) {
    super(message);
    this.name = 'RequestBlockedError';
    this.code = code;
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * The only headers that follow a redirect to another origin: none can carry a secret. Any other
 * header could hold one under a name of its own: a sign-in profile may send its key as
 * `PRIVATE-TOKEN` or `X-Auth-Token`, so a list of credential names could never be complete.
 */
const PLAIN = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'content-length',
  'content-type',
  'pragma',
  'traceparent',
  'tracestate',
  'user-agent',
]);

function check(allowlist: HostAllowlist, url: string, redirected: boolean): void {
  const verdict = allowlist.check(url);
  if (verdict.ok) return;
  throw new RequestBlockedError(
    verdict.reason,
    redirected ? `The answer redirected to another address. ${verdict.message}` : verdict.message,
  );
}

/**
 * Sends a request, following redirects by hand (at most five). The first address and every
 * redirect are checked against the environment's hosts before anything is sent, and
 * credentials are dropped when a redirect leaves the original origin.
 */
export async function send(
  request: HttpRequest,
  allowlist: HostAllowlist,
  options: SendOptions & { maxRedirects?: number } = {},
): Promise<SentResponse> {
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  check(allowlist, request.url, false);
  const origin = new URL(request.url).origin;
  const redirects: Hop[] = [];
  let current: HttpRequest = request;

  for (;;) {
    const response = await sendOnce(current, options);
    const location = response.headers.location;
    const target = Array.isArray(location) ? location[0] : location;
    if (!REDIRECTS.has(response.status) || !target) {
      return { ...response, url: current.url, redirects };
    }
    if (redirects.length >= maxRedirects) {
      throw new RequestBlockedError(
        'too-many-redirects',
        `Stopped after ${maxRedirects} redirects; the last one pointed at ${new URL(target, current.url).href}.`,
      );
    }
    let next: URL;
    try {
      next = new URL(target, current.url);
    } catch {
      throw new RequestBlockedError(
        'bad-url',
        'The answer redirected to an address that is not a valid URL.',
      );
    }
    check(allowlist, next.href, true);
    redirects.push({ status: response.status, url: current.url, timings: response.timings });

    // Like browsers: 303, and 301 or 302 after a POST, become a GET without a body.
    const becomesGet =
      response.status === 303
        ? current.method !== 'HEAD'
        : (response.status === 301 || response.status === 302) && current.method === 'POST';
    const headers = { ...(current.headers ?? {}) };
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase();
      const crossOrigin = next.origin !== origin && !PLAIN.has(lower);
      const bodyHeader = becomesGet && (lower === 'content-type' || lower === 'content-length');
      if (crossOrigin || bodyHeader || lower === 'host') delete headers[name];
    }
    const { body: _dropped, ...rest } = current;
    current = becomesGet
      ? { ...rest, method: 'GET', url: next.href, headers }
      : { ...current, url: next.href, headers };
  }
}
