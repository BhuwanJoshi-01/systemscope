import { connect } from 'node:net';
import { performance } from 'node:perf_hooks';
import { guardedLookup } from '../http/client.ts';
import {
  DEFAULT_PROBE_TIMEOUT_MS,
  explainSocketError,
  type ProbeOptions,
  type ProbeResult,
} from './socket.ts';

/** Where and how to sign in, from a connection URL. */
export interface SqlTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string;
  /** TLS, and whether the certificate must be trusted. */
  tls?: { verify: boolean };
}

/**
 * Reads a connection URL such as `postgres://user:password@host:5432/db?sslmode=require`. A URL
 * without a user name has nothing to sign in with, so it gives undefined.
 */
export function sqlTarget(url: URL, defaultPort: number): SqlTarget | undefined {
  const user = decodeURIComponent(url.username);
  if (!user) return undefined;
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const mode = (
    url.searchParams.get('sslmode') ??
    url.searchParams.get('ssl-mode') ??
    (url.searchParams.get('ssl') === 'true' ? 'require' : '')
  ).toLowerCase();
  const tls = ['require', 'required', 'prefer'].includes(mode)
    ? { verify: false }
    : ['verify-ca', 'verify-full', 'verify_ca', 'verify_identity'].includes(mode)
      ? { verify: true }
      : undefined;
  return {
    host: url.hostname.replace(/^\[(.*)\]$/, '$1'),
    port: Number(url.port || defaultPort),
    user,
    password: decodeURIComponent(url.password),
    ...(database ? { database } : {}),
    ...(tls ? { tls } : {}),
  };
}

/** The address to connect to, checked by the same DNS guard as every other call. */
function resolve(host: string, options: ProbeOptions): Promise<string> {
  return new Promise((done, fail) => {
    guardedLookup(options.lookup)(host, {}, (error, address) => {
      if (error) fail(error);
      // Asked for one address, the lookup answers with one.
      else done(address as string);
    });
  });
}

const seconds = (ms: number) => `${ms / 1000} s`;
const isTimeout = (message: string) => /timeout|timed out/i.test(message);

/** Plain words for what went wrong signing in to Postgres. Never quotes the password. */
export function explainPostgres(
  error: unknown,
  target: string,
  sql: SqlTarget,
  timeoutMs: number,
): string {
  const { code, message = '' } = (error ?? {}) as { code?: string; message?: string };
  switch (code) {
    case '28P01':
      return `Postgres at ${target} refused the password for ${sql.user}.`;
    case '28000':
      return `Postgres at ${target} refused the sign-in: ${message.split('\n')[0]}.`;
    case '3D000':
      return `Postgres at ${target} has no database ${sql.database ?? sql.user}.`;
    case '53300':
      return `Postgres at ${target} has no free connections.`;
    case '57P03':
      return `Postgres at ${target} is starting up or shutting down.`;
  }
  if (/client password must be a string|password must be a non-empty string/i.test(message)) {
    return `Postgres at ${target} needs a password; put it in the connection URL.`;
  }
  if (isTimeout(message)) return `No answer from ${target} within ${seconds(timeoutMs)}.`;
  if (/terminated unexpectedly|Connection terminated/i.test(message)) {
    return `${target} closed the connection before signing in.`;
  }
  if (code && /^E[A-Z]+$/.test(code)) return explainSocketError(error, target);
  return `Postgres at ${target} said: ${message.split('\n')[0]}`;
}

/** Plain words for what went wrong signing in to MySQL or MariaDB. Never quotes the password. */
export function explainMysql(
  error: unknown,
  target: string,
  sql: SqlTarget,
  timeoutMs: number,
): string {
  const { code, message = '' } = (error ?? {}) as { code?: string; message?: string };
  switch (code) {
    case 'ER_ACCESS_DENIED_ERROR':
    case 'ER_NOT_SUPPORTED_AUTH_MODE':
      return `MySQL at ${target} refused the credentials for ${sql.user}.`;
    case 'ER_BAD_DB_ERROR':
      return `MySQL at ${target} has no database ${sql.database ?? ''}.`.replace(' .', '.');
    case 'ER_DBACCESS_DENIED_ERROR':
      return `MySQL at ${target} does not let ${sql.user} use ${sql.database ?? 'that database'}.`;
    case 'ER_CON_COUNT_ERROR':
      return `MySQL at ${target} has no free connections.`;
    case 'ETIMEDOUT':
      return `No answer from ${target} within ${seconds(timeoutMs)}.`;
    case 'PROTOCOL_CONNECTION_LOST':
      return `${target} closed the connection before signing in.`;
    case 'HANDSHAKE_NO_SSL_SUPPORT':
      return `MySQL at ${target} does not offer TLS, but the connection URL asks for it.`;
  }
  if (isTimeout(message)) return `No answer from ${target} within ${seconds(timeoutMs)}.`;
  if (code && /^E[A-Z]+$/.test(code)) return explainSocketError(error, target);
  return `MySQL at ${target} said: ${message.split('\n')[0]}`;
}

