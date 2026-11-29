import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { isBlockedAddress } from '../guards/hosts.ts';

export interface HttpRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Whole request, from start to last byte. Default 30 s. */
  timeoutMs?: number;
  /** Bodies are kept up to this size; the rest is not read. Default 10 MB. */
  maxBodyBytes?: number;
  signal?: AbortSignal;
}

/**
 * How long each phase took, in milliseconds. `dns`, `tcp` and `tls` are missing when they did
 * not happen: a reused connection, an IP address, or plain HTTP.
 */
export interface Timings {
  dns?: number;
  tcp?: number;
  tls?: number;
  /** From the request being sent to the first byte of the answer: mostly the server's work. */
  wait: number;
  /** From the first byte to the last. */
  download: number;
  total: number;
  /** True when an open connection was reused, so there was no DNS, TCP or TLS step. */
  reused: boolean;
}

export interface HttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string | string[]>;
  body: Uint8Array;
  /** True when the body was longer than `maxBodyBytes` and cut there. */
  truncated: boolean;
  timings: Timings;
  /** The IP address that answered. */
  remoteAddress?: string;
}

export type HttpErrorCode =
  | 'blocked-address'
  | 'refused'
  | 'not-found'
  | 'timeout'
  | 'aborted'
  | 'reset'
  | 'tls'
  | 'protocol'
  | 'network';

/** A call that got no answer. The message says what happened in plain words. */
export class HttpError extends Error {
  readonly code: HttpErrorCode;
  constructor(code: HttpErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HttpError';
    this.code = code;
  }
}

/**
 * A call's host comes from its URL alone: the one the environment lists and the trust prompt
 * shows. A Host header would send the request, and every secret in it, to whichever site that
 * name picks at the same address, such as another site on a shared CDN or ingress. Node would
 * even use the header for TLS (SNI), so that site's certificate would pass. So no call may set
 * one, whether from an endpoint, a test, a flow or a sign-in profile.
 */
export function refuseHostHeader(headers: Readonly<Record<string, string>> | undefined): void {
  if (headers && Object.keys(headers).some((name) => name.toLowerCase() === 'host')) {
    throw new HttpError(
      'protocol',
      'A call cannot set its own Host header: the host comes from the URL, which is the one the environment lists. Put the address you mean in the environment instead.',
    );
  }
}

/** The name TLS asks the server for: the URL's host, and none for an IP address. */
export function serverNameOf(url: URL): string {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return isIP(host) ? '' : host;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

/** Keep-alive agents shared by every call, so timings show when a connection is reused. */
const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 32 }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 32 }),
};

const BLOCKED = 'EBLOCKED';

/**
 * A lookup that answers each host it was given with the addresses found before, and refuses
 * every other: a load connects only where it was checked to go, whatever DNS says while it runs.
 */
export function pinnedLookup(
  hosts: Readonly<Record<string, readonly { address: string; family: number }[]>>,
): LookupFunction {
  return (hostname, options, callback) => {
    const addresses = Object.hasOwn(hosts, hostname) ? (hosts[hostname] ?? []) : [];
    if (addresses.length === 0) {
      const refusal = Object.assign(new Error(`${hostname} was not checked for this load.`), {
        code: 'ENOTFOUND',
      });
      callback(refusal, '', 0);
      return;
    }
    if (options.all) {
      (callback as unknown as (err: null, all: LookupAddress[]) => void)(null, [...addresses]);
    } else {
      const first = addresses[0] as LookupAddress;
      callback(null, first.address, first.family);
    }
  };
}

/**
 * DNS lookup that refuses names resolving to metadata or link-local addresses: a friendly
 * name pointed at 169.254.169.254 is refused like the address itself.
 */
export function guardedLookup(
  lookup: LookupFunction = dnsLookup as LookupFunction,
  onResolved?: () => void,
): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, result) => {
      if (error) {
        callback(error, '', 0);
        return;
      }
      onResolved?.();
      const addresses = result as unknown as LookupAddress[];
      const blocked = addresses.find((entry) => isBlockedAddress(entry.address));
      if (blocked || addresses.length === 0) {
        const refusal = Object.assign(
          new Error(
            blocked
              ? `${hostname} points at ${blocked.address}, a cloud metadata or link-local address. SystemScope never calls those.`
              : `${hostname} has no address.`,
          ),
          { code: blocked ? BLOCKED : 'ENOTFOUND' },
        );
        callback(refusal, '', 0);
        return;
      }
      if (options.all) {
        (callback as unknown as (err: null, all: LookupAddress[]) => void)(null, addresses);
      } else {
        const first = addresses[0] as LookupAddress;
        callback(null, first.address, first.family);
      }
    });
  };
}

