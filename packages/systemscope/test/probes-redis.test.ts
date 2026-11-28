import type { AddressInfo } from 'node:net';
import { createServer, type LookupFunction, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeCommand, parseReply, probeRedis } from '../src/probes/redis.ts';
import { probeTcp } from '../src/probes/socket.ts';

/** A tiny Redis stand-in: optional password, PING, INFO, SELECT. */
function fakeRedis(password?: string): Server {
  return createServer((socket: Socket) => {
    let authed = password === undefined;
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      // Commands arrive as RESP arrays; read the bulk strings of each complete command.
      for (;;) {
        const match = /^\*(\d+)\r\n((?:\$\d+\r\n[^\r]*\r\n)*)/.exec(buffer);
        if (!match) return;
        const args = [...(match[2] ?? '').matchAll(/\$\d+\r\n([^\r]*)\r\n/g)].map(
          (m) => m[1] ?? '',
        );
        if (args.length < Number(match[1])) return;
        buffer = buffer.slice(match[0].length);
        const [command = '', ...rest] = args;
        const name = command.toUpperCase();
        if (name === 'AUTH') {
          authed = rest.at(-1) === password;
          socket.write(authed ? '+OK\r\n' : '-WRONGPASS invalid username-password pair\r\n');
        } else if (!authed) {
          socket.write('-NOAUTH Authentication required.\r\n');
        } else if (name === 'PING') {
          socket.write('+PONG\r\n');
        } else if (name === 'SELECT') {
          socket.write(rest[0] === '99' ? '-ERR DB index is out of range\r\n' : '+OK\r\n');
        } else if (name === 'INFO') {
          const info = '# Server\r\nredis_version:7.4.1\r\nredis_mode:standalone\r\n';
          socket.write(`$${Buffer.byteLength(info)}\r\n${info}\r\n`);
        } else {
          socket.write(`-ERR unknown command '${command}'\r\n`);
        }
      }
    });
  });
}

const servers: Server[] = [];
const sockets = new Set<Socket>();
async function listen(server: Server): Promise<number> {
  servers.push(server);
  // net servers wait for open connections before closing; keep them so cleanup can end them.
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

let open = 0;
let locked = 0;
let notRedis = 0;
let silent = 0;
let closed = 0;

beforeAll(async () => {
  open = await listen(fakeRedis());
  locked = await listen(fakeRedis('s3cret-pw'));
  notRedis = await listen(createServer((socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')));
  silent = await listen(createServer(() => {}));
  const gone = createServer();
  closed = await listen(gone);
  await new Promise((resolve) => gone.close(resolve));
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  for (const server of servers) await new Promise((resolve) => server.close(() => resolve(null)));
});

describe('probeRedis', () => {
  it('pings and reads the version', async () => {
    const result = await probeRedis(`redis://127.0.0.1:${open}`);
    expect(result).toMatchObject({
      ok: true,
      target: `127.0.0.1:${open}`,
      detail: 'PONG',
      version: '7.4.1',
    });
    expect(result.timings.ping).toBeGreaterThanOrEqual(0);
  });

  it('signs in and selects a database from the URL', async () => {
    expect((await probeRedis(`redis://:s3cret-pw@127.0.0.1:${locked}/2`)).ok).toBe(true);
    expect((await probeRedis(`redis://default:s3cret-pw@127.0.0.1:${locked}`)).ok).toBe(true);
  });

  it('explains refused credentials and missing ones, without the password', async () => {
    const wrong = await probeRedis(`redis://:wrong-pw@127.0.0.1:${locked}`);
    expect(wrong.error).toBe(`Redis at 127.0.0.1:${locked} refused the credentials: WRONGPASS.`);
    expect(JSON.stringify(wrong)).not.toContain('wrong-pw');
    const none = await probeRedis(`redis://127.0.0.1:${locked}`);
    expect(none.error).toBe(
      `Redis at 127.0.0.1:${locked} needs a password; put it in the connection URL.`,
    );
    // Found against a real Redis 7: SELECT is refused with NOAUTH too, before PING is sent.
    const noneWithDatabase = await probeRedis(`redis://127.0.0.1:${locked}/2`);
    expect(noneWithDatabase.error).toBe(
      `Redis at 127.0.0.1:${locked} needs a password; put it in the connection URL.`,
    );
  });

  it('explains a missing database, a server that is not Redis, silence and nothing listening', async () => {
    expect((await probeRedis(`redis://127.0.0.1:${open}/99`)).error).toBe(
      `Redis at 127.0.0.1:${open} has no database 99.`,
    );
    expect((await probeRedis(`redis://127.0.0.1:${notRedis}`)).error).toBe(
      `127.0.0.1:${notRedis} answered, but not like Redis.`,
    );
    expect((await probeRedis(`redis://127.0.0.1:${silent}`, { timeoutMs: 100 })).error).toBe(
      `No answer from 127.0.0.1:${silent} within 0.1 s.`,
    );
    expect((await probeRedis(`redis://127.0.0.1:${closed}`)).error).toBe(
      `Nothing is listening at 127.0.0.1:${closed}. Is the service running?`,
    );
  });
});

describe('probeRedis timeouts', () => {
  it('says it timed out even when the clock says the time is not up', async () => {
    // Node timers can fire a moment before their delay by the clock, so the probe must not ask it.
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      expect((await probeRedis(`redis://127.0.0.1:${silent}`, { timeoutMs: 50 })).error).toBe(
        `No answer from 127.0.0.1:${silent} within 0.05 s.`,
      );
    } finally {
      now.mockRestore();
    }
  });
});

describe('probeTcp', () => {
  it('connects and times the connection', async () => {
    const result = await probeTcp('127.0.0.1', open);
    expect(result.ok).toBe(true);
    expect(result.timings.connect).toBeGreaterThanOrEqual(0);
  });

  it('refuses names that point at metadata addresses', async () => {
    const lookup: LookupFunction = (_host, _options, callback) =>
      (callback as unknown as (e: null, all: { address: string; family: number }[]) => void)(null, [
        { address: '169.254.169.254', family: 4 },
      ]);
    const result = await probeTcp('friendly.example', open, { lookup });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('friendly.example points at 169.254.169.254');
  });
});

describe('RESP', () => {
  it('encodes commands and parses every reply kind', () => {
    expect(encodeCommand('AUTH', 'pw')).toBe('*2\r\n$4\r\nAUTH\r\n$2\r\npw\r\n');
    expect(parseReply(Buffer.from('+PONG\r\n'))).toEqual({
      reply: { type: 'simple', value: 'PONG' },
      used: 7,
    });
    expect(parseReply(Buffer.from(':42\r\n'))?.reply).toEqual({ type: 'integer', value: 42 });
    expect(parseReply(Buffer.from('$-1\r\n'))?.reply).toEqual({ type: 'bulk', value: null });
    expect(parseReply(Buffer.from('$5\r\nhel'))).toBeUndefined();
    expect(() => parseReply(Buffer.from('HTTP/1.1 400\r\n'))).toThrow('not RESP');
  });
});