/**
 * Signs in to Postgres, asks for its version and signs out. Settings come from the URL only:
 * the password is handed over in a way that stops the driver falling back to PGPASSWORD or
 * ~/.pgpass, and the address is resolved by the DNS guard, so the driver never looks a name up.
 */
export async function probePostgres(
  sql: SqlTarget,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const target = `${sql.host}:${sql.port}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const started = performance.now();
  const timings: Record<string, number> = {};
  const fail = (error: string): ProbeResult => ({
    ok: false,
    target,
    ms: performance.now() - started,
    timings,
    error,
  });
  let address: string;
  try {
    address = await resolve(sql.host, options);
    timings.dns = performance.now() - started;
  } catch (error) {
    return fail(explainSocketError(error, target));
  }

  const { default: pg } = await import('pg');
  const client = new pg.Client({
    host: address,
    port: sql.port,
    user: sql.user,
    password: async () => sql.password,
    database: sql.database ?? sql.user,
    ssl: sql.tls ? { servername: sql.host, rejectUnauthorized: sql.tls.verify } : false,
    application_name: 'systemscope',
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
  });
  // Errors after a failed query or a dropped connection must not reach the process.
  client.on('error', () => {});
  try {
    const signInAt = performance.now();
    await client.connect();
    timings.signIn = performance.now() - signInAt;
    const queryAt = performance.now();
    const result = await client.query<{ server_version?: string }>('SHOW server_version');
    timings.query = performance.now() - queryAt;
    const version = String(result.rows[0]?.server_version ?? '').split(' ')[0];
    return {
      ok: true,
      target,
      ms: performance.now() - started,
      timings,
      detail: `signed in as ${sql.user}`,
      ...(version ? { version } : {}),
    };
  } catch (error) {
    return fail(explainPostgres(error, target, sql, timeoutMs));
  } finally {
    await client.end().catch(() => {});
  }
}

/** MySQL's own versions as they are, MariaDB's without the build suffix: 11.8.6-MariaDB. */
export function mysqlVersion(raw: string): string {
  const match = /^(\d+(?:\.\d+)*)(-MariaDB)?/i.exec(raw.trim());
  return match ? `${match[1]}${match[2] ? '-MariaDB' : ''}` : raw.trim();
}

/** Signs in to MySQL or MariaDB, asks for its version and signs out. */
export async function probeMysql(sql: SqlTarget, options: ProbeOptions = {}): Promise<ProbeResult> {
  const target = `${sql.host}:${sql.port}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const started = performance.now();
  const timings: Record<string, number> = {};
  const fail = (error: string): ProbeResult => ({
    ok: false,
    target,
    ms: performance.now() - started,
    timings,
    error,
  });
  let address: string;
  try {
    address = await resolve(sql.host, options);
    timings.dns = performance.now() - started;
  } catch (error) {
    return fail(explainSocketError(error, target));
  }

  const mysql = await import('mysql2/promise');
  let connection: Awaited<ReturnType<typeof mysql.createConnection>> | undefined;
  try {
    const signInAt = performance.now();
    connection = await mysql.createConnection({
      // The driver names the host for TLS, but connects through this socket to the address the
      // DNS guard checked, so it never looks the name up itself.
      host: sql.host,
      stream: () => connect({ host: address, port: sql.port }),
      port: sql.port,
      user: sql.user,
      password: sql.password,
      ...(sql.database ? { database: sql.database } : {}),
      ...(sql.tls ? { ssl: { rejectUnauthorized: sql.tls.verify } } : {}),
      connectTimeout: timeoutMs,
    });
    connection.on('error', () => {});
    timings.signIn = performance.now() - signInAt;
    const queryAt = performance.now();
    const [rows] = await connection.query({
      sql: 'SELECT VERSION() AS version',
      timeout: timeoutMs,
    });
    timings.query = performance.now() - queryAt;
    const raw = String((rows as { version?: unknown }[])[0]?.version ?? '');
    return {
      ok: true,
      target,
      ms: performance.now() - started,
      timings,
      detail: `signed in as ${sql.user}`,
      ...(raw ? { version: mysqlVersion(raw) } : {}),
    };
  } catch (error) {
    return fail(explainMysql(error, target, sql, timeoutMs));
  } finally {
    await connection?.end().catch(() => {});
  }
}
