import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';
import type { HostAllowlist } from '../guards/hosts.ts';
import { guardedLookup, HttpError, type SendOptions } from '../http/client.ts';
import { RequestBlockedError, send } from '../http/send.ts';
import { explainSocketError, type ProbeOptions, type ProbeResult } from './socket.ts';

const target = (url: URL) =>
  `${url.hostname}:${url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80)}`;

/** GETs a health path; healthy when the status is one of `expect` (default: any 2xx). */
export async function probeHttp(
  url: string,
  allowlist: HostAllowlist,
  options: ProbeOptions & { expect?: number | readonly number[]; sendOptions?: SendOptions } = {},
): Promise<ProbeResult> {
  const parsed = new URL(url);
  const started = performance.now();
  try {
    const response = await send(
      {
        method: 'GET',
        url,
        headers: { accept: '*/*' },
        timeoutMs: options.timeoutMs ?? 5_000,
        maxBodyBytes: 64 * 1024,
      },
      allowlist,
      options.sendOptions,
    );
    const expected = options.expect === undefined ? undefined : [options.expect].flat();
    const ok = expected
      ? expected.includes(response.status)
      : response.status >= 200 && response.status < 300;
    const timings: Record<string, number> = {};
    for (const [phase, value] of Object.entries(response.timings)) {
      if (typeof value === 'number') timings[phase] = value;
    }
    return {
      ok,
      target: target(parsed),
      ms: response.timings.total,
      timings,
      detail: `${response.status} ${response.statusText}`.trim(),
      ...(ok
        ? {}
        : {
            error: `${parsed.pathname} answered ${response.status}${expected ? `, expected ${expected.join(' or ')}` : ''}.`,
          }),
    };
  } catch (error) {
    const message =
      error instanceof HttpError || error instanceof RequestBlockedError
        ? error.message
        : explainSocketError(error, target(parsed));
    return {
      ok: false,
      target: target(parsed),
      ms: performance.now() - started,
      timings: {},
      error: message,
    };
  }
}

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Opens a WebSocket handshake and checks the server's answer, then closes. `ws://` and `wss://`
 * URLs, or `http(s)://`, which are switched to the WebSocket scheme.
 */
export function probeWebSocket(
  url: string,
  allowlist: HostAllowlist,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const parsed = new URL(url.replace(/^http/, 'ws'));
  const secure = parsed.protocol === 'wss:';
  const started = performance.now();
  const done = (result: Omit<ProbeResult, 'target' | 'ms' | 'timings'>): ProbeResult => ({
    target: target(parsed),
    ms: performance.now() - started,
    timings: {},
    ...result,
  });
  const verdict = allowlist.check(parsed.href.replace(/^ws/, 'http'));
  if (!verdict.ok) return Promise.resolve(done({ ok: false, error: verdict.message }));

  return new Promise((resolve) => {
    const key = randomBytes(16).toString('base64');
    const request = (secure ? https : http).request({
      host: parsed.hostname.replace(/^\[(.*)\]$/, '$1'),
      port: parsed.port || (secure ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': key,
      },
      agent: false,
      lookup: guardedLookup(options.lookup),
      timeout: options.timeoutMs ?? 5_000,
    });
    request.on('upgrade', (response, socket) => {
      socket.destroy();
      const expected = createHash('sha1')
        .update(key + WEBSOCKET_GUID)
        .digest('base64');
      const accepted = response.headers['sec-websocket-accept'] === expected;
      resolve(
        done(
          accepted
            ? { ok: true, detail: '101 Switching Protocols' }
            : {
                ok: false,
                error: 'The server switched protocols but did not accept the WebSocket key.',
              },
        ),
      );
    });
    request.on('response', (response) => {
      response.resume();
      resolve(
        done({
          ok: false,
          error: `${parsed.pathname} answered ${response.statusCode} instead of opening a WebSocket.`,
        }),
      );
    });
    request.on('timeout', () => {
      request.destroy();
      resolve(
        done({
          ok: false,
          error: `No answer from ${target(parsed)} within ${(options.timeoutMs ?? 5_000) / 1000} s.`,
        }),
      );
    });
    request.on('error', (error) =>
      resolve(done({ ok: false, error: explainSocketError(error, target(parsed)) })),
    );
    request.end();
  });
}
