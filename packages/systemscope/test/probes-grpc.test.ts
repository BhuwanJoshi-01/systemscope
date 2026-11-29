import http2, { type Http2Server } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HostAllowlist } from '../src/guards/hosts.ts';
import {
  grpcFrame,
  grpcMessages,
  healthRequest,
  healthStatus,
  probeGrpc,
} from '../src/probes/grpc.ts';

const servers: Http2Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => server.close(resolve));
  }
});

type Answer = { status: number } | { grpcStatus: number; message?: string } | { plain: string };

/** A stand-in gRPC server, without TLS, that answers the health check as told. */
async function grpcServer(answer: Answer): Promise<string> {
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    stream.on('data', () => {});
    stream.on('end', () => {
      if ('plain' in answer) {
        stream.respond({ ':status': 200, 'content-type': 'text/plain' });
        stream.end(answer.plain);
        return;
      }
      if (headers[':path'] !== '/grpc.health.v1.Health/Check' || 'grpcStatus' in answer) {
        // Trailers-only: the status comes in the headers, with no body.
        const code = 'grpcStatus' in answer ? answer.grpcStatus : 12;
        stream.respond(
          {
            ':status': 200,
            'content-type': 'application/grpc',
            'grpc-status': String(code),
            ...('message' in answer && answer.message ? { 'grpc-message': answer.message } : {}),
          },
          { endStream: true },
        );
        return;
      }
      stream.respond(
        { ':status': 200, 'content-type': 'application/grpc' },
        { waitForTrailers: true },
      );
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }));
      stream.end(grpcFrame(Buffer.from([0x08, answer.status])));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `grpc://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const allow = (url: string) => new HostAllowlist([url.replace(/^grpc/, 'http')]);

describe('the gRPC wire, for a health check', () => {
  it('frames a request, and reads a framed answer', () => {
    expect(healthRequest()).toEqual(Buffer.alloc(0));
    expect(healthRequest('shop.Orders')).toEqual(
      Buffer.concat([Buffer.from([0x0a, 11]), Buffer.from('shop.Orders')]),
    );
    expect(grpcFrame(Buffer.from([8, 1]))).toEqual(Buffer.from([0, 0, 0, 0, 2, 8, 1]));
    expect(grpcMessages(Buffer.from([0, 0, 0, 0, 2, 8, 1]))).toEqual([new Uint8Array([8, 1])]);
    // Compressed, or cut short: not framed as a health check would be.
    expect(grpcMessages(Buffer.from([1, 0, 0, 0, 0]))).toBeUndefined();
    expect(grpcMessages(Buffer.from([0, 0, 0, 0, 9, 8]))).toBeUndefined();
  });

  it('reads the status, skipping fields it does not know', () => {
    expect(healthStatus(new Uint8Array([0x08, 0x01]))).toBe(1);
    expect(healthStatus(new Uint8Array([]))).toBe(0);
    // A string in field 2 and a fixed32 in field 3, then the status.
    expect(
      healthStatus(new Uint8Array([0x12, 0x02, 0x61, 0x62, 0x1d, 1, 2, 3, 4, 0x08, 0x02])),
    ).toBe(2);
    expect(healthStatus(new Uint8Array([0x12, 0x09, 0x61]))).toBeUndefined();
    expect(healthStatus(new Uint8Array([0x0b]))).toBeUndefined();
  });
});

describe('probeGrpc', () => {
  it('is up when the server says SERVING', async () => {
    const url = await grpcServer({ status: 1 });
    const result = await probeGrpc(url, allow(url));
    expect(result).toMatchObject({ ok: true, detail: 'SERVING' });
    expect(result.timings.check).toBeGreaterThan(0);
  });

  it('says so when the server is not serving', async () => {
    const url = await grpcServer({ status: 2 });
    expect(await probeGrpc(url, allow(url))).toMatchObject({
      ok: false,
      error: 'The server says it is NOT_SERVING.',
    });
  });

  it('is up, and says so, when the server has no health service', async () => {
    const url = await grpcServer({
      grpcStatus: 12,
      message: 'unknown service grpc.health.v1.Health',
    });
    expect(await probeGrpc(url, allow(url))).toMatchObject({
      ok: true,
      detail: 'answers gRPC; it has no health service to ask',
    });
  });

  it('says what gRPC answered when the check fails', async () => {
    // gRPC percent-encodes its messages: this one has a line break in it.
    const url = await grpcServer({ grpcStatus: 7, message: 'not%0Aallowed' });
    expect(await probeGrpc(url, allow(url))).toMatchObject({
      ok: false,
      error: 'The health check answered gRPC status 7: not allowed.',
    });
  });

  it('says plainly when an HTTP/2 server is not a gRPC server', async () => {
    const url = await grpcServer({ plain: 'hello' });
    expect(await probeGrpc(url, allow(url))).toMatchObject({
      ok: false,
      error: `${url.replace('grpc://', '')} answered, but not like a gRPC server.`,
    });
  });

  it('reaches nothing outside the environment', async () => {
    const url = await grpcServer({ status: 1 });
    expect(await probeGrpc(url, new HostAllowlist(['http://elsewhere.example']))).toMatchObject({
      ok: false,
      error: expect.stringContaining('is not one of this environment'),
    });
  });
});
