import { createServer, type Server, type Socket } from 'node:net';
import { parseReply } from '../probes/redis.ts';

/** The most a stand-in buffers from one client before it hangs up. */
const MAX_BUFFER = 64 * 1024;

/** A server that remembers its connections, so closing it never waits on a client. */
export interface StandIn {
  server: Server;
  /** Closes every connection, then the server. */
  close(): Promise<void>;
}

function standIn(onConnection: (socket: Socket) => void): StandIn {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    // A client that goes quiet is let go, so stand-ins never pile up connections.
    socket.setTimeout(30_000, () => socket.destroy());
    onConnection(socket);
  });
  return {
    server,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        if (!server.listening) return resolve();
        server.close(() => resolve());
      }),
  };
}

/**
 * Reads one command, a RESP array of bulk strings, from the start of a buffer. Returns its
 * words and how many bytes it used, or undefined while more bytes are needed. Throws when the
 * data is not a RESP command.
 */
export function parseCommand(buffer: Buffer): { args: string[]; used: number } | undefined {
  const end = buffer.indexOf('\r\n');
  if (end === -1) return undefined;
  const count = Number(buffer.subarray(1, end).toString('latin1'));
  if (buffer[0] !== 0x2a || !Number.isInteger(count) || count < 1 || count > 64) {
    throw new Error('not a RESP command');
  }
  let used = end + 2;
  const args: string[] = [];
  for (let i = 0; i < count; i++) {
    const item = parseReply(buffer.subarray(used));
    if (!item) return undefined;
    if (item.reply.type !== 'bulk' || item.reply.value === null) {
      throw new Error('not a RESP command');
    }
    args.push(item.reply.value);
    used += item.used;
  }
  return { args, used };
}

const bulk = (text: string) => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;

/** What the Redis stand-in says to one command. */
export function answer(args: readonly string[]): string {
  switch (args[0]?.toUpperCase()) {
    case 'PING':
      return args[1] === undefined ? '+PONG\r\n' : bulk(args[1]);
    case 'AUTH':
    case 'SELECT':
    case 'QUIT':
      return '+OK\r\n';
    case 'INFO':
      return bulk('# Server\r\nredis_version:demo stand-in\r\nredis_mode:standalone\r\n');
    default:
      return '-ERR the demo stand-in only answers PING, INFO, AUTH, SELECT and QUIT\r\n';
  }
}

/**
 * A stand-in for Demo Shop's Redis: it answers what health checks ask (PING, INFO, AUTH and
 * SELECT) and nothing else. It stores nothing.
 */
export function createDemoRedis(): StandIn {
  return standIn((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_BUFFER) {
        socket.destroy();
        return;
      }
      for (;;) {
        let command: ReturnType<typeof parseCommand>;
        try {
          command = parseCommand(buffer);
        } catch {
          socket.end('-ERR Protocol error\r\n');
          return;
        }
        if (!command) return;
        buffer = buffer.subarray(command.used);
        socket.write(answer(command.args));
        if (command.args[0]?.toUpperCase() === 'QUIT') {
          socket.end();
          return;
        }
      }
    });
  });
}

/** A stand-in for Demo Shop's database: it accepts connections, which is all a TCP check asks. */
export function createDemoDatabase(): StandIn {
  return standIn((socket) => {
    socket.resume();
  });
}
