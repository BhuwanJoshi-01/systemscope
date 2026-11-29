import type { AddressInfo } from 'node:net';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { BsonError } from '../src/probes/bson.ts';
import {
  decodeMessage,
  encodeMessage,
  MAX_REPLY_BYTES,
  probeMongo,
  roleOf,
} from '../src/probes/mongo.ts';

type Reply = Record<string, string | number | boolean>;

const servers: Server[] = [];
/** Connections the stand-ins took: ended when each test ends, so no server waits on them. */
const connections = new Set<Socket>();
afterEach(async () => {
  for (const socket of connections) socket.destroy();
  connections.clear();
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => server.close(resolve));
  }
});

/**
 * A stand-in MongoDB: reads each OP_MSG command and answers what `answer` says for it. `raw`
 * sends bytes instead, for servers that are not MongoDB at all.
 */
async function mongo(
  answer: (command: string) => Reply | undefined,
  raw?: (socket: Socket) => void,
): Promise<number> {
  const server = createServer((socket) => {
    connections.add(socket);
    if (raw) return raw(socket);
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const read = decodeMessage(buffer);
        if (!read) return;
        buffer = buffer.subarray(read.used);
        const reply = answer(Object.keys(read.reply)[0] ?? '');
        if (reply) socket.write(encodeMessage(1, reply));
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

describe('OP_MSG framing', () => {
  it('writes a command as one body section, and reads a reply back', () => {
    const message = encodeMessage(7, { hello: 1, $db: 'admin' });
    expect(message.readInt32LE(0)).toBe(message.length);
    expect(message.readInt32LE(4)).toBe(7);
    expect(message.readInt32LE(12)).toBe(2013);
    expect(decodeMessage(message)).toEqual({
      reply: { hello: 1, $db: 'admin' },
      used: message.length,
    });
    // Not all there yet: more bytes are needed.
    expect(decodeMessage(message.subarray(0, 10))).toBeUndefined();
  });

  it('reads a reply that carries a checksum', () => {
    const plain = encodeMessage(1, { ok: 1 });
    const summed = Buffer.concat([plain, Buffer.alloc(4, 0xee)]);
    summed.writeInt32LE(summed.length, 0);
    summed.writeUInt32LE(1, 16);
    expect(decodeMessage(summed)?.reply).toEqual({ ok: 1 });
  });

  it('refuses what is not a reply a health check gets', () => {
    const big = Buffer.alloc(21);
    big.writeInt32LE(MAX_REPLY_BYTES + 1, 0);
    expect(() => decodeMessage(big)).toThrow(BsonError);
    const other = encodeMessage(1, { ok: 1 });
    other.writeInt32LE(1, 12);
    expect(() => decodeMessage(other)).toThrow('not an OP_MSG');
  });
});

describe('what part a server plays', () => {
  it('is said in plain words', () => {
    expect(roleOf({ isWritablePrimary: true, setName: 'rs0' })).toBe('the primary of rs0');
    expect(roleOf({ isWritablePrimary: true })).toBe('a standalone server');
    expect(roleOf({ ismaster: true })).toBe('a standalone server');
    expect(roleOf({ secondary: true, setName: 'rs0' })).toBe('a secondary of rs0');
    expect(roleOf({ arbiterOnly: true, setName: 'rs0' })).toBe('an arbiter of rs0');
    expect(roleOf({ msg: 'isdbgrid', isWritablePrimary: true })).toBe('a mongos router');
    expect(roleOf({})).toBe('a server that is not ready');
  });
});

describe('probeMongo', () => {
  it('says hello, and tells the part it plays and its version', async () => {
    const port = await mongo((command): Reply | undefined =>
      command === 'hello'
        ? { isWritablePrimary: true, setName: 'rs0', maxWireVersion: 21, ok: 1 }
        : command === 'buildInfo'
          ? { version: '7.0.4', ok: 1 }
          : undefined,
    );
    const result = await probeMongo('127.0.0.1', port);
    expect(result).toMatchObject({
      ok: true,
      target: `127.0.0.1:${port}`,
      detail: 'the primary of rs0',
      version: '7.0.4',
    });
    expect(result.timings.hello).toBeGreaterThan(0);
  });

  it('asks an older server isMaster instead', async () => {
    const asked: string[] = [];
    const port = await mongo((command): Reply | undefined => {
      asked.push(command);
      if (command === 'hello') return { ok: 0, errmsg: "no such command: 'hello'", code: 59 };
      if (command === 'isMaster') return { ismaster: true, ok: 1 };
      return { version: '4.2.1', ok: 1 };
    });
    expect(await probeMongo('127.0.0.1', port)).toMatchObject({
      ok: true,
      detail: 'a standalone server',
      version: '4.2.1',
    });
    expect(asked).toEqual(['hello', 'isMaster', 'buildInfo']);
  });

  it('is up without a version when the server will not tell it', async () => {
    const port = await mongo((command): Reply | undefined =>
      command === 'hello'
        ? { secondary: true, setName: 'rs0', ok: 1 }
        : { ok: 0, errmsg: 'command buildInfo requires authentication', code: 13 },
    );
    const result = await probeMongo('127.0.0.1', port);
    expect(result).toMatchObject({ ok: true, detail: 'a secondary of rs0' });
    expect(result.version).toBeUndefined();
  });

  it('says plainly when something else answers, or nothing does', async () => {
    const web = await mongo(
      () => undefined,
      (socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'),
    );
    expect(await probeMongo('127.0.0.1', web)).toMatchObject({
      ok: false,
      error: `127.0.0.1:${web} answered, but not like MongoDB.`,
    });
    const silent = await mongo(() => undefined);
    expect(await probeMongo('127.0.0.1', silent, { timeoutMs: 300 })).toMatchObject({
      ok: false,
      error: `No answer from 127.0.0.1:${silent} within 0.3 s.`,
    });
    const closed = await mongo(() => undefined);
    servers.pop()?.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await probeMongo('127.0.0.1', closed)).error).toBe(
      `Nothing is listening at 127.0.0.1:${closed}. Is the service running?`,
    );
  });
});
