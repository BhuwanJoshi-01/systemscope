import type { Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { openSocket, type ProbeOptions, type ProbeResult } from './socket.ts';

/** One RESP reply: a simple string, an error, an integer or a bulk string. */
export type RespReply =
  | { type: 'simple'; value: string }
  | { type: 'error'; value: string }
  | { type: 'integer'; value: number }
  | { type: 'bulk'; value: string | null };

/** Encodes a command as a RESP array of bulk strings. */
export function encodeCommand(...args: string[]): string {
  return `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`;
}

/**
 * Reads one reply from the start of a buffer. Returns the reply and how many bytes it used, or
 * undefined when more bytes are needed. Throws when the data is not RESP at all.
 */
export function parseReply(buffer: Buffer): { reply: RespReply; used: number } | undefined {
  const end = buffer.indexOf('\r\n');
  if (end === -1) return undefined;
  const kind = String.fromCharCode(buffer[0] ?? 0);
  const line = buffer.subarray(1, end).toString('utf8');
  switch (kind) {
    case '+':
      return { reply: { type: 'simple', value: line }, used: end + 2 };
    case '-':
      return { reply: { type: 'error', value: line }, used: end + 2 };
    case ':':
      return { reply: { type: 'integer', value: Number(line) }, used: end + 2 };
    case '$': {
      const length = Number(line);
      if (length === -1) return { reply: { type: 'bulk', value: null }, used: end + 2 };
      if (!Number.isInteger(length) || length < 0) throw new Error('not RESP');
      if (buffer.length < end + 2 + length + 2) return undefined;
      return {
        reply: { type: 'bulk', value: buffer.subarray(end + 2, end + 2 + length).toString('utf8') },
        used: end + 2 + length + 2,
      };
    }
    default:
      throw new Error('not RESP');
  }
}

/** A minimal RESP conversation: send a command, wait for its reply. */
function conversation(socket: Socket) {
  let buffer = Buffer.alloc(0);
  const waiting: ((reply: RespReply | Error) => void)[] = [];
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      let parsed: ReturnType<typeof parseReply>;
      try {
        parsed = parseReply(buffer);
      } catch (error) {
        waiting.shift()?.(error as Error);
        return;
      }
      if (!parsed) return;
      buffer = buffer.subarray(parsed.used);
      waiting.shift()?.(parsed.reply);
    }
  });
  socket.on('close', () => {
    for (const resolve of waiting.splice(0)) resolve(new Error('closed'));
  });
  return (...args: string[]) =>
    new Promise<RespReply>((resolve, reject) => {
      waiting.push((reply) => (reply instanceof Error ? reject(reply) : resolve(reply)));
      socket.write(encodeCommand(...args));
    });
}

/**
 * Checks a Redis (or Valkey) server: signs in with the URL's credentials, selects its database,
 * sends PING and reads the version. `redis://user:password@host:6379/2`, or `rediss://` for TLS.
 */
export async function probeRedis(url: string, options: ProbeOptions = {}): Promise<ProbeResult> {
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  const port = Number(parsed.port || 6379);
  const target = `${parsed.hostname}:${port}`;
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
    open = await openSocket(host, port, { ...options, tls: parsed.protocol === 'rediss:' });
  } catch (error) {
    return fail((error as Error).message);
  }
  const { socket, timings } = open;
  const timeoutMs = options.timeoutMs ?? 5_000;
  // Remembered, not worked out from the clock: timers may fire a moment before timeoutMs.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    socket.destroy();
  }, timeoutMs);
  const send = conversation(socket);
  try {
    const password = decodeURIComponent(parsed.password);
    const user = decodeURIComponent(parsed.username);
    if (password) {
      const auth = await send(...(user ? ['AUTH', user, password] : ['AUTH', password]));
      if (auth.type === 'error')
        return fail(
          `Redis at ${target} refused the credentials: ${auth.value.split(' ')[0]}.`,
          timings,
        );
    }
    // Any command, not only PING, is refused with NOAUTH until the client signs in.
    const needsPassword = `Redis at ${target} needs a password; put it in the connection URL.`;
    const db = parsed.pathname.replace(/^\//, '');
    if (db) {
      const select = await send('SELECT', db);
      if (select.type === 'error') {
        return fail(
          /NOAUTH/i.test(select.value)
            ? needsPassword
            : `Redis at ${target} has no database ${db}.`,
          timings,
        );
      }
    }
    const pingAt = performance.now();
    const ping = await send('PING');
    timings.ping = performance.now() - pingAt;
    if (ping.type === 'error') {
      return fail(
        /NOAUTH/i.test(ping.value) ? needsPassword : `Redis at ${target} answered ${ping.value}.`,
        timings,
      );
    }
    const info = await send('INFO', 'server');
    const text = info.type === 'bulk' ? (info.value ?? '') : '';
    const version = /(?:^|\n)(?:redis|valkey)_version:([^\r\n]+)/.exec(text)?.[1];
    return {
      ok: true,
      target,
      ms: performance.now() - open.started,
      timings,
      detail: ping.value === 'PONG' ? 'PONG' : String(ping.value),
      ...(version ? { version } : {}),
    };
  } catch (error) {
    const message = (error as Error).message;
    return fail(
      message === 'not RESP'
        ? `${target} answered, but not like Redis.`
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
