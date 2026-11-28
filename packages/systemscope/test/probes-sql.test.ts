import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import {
  type AddressInfo,
  createServer,
  type LookupFunction,
  type Server,
  type Socket,
} from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  explainMysql,
  explainPostgres,
  mysqlVersion,
  probeMysql,
  probePostgres,
  type SqlTarget,
  sqlTarget,
} from '../src/probes/sql.ts';

/** What the fake Postgres heard: the startup parameters and the password. */
interface Heard {
  params: Record<string, string>;
  password?: string;
}

const sockets = new Set<Socket>();
const heard: Heard[] = [];
let postgres: Server;
let silent: Server;
let pgPort = 0;
let silentPort = 0;
let dir = '';

/**
 * Just enough of the Postgres protocol to see what a client sends: it reads the startup
 * message, asks for a cleartext password, reads it, and refuses it.
 */
function fakePostgres(): Server {
  return createServer((socket) => {
    let buffer = Buffer.alloc(0);
    const record: Heard = { params: {} };
    let stage: 'startup' | 'password' | 'done' = 'startup';
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'startup' && buffer.length >= 8) {
        const length = buffer.readInt32BE(0);
        if (buffer.length < length) return;
        const fields = buffer
          .subarray(8, length - 1)
          .toString('utf8')
          .split('\0');
        for (let i = 0; i + 1 < fields.length; i += 2)
          record.params[fields[i] as string] = fields[i + 1] as string;
        buffer = buffer.subarray(length);
        stage = 'password';
        heard.push(record);
        const ask = Buffer.alloc(9);
        ask.write('R', 0);
        ask.writeInt32BE(8, 1);
        ask.writeInt32BE(3, 5);
        socket.write(ask);
      }
      if (stage === 'password' && buffer.length >= 5 && buffer[0] === 0x70) {
        const length = buffer.readInt32BE(1);
        if (buffer.length < length + 1) return;
        record.password = buffer.subarray(5, length).toString('utf8').replace(/\0$/, '');
        stage = 'done';
        const fields = 'SFATAL\0C28P01\0Mpassword authentication failed\0\0';
        const error = Buffer.alloc(5 + Buffer.byteLength(fields));
        error.write('E', 0);
        error.writeInt32BE(4 + Buffer.byteLength(fields), 1);
        error.write(fields, 5);
        socket.end(error);
      }
    });
  });
}

