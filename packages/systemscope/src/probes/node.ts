import {
  defaultProbe,
  type Environment,
  type GraphNode,
  hasPlaceholders,
  type ProbeKind,
} from '@systemscope/spec';
import { HostAllowlist } from '../guards/hosts.ts';
import type { SendOptions } from '../http/client.ts';
import { probeGrpc } from './grpc.ts';
import { probeMongo } from './mongo.ts';
import { probeRedis } from './redis.ts';
import { type ProbeOptions, type ProbeResult, probeTcp } from './socket.ts';
import { probeMysql, probePostgres, sqlTarget } from './sql.ts';
import { probeHttp, probeWebSocket } from './web.ts';

/** What happened when one node was checked. */
export type NodeProbe =
  | { node: string; kind: ProbeKind; result: ProbeResult; note?: string }
  | { node: string; skipped: string };

export interface NodeProbeDeps {
  /** Hosts the environment may reach. */
  allowlist: HostAllowlist;
  /** Fills in placeholders in a connection string (they often hold a password). */
  resolve: (template: string) => Promise<string>;
  options?: ProbeOptions;
  sendOptions?: SendOptions;
}

const DEFAULT_PORTS: Record<string, number> = {
  'postgres:': 5432,
  'postgresql:': 5432,
  'mysql:': 3306,
  'mariadb:': 3306,
  'mongodb:': 27017,
  'redis:': 6379,
  'rediss:': 6379,
  'http:': 80,
  'https:': 443,
};

/**
 * Checks one node in one environment with the probe its kind and tech call for. The address
 * comes from the environment: `urls` for HTTP and WebSocket, `connections` (or `urls`) for the
 * rest. Nodes that cannot or should not be checked are skipped, with the reason.
 */
export async function probeNode(
  node: GraphNode,
  environment: Environment,
  deps: NodeProbeDeps,
): Promise<NodeProbe> {
  const kind = defaultProbe({ kind: node.kind, tech: node.node.tech, health: node.node.health });
  if (!kind) {
    return {
      node: node.id,
      skipped: node.node.health?.skip
        ? 'Health checks are turned off for it.'
        : `${/^[aeiou]/.test(node.kind) ? 'An' : 'A'} ${node.kind} is not checked.`,
    };
  }
  const url = environment.urls?.[node.id];
  const connection = environment.connections?.[node.id];

  if (kind === 'http' || kind === 'websocket') {
    if (!url) return { node: node.id, skipped: 'It has no URL in this environment.' };
    const base = (await deps.resolve(url)).replace(/\/+$/, '');
    const path = node.node.health?.path ?? '/';
    const result =
      kind === 'http'
        ? await probeHttp(`${base}${path}`, deps.allowlist, {
            ...deps.options,
            ...(node.node.health?.expectStatus !== undefined
              ? { expect: node.node.health.expectStatus }
              : {}),
            ...(deps.sendOptions ? { sendOptions: deps.sendOptions } : {}),
          })
        : await probeWebSocket(`${base}${path}`, deps.allowlist, deps.options);
    return { node: node.id, kind, result };
  }

  if (kind === 'grpc') {
    const address = url ?? connection;
    if (!address) return { node: node.id, skipped: 'It has no URL in this environment.' };
    let resolvedUrl: string;
    try {
      resolvedUrl = await deps.resolve(address);
    } catch (error) {
      return {
        node: node.id,
        skipped: `Its URL could not be filled in: ${(error as Error).message}`,
      };
    }
    return {
      node: node.id,
      kind,
      result: await probeGrpc(resolvedUrl, deps.allowlist, deps.options),
    };
  }

  const address = connection ?? url;
  if (!address) return { node: node.id, skipped: 'It has no connection in this environment.' };
  let resolved: string;
  try {
    resolved = await deps.resolve(address);
  } catch (error) {
    return {
      node: node.id,
      skipped: `Its connection could not be filled in: ${(error as Error).message}`,
    };
  }
  // MongoDB can name its servers elsewhere: in DNS (mongodb+srv://) or as a list. Those names
  // are not the environment's own, so they are not followed: one server's address is checked.
  if (kind === 'mongodb' && /^mongodb\+srv:/i.test(resolved)) {
    return {
      node: node.id,
      skipped:
        'A mongodb+srv:// address finds its servers through DNS; give one of them, such as mongodb://db1:27017, to check it.',
    };
  }
  if (kind === 'mongodb' && /^mongodb:\/\/(?:[^@/]*@)?[^/?]*,/i.test(resolved)) {
    return {
      node: node.id,
      skipped:
        'Its connection lists several servers; give one of them, such as mongodb://db1:27017, to check it.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(resolved);
  } catch {
    return { node: node.id, skipped: 'Its connection is not a URL such as redis://host:6379.' };
  }
  // The environment's own connection is one of its hosts, even when a secret hides it.
  const allowlist = hasPlaceholders(address)
    ? new HostAllowlist([...deps.allowlist.list(), resolved])
    : deps.allowlist;
  const verdict = allowlist.check(resolved);
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  const port = Number(parsed.port || DEFAULT_PORTS[parsed.protocol] || 0);
  if (!verdict.ok) {
    return {
      node: node.id,
      kind,
      result: {
        ok: false,
        target: `${parsed.hostname}:${port}`,
        ms: 0,
        timings: {},
        error: verdict.message,
      },
    };
  }
  if (kind === 'redis')
    return { node: node.id, kind, result: await probeRedis(resolved, deps.options) };
  if (kind === 'mongodb' && parsed.protocol === 'mongodb:') {
    const tls = (
      parsed.searchParams.get('tls') ??
      parsed.searchParams.get('ssl') ??
      ''
    ).toLowerCase();
    return {
      node: node.id,
      kind,
      result: await probeMongo(host, port, { ...deps.options, tls: tls === 'true' || tls === '1' }),
    };
  }
  // Databases are signed in to when the connection says how; otherwise a connection says it is up.
  const sql = SQL_SCHEMES[kind]?.includes(parsed.protocol) ? sqlTarget(parsed, port) : undefined;
  if (sql && kind === 'postgres') {
    return { node: node.id, kind, result: await probePostgres(sql, deps.options) };
  }
  if (sql && kind === 'mysql') {
    return { node: node.id, kind, result: await probeMysql(sql, deps.options) };
  }
  const result = await probeTcp(host, port, deps.options);
  if (kind === 'tcp') return { node: node.id, kind, result };
  const scheme = SQL_SCHEMES[kind]?.[0];
  return {
    node: node.id,
    kind,
    result,
    note: scheme
      ? `Checked with a TCP connection; a ${scheme}// connection with a user name and password gives a sign-in check.`
      : kind === 'mongodb'
        ? 'Checked with a TCP connection; a mongodb://host:27017 connection gives a hello check.'
        : `Checked with a TCP connection; a ${kind} sign-in check is not available yet.`,
  };
}

/** Connection schemes each database's sign-in check understands, the usual one first. */
const SQL_SCHEMES: Partial<Record<string, readonly string[]>> = {
  postgres: ['postgres:', 'postgresql:'],
  mysql: ['mysql:', 'mariadb:'],
};
