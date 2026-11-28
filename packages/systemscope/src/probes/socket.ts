import { type LookupFunction, connect as netConnect, type Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { connect as tlsConnect } from 'node:tls';
import { guardedLookup } from '../http/client.ts';

/** How a probe went. Messages name `host:port` only, never a URL that may hold a password. */
export interface ProbeResult {
  ok: boolean;
  /** `host:port` that was probed. */
  target: string;
  /** Milliseconds from start to the final answer. */
  ms: number;
  /** Phase times, such as dns and connect. */
  timings: Record<string, number>;
  /** The server's version, when it says. */
  version?: string;
  /** What the server answered, such as PONG. */
  detail?: string;
  /** Why it failed, in plain words. */
  error?: string;
}

export interface ProbeOptions {
  timeoutMs?: number;
  /** A DNS lookup for tests; the real one, guarded, by default. */
  lookup?: LookupFunction;
  signal?: AbortSignal;
}

export const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

/** A plain explanation of a socket failure. */
export function explainSocketError(error: unknown, target: string): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EBLOCKED') return (error as Error).message;
  if (code === 'ECONNREFUSED') return `Nothing is listening at ${target}. Is the service running?`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return `The host name of ${target} could not be found.`;
  if (code === 'ECONNRESET' || code === 'EPIPE') return `${target} closed the connection.`;
  if (typeof code === 'string' && (code.includes('CERT') || code.startsWith('ERR_TLS'))) {
    return `The TLS certificate of ${target} is not trusted (${code}).`;
  }
  return `Could not reach ${target}: ${(error as Error)?.message ?? 'unknown error'}.`;
}

export interface OpenSocket {
  socket: Socket;
  timings: Record<string, number>;
  started: number;
}

/**
 * Opens a TCP (or TLS) connection with timings and the DNS guard. Rejects with a plain message;
 * the caller closes the socket.
 */
export function openSocket(
  host: string,
  port: number,
  options: ProbeOptions & { tls?: boolean } = {},
): Promise<OpenSocket> {
  const target = `${host}:${port}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const timings: Record<string, number> = {};
    const lookup = guardedLookup(options.lookup, () => {
      timings.dns = performance.now() - started;
    });
    const socket = options.tls
      ? tlsConnect({ host, port, servername: host, lookup })
      : netConnect({ host, port, lookup });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`No answer from ${target} within ${timeoutMs / 1000} s.`));
    }, timeoutMs);
    const abort = () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error('The probe was cancelled.'));
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    socket.once('connect', () => {
      timings.connect = performance.now() - started - (timings.dns ?? 0);
    });
    socket.once(options.tls ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (options.tls)
        timings.tls = performance.now() - started - (timings.dns ?? 0) - (timings.connect ?? 0);
      resolve({ socket, timings, started });
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      reject(new Error(explainSocketError(error, target)));
    });
  });
}

/** Checks that something accepts connections at host:port. */
export async function probeTcp(
  host: string,
  port: number,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const target = `${host}:${port}`;
  const started = performance.now();
  try {
    const open = await openSocket(host, port, options);
    open.socket.destroy();
    return { ok: true, target, ms: performance.now() - open.started, timings: open.timings };
  } catch (error) {
    return {
      ok: false,
      target,
      ms: performance.now() - started,
      timings: {},
      error: (error as Error).message,
    };
  }
}