beforeAll(async () => {
  postgres = fakePostgres();
  silent = createServer(() => {});
  for (const server of [postgres, silent]) {
    server.on('connection', (socket: Socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }
  pgPort = (postgres.address() as AddressInfo).port;
  silentPort = (silent.address() as AddressInfo).port;
  dir = await mkdtemp(join(tmpdir(), 'ss-sql-'));
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  for (const server of [postgres, silent]) await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** A lookup that knows one made-up name, so a probe can only reach it through the DNS guard. */
const fakeDns =
  (address: string): LookupFunction =>
  (_host, _options, callback) =>
    (callback as unknown as (e: null, all: { address: string; family: number }[]) => void)(null, [
      { address, family: 4 },
    ]);

const target = (port: number, extra: Partial<SqlTarget> = {}): SqlTarget => ({
  host: 'db.internal.example',
  port,
  user: 'shop',
  password: '',
  ...extra,
});

describe('probePostgres', () => {
  it('signs in with the URL only, never with PG variables or a password file', async () => {
    const passfile = join(dir, 'pgpass');
    await writeFile(passfile, '*:*:*:*:from-pgpass\n');
    await chmod(passfile, 0o600);
    vi.stubEnv('PGUSER', 'env-user');
    vi.stubEnv('PGDATABASE', 'env-db');
    vi.stubEnv('PGPASSWORD', 'from-env');
    vi.stubEnv('PGPASSFILE', passfile);
    heard.length = 0;

    const withPassword = await probePostgres(
      target(pgPort, { password: 's3cret', database: 'orders' }),
      {
        lookup: fakeDns('127.0.0.1'),
        timeoutMs: 2_000,
      },
    );
    expect(withPassword).toMatchObject({
      ok: false,
      target: `db.internal.example:${pgPort}`,
      error: `Postgres at db.internal.example:${pgPort} refused the password for shop.`,
    });
    const withoutPassword = await probePostgres(target(pgPort), {
      lookup: fakeDns('127.0.0.1'),
      timeoutMs: 2_000,
    });
    expect(withoutPassword.ok).toBe(false);

    expect(heard.map((h) => [h.params.user, h.params.database, h.password])).toEqual([
      ['shop', 'orders', 's3cret'],
      ['shop', 'shop', ''],
    ]);
    expect(heard[0]?.params.application_name).toBe('systemscope');
    vi.unstubAllEnvs();
  });

  it('refuses names that point at cloud metadata, without connecting', async () => {
    heard.length = 0;
    const result = await probePostgres(target(pgPort), { lookup: fakeDns('169.254.169.254') });
    expect(result.error).toContain('points at 169.254.169.254');
    expect(heard).toEqual([]);
  });

  it('explains silence and nothing listening', async () => {
    expect(
      (await probePostgres(target(silentPort), { lookup: fakeDns('127.0.0.1'), timeoutMs: 300 }))
        .error,
    ).toBe(`No answer from db.internal.example:${silentPort} within 0.3 s.`);
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    expect((await probePostgres(target(port, { host: '127.0.0.1' }))).error).toBe(
      `Nothing is listening at 127.0.0.1:${port}. Is the service running?`,
    );
  });
});

describe('probeMysql', () => {
  it('connects through the DNS guard only, and explains silence', async () => {
    const result = await probeMysql(target(silentPort), {
      lookup: fakeDns('127.0.0.1'),
      timeoutMs: 300,
    });
    expect(result).toMatchObject({
      ok: false,
      error: `No answer from db.internal.example:${silentPort} within 0.3 s.`,
    });
  });

  it('refuses names that point at cloud metadata', async () => {
    const result = await probeMysql(target(silentPort), { lookup: fakeDns('169.254.169.254') });
    expect(result.error).toContain('points at 169.254.169.254');
  });
});

describe('connection URLs', () => {
  it('reads who to sign in as, where, and with what TLS', () => {
    expect(
      sqlTarget(new URL('postgres://sh%40p:p%2Fw@db:6543/orders?sslmode=verify-full'), 5432),
    ).toEqual({
      host: 'db',
      port: 6543,
      user: 'sh@p',
      password: 'p/w',
      database: 'orders',
      tls: { verify: true },
    });
    expect(sqlTarget(new URL('mysql://root@[::1]/'), 3306)).toEqual({
      host: '::1',
      port: 3306,
      user: 'root',
      password: '',
    });
    expect(sqlTarget(new URL('postgresql://u:p@db/x?sslmode=require'), 5432)?.tls).toEqual({
      verify: false,
    });
    expect(sqlTarget(new URL('mysql://u:p@db/x?ssl=true'), 3306)?.tls).toEqual({ verify: false });
    expect(sqlTarget(new URL('postgres://db:5432/x'), 5432)).toBeUndefined();
  });

  it('shortens MariaDB versions and leaves MySQL ones alone', () => {
    expect(mysqlVersion('11.8.6-MariaDB-ubu2404')).toBe('11.8.6-MariaDB');
    expect(mysqlVersion('8.4.3')).toBe('8.4.3');
    expect(mysqlVersion('weird')).toBe('weird');
  });
});

describe('sign-in problems in plain words', () => {
  const sql = target(5432, { database: 'orders' });
  it.each([
    [{ code: '28P01' }, 'Postgres at db:5432 refused the password for shop.'],
    [{ code: '3D000' }, 'Postgres at db:5432 has no database orders.'],
    [{ code: '53300' }, 'Postgres at db:5432 has no free connections.'],
    [
      { message: 'SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string' },
      'Postgres at db:5432 needs a password; put it in the connection URL.',
    ],
    [
      { message: 'Connection terminated due to connection timeout' },
      'No answer from db:5432 within 5 s.',
    ],
    [{ code: 'ECONNREFUSED' }, 'Nothing is listening at db:5432. Is the service running?'],
  ])('postgres %j', (error, message) => {
    expect(explainPostgres(error, 'db:5432', sql, 5_000)).toBe(message);
  });

  it.each([
    [{ code: 'ER_ACCESS_DENIED_ERROR' }, 'MySQL at db:3306 refused the credentials for shop.'],
    [{ code: 'ER_BAD_DB_ERROR' }, 'MySQL at db:3306 has no database orders.'],
    [{ code: 'ER_DBACCESS_DENIED_ERROR' }, 'MySQL at db:3306 does not let shop use orders.'],
    [{ code: 'ETIMEDOUT' }, 'No answer from db:3306 within 5 s.'],
    [{ code: 'PROTOCOL_CONNECTION_LOST' }, 'db:3306 closed the connection before signing in.'],
  ])('mysql %j', (error, message) => {
    expect(explainMysql(error, 'db:3306', sql, 5_000)).toBe(message);
  });
});
