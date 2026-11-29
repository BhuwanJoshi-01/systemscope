import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { performance } from 'node:perf_hooks';
import { refuseHostHeader, serverNameOf } from '../http/client.ts';
import {
  type LoadOptions,
  type LoadResult,
  type LoadSecond,
  type LoadUnit,
  runSchedule,
  Tally,
} from './schedule.ts';

/** The call a load test repeats, prepared once: every placeholder filled in, every guard passed. */
export interface LoadRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  tls?: { insecure?: boolean; ca?: string };
  /** The only addresses the load may connect to, found and checked before it started. */
  addresses?: { address: string; family: number }[];
}

export type { LoadModel, LoadOptions, LoadResult, LoadSecond } from './schedule.ts';

/** One prepared call, as the unit a load repeats. */
function callUnit(
  url: URL,
  request: LoadRequest,
  options: LoadOptions,
  tally: Tally,
  lookup: LookupFunction | undefined,
): LoadUnit & { close(): void } {
  const secure = url.protocol === 'https:';
  const slots = 'vus' in options.model ? options.model.vus : options.model.maxVus;
  const agent = secure
    ? new https.Agent({
        keepAlive: true,
        maxSockets: slots,
        rejectUnauthorized: request.tls?.insecure !== true,
        ...(request.tls?.ca ? { ca: request.tls.ca } : {}),
        servername: serverNameOf(url),
      })
    : new http.Agent({ keepAlive: true, maxSockets: slots });
  const client = secure ? https : http;
  const inflight = new Set<http.ClientRequest>();
  /** Calls cut off by a cancel, so they are not taken for failures. */
  const cut = new WeakSet<http.ClientRequest>();
  const hasLength = Object.keys(request.headers).some(
    (name) => name.toLowerCase() === 'content-length',
  );
  const headers =
    request.body !== undefined && !hasLength
      ? { ...request.headers, 'content-length': String(Buffer.byteLength(request.body)) }
      : request.headers;

  return {
    get busy() {
      return inflight.size;
    },
    run(due) {
      tally.at(performance.now()).sent++;
      let settled = false;
      let timedOut = false;
      let resolveCall: () => void = () => {};
      const promise = new Promise<void>((resolve) => {
        resolveCall = resolve;
      });
      const req = client.request(
        url,
        {
          agent,
          method: request.method,
          headers,
          timeout: options.timeoutMs ?? 30_000,
          ...(lookup ? { lookup } : {}),
        },
        (res) => {
          res.resume();
          res.on('end', () => finish(String(res.statusCode ?? 0), (res.statusCode ?? 0) >= 400));
          res.on('error', () => finish('network', true));
        },
      );
      const finish = (status: string, error: boolean) => {
        if (settled) return;
        settled = true;
        inflight.delete(req);
        const now = performance.now();
        const second = tally.at(now);
        if (status !== 'cancelled') {
          second.done++;
          second.latencies.push(now - due);
        }
        if (error) second.errors++;
        second.statuses[status] = (second.statuses[status] ?? 0) + 1;
        resolveCall();
      };
      req.on('timeout', () => {
        timedOut = true;
        req.destroy(new Error('timed out'));
      });
      req.on('error', () => {
        if (cut.has(req)) finish('cancelled', false);
        else finish(timedOut ? 'timeout' : 'network', true);
      });
      inflight.add(req);
      if (request.body !== undefined) req.write(request.body);
      req.end();
      return promise;
    },
    cut() {
      for (const req of inflight) {
        cut.add(req);
        req.destroy(new Error('cancelled'));
      }
    },
    close() {
      agent.destroy();
    },
  };
}

/**
 * Repeats the prepared call for the whole duration, on the schedule its model sets (see
 * `runSchedule`), and reports every second.
 */
export async function generateLoad(
  request: LoadRequest,
  options: LoadOptions,
  onSecond: (second: LoadSecond) => void,
  signal?: AbortSignal,
  /** How host names are looked up: the runner's guard, which refuses metadata addresses. */
  lookup?: LookupFunction,
): Promise<LoadResult> {
  const url = new URL(request.url);
  // The same rule as every other call: the host comes from the URL, never a header.
  refuseHostHeader(request.headers);
  const tally = new Tally(onSecond);
  const unit = callUnit(url, request, options, tally, lookup);
  try {
    const { cancelled, durationMs } = await runSchedule(unit, tally, options, signal);
    return { seconds: tally.finish(), cancelled, durationMs };
  } finally {
    unit.close();
  }
}
