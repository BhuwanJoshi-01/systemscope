import type { Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { type BsonDocument, BsonError, decodeDocument, encodeDocument } from './bson.ts';
import { openSocket, type ProbeOptions, type ProbeResult } from './socket.ts';

/** MongoDB's message for commands and their replies, since 3.6. */
const OP_MSG = 2013;

/** A health check's replies are small: past this, the server is not answering what was asked. */
export const MAX_REPLY_BYTES = 1024 * 1024;

/** A command as an OP_MSG: a 16-byte header, no flags, and one body section. */
export function encodeMessage(
  requestId: number,
  command: Readonly<Record<string, string | number | boolean>>,
): Buffer {
  const body = encodeDocument(command);
  const head = Buffer.alloc(21);
  head.writeInt32LE(head.length + body.length, 0);
  head.writeInt32LE(requestId, 4);
  head.writeInt32LE(0, 8);
  head.writeInt32LE(OP_MSG, 12);
  head.writeUInt32LE(0, 16);
  head[20] = 0;
  return Buffer.concat([head, body]);
}

/**
 * Reads one OP_MSG reply from the start of a buffer: its body, and how many bytes it used, or
 * undefined while more bytes are needed. Throws a BsonError for anything else.
 */
export function decodeMessage(buffer: Buffer): { reply: BsonDocument; used: number } | undefined {
  if (buffer.length < 4) return undefined;
  const length = buffer.readInt32LE(0);
  if (length < 21 || length > MAX_REPLY_BYTES) {
    throw new BsonError('The reply is not a MongoDB message of a size a health check gets.');
  }
  if (buffer.length < length) return undefined;
  if (buffer.readInt32LE(12) !== OP_MSG) throw new BsonError('The reply is not an OP_MSG.');
  // With a checksum (flag bit 0), its last four bytes are not part of the sections.
  const end = buffer.readUInt32LE(16) & 1 ? length - 4 : length;
  if (buffer[20] !== 0) throw new BsonError('The reply does not start with its body.');
  const { document } = decodeDocument(buffer.subarray(0, end), 21);
  return { reply: document, used: length };
}

/** A command and its reply, one at a time, on one connection. */
function conversation(socket: Socket) {
  let buffer = Buffer.alloc(0);
  let requestId = 0;
  let waiting: ((reply: BsonDocument | Error) => void) | undefined;
  const settle = (reply: BsonDocument | Error) => {
    const resolve = waiting;
    waiting = undefined;
    resolve?.(reply);
  };
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    try {
      const read = decodeMessage(buffer);
      if (!read) return;
      buffer = buffer.subarray(read.used);
      settle(read.reply);
    } catch (error) {
      settle(error as Error);
    }
  });
  socket.on('close', () => settle(new Error('closed')));
  return (command: Readonly<Record<string, string | number | boolean>>) =>
    new Promise<BsonDocument>((resolve, reject) => {
      waiting = (reply) => (reply instanceof Error ? reject(reply) : resolve(reply));
      requestId += 1;
      socket.write(encodeMessage(requestId, command));
    });
}

/** Server text, kept short and on one line. */
const short = (value: unknown) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 160);

/** What part a server plays, from its hello: "the primary of rs0", "a mongos router". */
export function roleOf(hello: BsonDocument): string {
  const set = typeof hello.setName === 'string' ? short(hello.setName) : undefined;
  if (hello.msg === 'isdbgrid') return 'a mongos router';
  if (hello.isWritablePrimary === true || hello.ismaster === true) {
    return set ? `the primary of ${set}` : 'a standalone server';
  }
  if (hello.secondary === true) return set ? `a secondary of ${set}` : 'a secondary';
  if (hello.arbiterOnly === true) return set ? `an arbiter of ${set}` : 'an arbiter';
  return set ? `a member of ${set} that is not ready` : 'a server that is not ready';
}

/** MongoDB's code for a command it does not know: an older server that has no `hello`. */
const COMMAND_NOT_FOUND = 59;

/**
 * Checks a MongoDB server: says hello (`isMaster` on servers older than 4.4), which any server
 * answers without signing in, and says what part it plays. Then asks its version with
 * `buildInfo`, when it will tell. `mongodb://host:27017`, or with `tls=true` for TLS.
 */
export async function probeMongo(
  host: string,
  port: number,
  options: ProbeOptions & { tls?: boolean } = {},
): Promise<ProbeResult> {
  const target = `${host.includes(':') ? `[${host}]` : host}:${port}`;
  const started = performance.now();
  const fail = (error: string, timings: Record<string, number> = {}): ProbeResult => ({
    ok: false,
    target,
    ms: performance.now() - started,
    timings,
    error,
  });

  let open: Awaited<ReturnType<typeof openSocket>>;
  try {
    open = await openSocket(host, port, options);
  } catch (error) {
    return fail((error as Error).message);
  }
  const { socket, timings } = open;
  const timeoutMs = options.timeoutMs ?? 5_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    socket.destroy();
  }, timeoutMs);
  const ask = conversation(socket);
  try {
    const helloAt = performance.now();
    let hello = await ask({ hello: 1, $db: 'admin' });
    if (hello.ok !== 1 && hello.code === COMMAND_NOT_FOUND) {
      hello = await ask({ isMaster: 1, $db: 'admin' });
    }
    timings.hello = performance.now() - helloAt;
    if (hello.ok !== 1) {
      return fail(`MongoDB at ${target} answered hello with: ${short(hello.errmsg)}.`, timings);
    }
    const build = await ask({ buildInfo: 1, $db: 'admin' }).catch(() => undefined);
    const version =
      build?.ok === 1 && typeof build.version === 'string' && /^[\w.+-]{1,40}$/.test(build.version)
        ? build.version
        : undefined;
    return {
      ok: true,
      target,
      ms: performance.now() - open.started,
      timings,
      detail: roleOf(hello),
      ...(version ? { version } : {}),
    };
  } catch (error) {
    return fail(
      error instanceof BsonError
        ? `${target} answered, but not like MongoDB.`
        : timedOut
          ? `No answer from ${target} within ${timeoutMs / 1000} s.`
          : `${target} closed the connection before answering.`,
      timings,
    );
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
