import { type AddressInfo, connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  answer,
  createDemoDatabase,
  createDemoRedis,
  parseCommand,
  type StandIn,
} from '../src/demo/stand-ins.ts';
import { encodeCommand, probeRedis } from '../src/probes/redis.ts';

let redis: StandIn;
let port = 0;

beforeAll(async () => {
  redis = createDemoRedis();
  await new Promise<void>((resolve) => redis.server.listen(0, '127.0.0.1', resolve));
  port = (redis.server.address() as AddressInfo).port;
});
afterAll(() => redis.close());

/** Sends raw bytes and collects what comes back until the server hangs up or goes quiet. */
function exchange(data: string | Buffer, quietMs = 150): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    let text = '';
    let timer: NodeJS.Timeout | undefined;
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(text);
    };
    socket.on('data', (chunk) => {
      text += chunk.toString();
      clearTimeout(timer);
      timer = setTimeout(done, quietMs);
    });
    socket.on('close', done);
    socket.on('error', done);
    socket.write(data);
    timer = setTimeout(done, quietMs);
  });
}

describe('the Redis stand-in', () => {
  it('passes a health check, with or without a password and database', async () => {
    expect(await probeRedis(`redis://127.0.0.1:${port}`)).toMatchObject({
      ok: true,
      detail: 'PONG',
    });
    expect((await probeRedis(`redis://:pw@127.0.0.1:${port}/2`)).ok).toBe(true);
  });

  it('answers commands split across packets and several in one packet', async () => {
    const both = encodeCommand('PING') + encodeCommand('PING', 'hi');
    expect(await exchange(both)).toBe('+PONG\r\n$2\r\nhi\r\n');
  });

  it('refuses what it does not know, and hangs up on garbage or floods', async () => {
    expect(await exchange(encodeCommand('SET', 'k', 'v'))).toBe(
      '-ERR the demo stand-in only answers PING, INFO, AUTH, SELECT and QUIT\r\n',
    );
    expect(await exchange('GET / HTTP/1.1\r\n\r\n')).toBe('-ERR Protocol error\r\n');
    expect(await exchange(Buffer.alloc(70 * 1024, 0x2a))).toBe('');
  });

  it('says goodbye to QUIT', async () => {
    expect(await exchange(encodeCommand('QUIT'))).toBe('+OK\r\n');
  });
});

describe('RESP commands', () => {
  it('reads whole commands and waits for the rest of partial ones', () => {
    const command = Buffer.from(encodeCommand('SELECT', '2'));
    expect(parseCommand(command)).toEqual({ args: ['SELECT', '2'], used: command.length });
    expect(parseCommand(command.subarray(0, command.length - 3))).toBeUndefined();
    expect(parseCommand(Buffer.from('*1\r\n'))).toBeUndefined();
  });

  it('throws on data that is not a command', () => {
    expect(() => parseCommand(Buffer.from('+OK\r\n'))).toThrow('not a RESP command');
    expect(() => parseCommand(Buffer.from('*0\r\n'))).toThrow('not a RESP command');
    expect(() => parseCommand(Buffer.from('*1\r\n:1\r\n'))).toThrow('not a RESP command');
  });

  it('answers INFO with a version that says what it is', () => {
    expect(answer(['info', 'server'])).toContain('redis_version:demo stand-in');
  });
});

describe('the database stand-in', () => {
  it('accepts connections and closes them all when it stops', async () => {
    const db = createDemoDatabase();
    await new Promise<void>((resolve) => db.server.listen(0, '127.0.0.1', resolve));
    const socket = connect((db.server.address() as AddressInfo).port, '127.0.0.1');
    await new Promise((resolve) => socket.on('connect', resolve));
    const closed = new Promise((resolve) => socket.on('close', resolve));
    await db.close();
    await closed;
    expect(db.server.listening).toBe(false);
  });
});
