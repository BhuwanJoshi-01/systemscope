import http2 from 'node:http2';
import { performance } from 'node:perf_hooks';
import type { HostAllowlist } from '../guards/hosts.ts';
import { guardedLookup } from '../http/client.ts';
import { explainSocketError, type ProbeOptions, type ProbeResult } from './socket.ts';

/** grpc.health.v1's statuses, by the number each travels as. */
export const SERVING_STATUS = ['UNKNOWN', 'SERVING', 'NOT_SERVING', 'SERVICE_UNKNOWN'] as const;

/** gRPC's code for a method the server does not have: a server without the health service. */
const UNIMPLEMENTED = 12;

/** Bytes of an answer a health check keeps; a health answer is a few bytes. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** A gRPC message on the wire: not compressed, its length, then its bytes. */
export function grpcFrame(message: Uint8Array): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(message.length, 1);
  return Buffer.concat([head, message]);
}

/** HealthCheckRequest `{ string service = 1 }`; empty asks about the whole server. */
export function healthRequest(service = ''): Buffer {
  if (!service) return Buffer.alloc(0);
  const name = Buffer.from(service, 'utf8');
  if (name.length > 127) throw new Error('A gRPC service name this long is not one to check.');
  return Buffer.concat([Buffer.from([0x0a, name.length]), name]);
}

/** Reads a protobuf varint at `at`: its value and where it ends, or undefined past the end. */
function varint(bytes: Uint8Array, at: number): { value: number; end: number } | undefined {
  let value = 0;
  for (let shift = 0, i = at; i < bytes.length && shift < 35; shift += 7, i++) {
    const byte = bytes[i] as number;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, end: i + 1 };
  }
  return undefined;
}

/**
 * HealthCheckResponse `{ ServingStatus status = 1 }`: the status, or undefined when the bytes
 * are not one. Fields it does not know are skipped, as protobuf allows.
 */
export function healthStatus(message: Uint8Array): number | undefined {
  let status = 0;
  let at = 0;
  while (at < message.length) {
    const tag = varint(message, at);
    if (!tag) return undefined;
    at = tag.end;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value % 8;
    if (wire === 0) {
      const value = varint(message, at);
      if (!value) return undefined;
      if (field === 1) status = value.value;
      at = value.end;
    } else if (wire === 2) {
      const length = varint(message, at);
      if (!length || length.end + length.value > message.length) return undefined;
      at = length.end + length.value;
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4;
      if (at > message.length) return undefined;
    } else return undefined;
  }
  return status;
}

/** The messages in a gRPC body, or undefined when it is not framed as gRPC. */
export function grpcMessages(body: Uint8Array): Uint8Array[] | undefined {
  const messages: Uint8Array[] = [];
  let at = 0;
  while (at < body.length) {
    if (at + 5 > body.length || body[at] !== 0) return undefined;
    const length = Buffer.from(body.subarray(at + 1, at + 5)).readUInt32BE(0);
    if (at + 5 + length > body.length) return undefined;
    messages.push(new Uint8Array(body.subarray(at + 5, at + 5 + length)));
    at += 5 + length;
  }
  return messages;
}

/**
 * Asks a gRPC server for its health with the standard health service
 * (`grpc.health.v1.Health/Check`): SERVING is up, anything else is said. A server without that
 * service still answers in gRPC, so it is up, and the result says so. `grpc://host:50051` (no
 * TLS) or `grpcs://host:443`; `http(s)://` works the same.
 */
export function probeGrpc(
  url: string,
  allowlist: HostAllowlist,
  options: ProbeOptions & { service?: string } = {},
): Promise<ProbeResult> {
  const parsed = new URL(url.replace(/^grpc(s?):/, 'http$1:'));
  const secure = parsed.protocol === 'https:';
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  const port = Number(parsed.port || (secure ? 443 : 80));
  const target = `${parsed.hostname}:${port}`;
  const started = performance.now();
  const timings: Record<string, number> = {};
  const done = (result: Omit<ProbeResult, 'target' | 'ms' | 'timings'>): ProbeResult => ({
    target,
    ms: performance.now() - started,
    timings,
    ...result,
  });
  const verdict = allowlist.check(parsed.href);
  if (!verdict.ok) return Promise.resolve(done({ ok: false, error: verdict.message }));
  const timeoutMs = options.timeoutMs ?? 5_000;

  return new Promise((resolve) => {
    let settled = false;
    const session = http2.connect(`${parsed.protocol}//${parsed.host}`, {
      lookup: guardedLookup(options.lookup),
      ...(secure ? { servername: host } : {}),
    });
    const finish = (result: Omit<ProbeResult, 'target' | 'ms' | 'timings'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      session.destroy();
      resolve(done(result));
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: `No answer from ${target} within ${timeoutMs / 1000} s.` }),
      timeoutMs,
    );
    session.on('error', (error) => finish({ ok: false, error: explainSocketError(error, target) }));
    session.on('connect', () => {
      timings.connect = performance.now() - started;
    });
    const askedAt = performance.now();
    const request = session.request({
      ':method': 'POST',
      ':path': '/grpc.health.v1.Health/Check',
      'content-type': 'application/grpc',
      te: 'trailers',
    });
    request.on('error', (error) => finish({ ok: false, error: explainSocketError(error, target) }));
    let headers: http2.IncomingHttpHeaders = {};
    let trailers: http2.IncomingHttpHeaders = {};
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('response', (answer) => {
      headers = answer;
    });
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_ANSWER_BYTES) chunks.push(chunk);
    });
    request.on('trailers', (answer) => {
      trailers = answer;
    });
    request.on('end', () => {
      timings.check = performance.now() - askedAt;
      const notGrpc = { ok: false, error: `${target} answered, but not like a gRPC server.` };
      const type = String(headers['content-type'] ?? '');
      if (Number(headers[':status']) !== 200 || !type.startsWith('application/grpc')) {
        return finish(notGrpc);
      }
      // A failure can come in the headers alone, with no body and no trailers.
      const code = Number(trailers['grpc-status'] ?? headers['grpc-status']);
      // gRPC sends its message percent-encoded.
      const raw = String(trailers['grpc-message'] ?? headers['grpc-message'] ?? '');
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        // Not percent-encoded after all: shown as it came.
      }
      const said = decoded.replace(/\s+/g, ' ').trim().slice(0, 160);
      if (code === UNIMPLEMENTED) {
        return finish({ ok: true, detail: 'answers gRPC; it has no health service to ask' });
      }
      if (code !== 0) {
        return finish({
          ok: false,
          error: `The health check answered gRPC status ${Number.isNaN(code) ? 'none' : code}${said ? `: ${said}` : ''}.`,
        });
      }
      const messages = size > MAX_ANSWER_BYTES ? undefined : grpcMessages(Buffer.concat(chunks));
      const status = messages?.[0] ? healthStatus(messages[0]) : undefined;
      if (status === undefined) return finish(notGrpc);
      const name = SERVING_STATUS[status] ?? `status ${status}`;
      finish(
        status === 1
          ? { ok: true, detail: 'SERVING' }
          : { ok: false, error: `The server says it is ${name}.` },
      );
    });
    request.end(grpcFrame(healthRequest(options.service)));
  });
}