function explain(error: unknown, url: URL, timeoutMs: number, aborted: boolean, timedOut: boolean) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const target = url.port ? `${url.hostname}:${url.port}` : url.hostname;
  if (timedOut)
    return new HttpError('timeout', `No answer from ${target} within ${timeoutMs / 1000} s.`, {
      cause: error,
    });
  if (aborted) return new HttpError('aborted', 'The call was cancelled.', { cause: error });
  if (code === BLOCKED)
    return new HttpError('blocked-address', (error as Error).message, { cause: error });
  if (code === 'ECONNREFUSED') {
    return new HttpError('refused', `Nothing is listening at ${target}. Is the service running?`, {
      cause: error,
    });
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new HttpError('not-found', `The host name ${url.hostname} could not be found.`, {
      cause: error,
    });
  }
  if (code === 'ECONNRESET' || code === 'EPIPE') {
    return new HttpError('reset', `${target} closed the connection before answering.`, {
      cause: error,
    });
  }
  if (
    typeof code === 'string' &&
    (code.startsWith('ERR_TLS') || code.includes('CERT') || code === 'DEPTH_ZERO_SELF_SIGNED_CERT')
  ) {
    return new HttpError('tls', `The TLS certificate of ${target} is not trusted (${code}).`, {
      cause: error,
    });
  }
  if (code === 'HPE_INVALID_CONSTANT' || code?.startsWith('HPE_')) {
    return new HttpError('protocol', `${target} did not answer with valid HTTP.`, { cause: error });
  }
  return new HttpError(
    'network',
    `The call to ${target} failed: ${(error as Error)?.message ?? 'unknown error'}.`,
    { cause: error },
  );
}

/** Options for tests: a custom DNS lookup and clock. */
export interface SendOptions {
  lookup?: LookupFunction;
  now?: () => number;
}

/**
 * Sends one HTTP request and measures it, without following redirects. Only the runner calls
 * this, after the guards have checked the URL.
 */
export function sendOnce(request: HttpRequest, options: SendOptions = {}): Promise<HttpResponse> {
  const now = options.now ?? (() => performance.now());
  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return Promise.reject(
      new HttpError('protocol', `Only http and https URLs can be called, not ${url.protocol}`),
    );
  }
  try {
    refuseHostHeader(request.headers);
  } catch (error) {
    return Promise.reject(error);
  }
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBody = request.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;

  return new Promise<HttpResponse>((resolve, reject) => {
    const start = now();
    const marks: { dns?: number; tcp?: number; tls?: number; sent?: number; first?: number } = {};
    let reused = false;
    const fail = (error: unknown) =>
      reject(explain(error, url, timeoutMs, request.signal?.aborted === true, timeout.aborted));

    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, {
      method: request.method,
      headers: request.headers ?? {},
      agent: url.protocol === 'https:' ? agents['https:'] : agents['http:'],
      // TLS names the URL's host, whatever the headers say.
      ...(url.protocol === 'https:' ? { servername: serverNameOf(url) } : {}),
      // Timed here rather than with the socket's lookup event, which can fire before a
      // listener is attached when the answer comes back at once (a cache, a hosts file).
      lookup: guardedLookup(options.lookup, () => {
        marks.dns = now();
      }),
      signal,
    });

    req.on('socket', (socket) => {
      reused = req.reusedSocket;
      if (reused) return;
      socket.once('connect', () => {
        marks.tcp = now();
      });
      socket.once('secureConnect', () => {
        marks.tls = now();
      });
    });
    req.on('finish', () => {
      marks.sent = now();
    });
    req.on('error', fail);
    req.on('response', (res: IncomingMessage) => {
      marks.first = now();
      // Read now: with keep-alive the socket goes back to the pool when the body ends.
      const remoteAddress = res.socket?.remoteAddress;
      const chunks: Uint8Array[] = [];
      let size = 0;
      let truncated = false;
      const finish = () => {
        const end = now();
        const connected = marks.tls ?? marks.tcp ?? marks.dns ?? start;
        const timings: Timings = {
          ...(marks.dns !== undefined ? { dns: marks.dns - start } : {}),
          ...(marks.tcp !== undefined ? { tcp: marks.tcp - (marks.dns ?? start) } : {}),
          ...(marks.tls !== undefined
            ? { tls: marks.tls - (marks.tcp ?? marks.dns ?? start) }
            : {}),
          wait: (marks.first ?? end) - Math.max(marks.sent ?? connected, connected),
          download: end - (marks.first ?? end),
          total: end - start,
          reused,
        };
        const headers: Record<string, string | string[]> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          if (value !== undefined) headers[name] = value;
        }
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers,
          body: Buffer.concat(chunks),
          truncated,
          timings,
          ...(remoteAddress ? { remoteAddress } : {}),
        });
      };
      res.on('data', (chunk: Buffer) => {
        if (truncated) return;
        if (size + chunk.length > maxBody) {
          chunks.push(chunk.subarray(0, maxBody - size));
          size = maxBody;
          truncated = true;
          // Stop reading: the rest of a huge body is never downloaded.
          res.destroy();
          finish();
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      res.on('end', () => {
        if (!truncated) finish();
      });
      res.on('error', (error) => {
        if (!truncated) fail(error);
      });
    });

    if (request.body !== undefined) req.write(request.body);
    req.end();
  });
}
