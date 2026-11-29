import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Cloud metadata and link-local addresses. They hand out credentials to whoever asks from
 * inside a cloud machine, so SystemScope never calls them, even when a manifest names them.
 */
const BLOCKED = new BlockList();
BLOCKED.addSubnet('169.254.0.0', 16, 'ipv4'); // link-local: AWS, GCP, Azure and other metadata
BLOCKED.addAddress('100.100.100.200', 'ipv4'); // Alibaba Cloud metadata
BLOCKED.addSubnet('fe80::', 10, 'ipv6'); // IPv6 link-local
BLOCKED.addAddress('fd00:ec2::254', 'ipv6'); // AWS metadata over IPv6
BLOCKED.addAddress('fd00:ec2::23', 'ipv6'); // EKS Pod Identity credentials over IPv6 (AWS docs)
BLOCKED.addAddress('fd20:ce::254', 'ipv6'); // Compute Engine metadata on IPv6-only VMs (GCP docs)

const BLOCKED_NAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

/** Ports a scheme uses when a URL does not say. */
const DEFAULT_PORTS: Record<string, number> = {
  'http:': 80,
  'https:': 443,
  'ws:': 80,
  'wss:': 443,
  'postgres:': 5432,
  'postgresql:': 5432,
  'mysql:': 3306,
  'mariadb:': 3306,
  'redis:': 6379,
  'rediss:': 6379,
  'mongodb:': 27017,
  'amqp:': 5672,
  'amqps:': 5671,
  'nats:': 4222,
  'smtp:': 25,
  'smtps:': 465,
};

/** Lower case, without IPv6 brackets or a trailing dot. */
export function normalizeHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.$/, '');
}

/** The IPv4 address inside an IPv4-mapped IPv6 address, in either the dotted or the hex form. */
function mappedIPv4(ip: string): string | undefined {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (dotted) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex) return undefined;
  const high = Number.parseInt(hex[1] as string, 16);
  const low = Number.parseInt(hex[2] as string, 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/** True for metadata and link-local IP addresses. Also used on what DNS resolves a name to. */
export function isBlockedAddress(address: string): boolean {
  const ip = normalizeHost(address);
  const version = isIP(ip);
  if (version === 4) return BLOCKED.check(ip, 'ipv4');
  if (version === 6) {
    const v4 = mappedIPv4(ip);
    return v4 ? BLOCKED.check(v4, 'ipv4') : BLOCKED.check(ip, 'ipv6');
  }
  return false;
}

/** True for metadata host names and addresses. */
export function isBlockedHost(host: string): boolean {
  const name = normalizeHost(host);
  return BLOCKED_NAMES.has(name) || isBlockedAddress(name);
}

/** `host:port` as people write it, with IPv6 hosts in brackets. */
function display(host: string, port?: number): string {
  const shown = host.includes(':') ? `[${host}]` : host;
  return port === undefined ? shown : `${shown}:${port}`;
}

interface Entry {
  host: string;
  /** Undefined: any port on this host. */
  port?: number;
}

function entryFrom(text: string): Entry | undefined {
  if (text.includes('://')) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return undefined;
    }
    if (!url.hostname) return undefined;
    const port = url.port ? Number(url.port) : DEFAULT_PORTS[url.protocol];
    return port === undefined
      ? { host: normalizeHost(url.hostname) }
      : { host: normalizeHost(url.hostname), port };
  }
  // A bare host, host:port, [IPv6]:port or a bare IPv6 address.
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (bracketed) {
    const host = normalizeHost(bracketed[1] as string);
    return bracketed[2] ? { host, port: Number(bracketed[2]) } : { host };
  }
  const parts = text.split(':');
  if (parts.length === 2 && /^\d+$/.test(parts[1] as string)) {
    return { host: normalizeHost(parts[0] as string), port: Number(parts[1]) };
  }
  return { host: normalizeHost(text) };
}

export type HostVerdict =
  | { ok: true }
  | { ok: false; reason: 'bad-url' | 'blocked-address' | 'not-allowed'; message: string };

/**
 * The hosts one environment may call: its rendered urls and connections, its extra `hosts`,
 * and the `hosts` of external nodes. Entries that come from URLs allow exactly their port
 * (the scheme's default when none is written); bare host names allow any port.
 */
export class HostAllowlist {
  readonly #entries: Entry[] = [];

  constructor(entries: Iterable<string>) {
    for (const text of entries) {
      const entry = entryFrom(text.trim());
      if (entry?.host) this.#entries.push(entry);
    }
  }

  /** Allowed hosts, for messages and the trust prompt. */
  list(): string[] {
    return [...new Set(this.#entries.map((e) => display(e.host, e.port)))].sort();
  }

  /** Checks a URL before it is called, and again for every redirect. */
  check(target: string | URL): HostVerdict {
    let url: URL;
    try {
      url = typeof target === 'string' ? new URL(target) : target;
    } catch {
      return { ok: false, reason: 'bad-url', message: 'The address is not a valid URL.' };
    }
    const host = normalizeHost(url.hostname);
    if (!host) return { ok: false, reason: 'bad-url', message: 'The address has no host.' };
    if (isBlockedHost(host)) {
      return {
        ok: false,
        reason: 'blocked-address',
        message: `${host} is a cloud metadata or link-local address. SystemScope never calls those, even when a manifest names them.`,
      };
    }
    const port = url.port ? Number(url.port) : DEFAULT_PORTS[url.protocol];
    const allowed = this.#entries.some(
      (entry) => entry.host === host && (entry.port === undefined || entry.port === port),
    );
    if (!allowed) {
      const shown = display(host, port);
      return {
        ok: false,
        reason: 'not-allowed',
        message: `${shown} is not one of this environment's hosts. To allow it, add it to the environment's urls, connections or hosts.`,
      };
    }
    return { ok: true };
  }
}

/** This machine and private networks: where load tests may run without being allowed by name. */
const PRIVATE = new BlockList();
PRIVATE.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addSubnet('100.64.0.0', 10, 'ipv4');
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');

/** True for loopback and private network addresses. */
export function isPrivateAddress(address: string): boolean {
  const ip = normalizeHost(address);
  const version = isIP(ip);
  if (version === 4) return PRIVATE.check(ip, 'ipv4');
  if (version === 6) {
    const v4 = mappedIPv4(ip);
    return v4 ? PRIVATE.check(v4, 'ipv4') : PRIVATE.check(ip, 'ipv6');
  }
  return false;
}

/** True for a host that is this machine by its very name: localhost, or a loopback address. */
export function isThisMachine(raw: string): boolean {
  const host = normalizeHost(raw);
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const kind = isIP(host);
  if (kind === 4) return host.startsWith('127.');
  if (kind === 6) return host === '::1' || host === '0:0:0:0:0:0:0:1';
  return false;
}

/**
 * A host's addresses, looked up once, and whether all of them are on this machine or a private
 * network. A load then connects only to these addresses: a name that answered with a private
 * address cannot answer with a public one once the load has started.
 */
export async function resolveForLoad(
  raw: string,
  lookup: (host: string) => Promise<{ address: string; family: number }[]> = (host) =>
    dnsLookup(host, { all: true }),
): Promise<{ addresses: { address: string; family: number }[]; private: boolean }> {
  const host = normalizeHost(raw);
  const kind = isIP(host);
  const addresses = kind ? [{ address: host, family: kind }] : await lookup(host).catch(() => []);
  const local = host === 'localhost' || host.endsWith('.localhost');
  return {
    addresses,
    private: addresses.length > 0 && (local || addresses.every((a) => isPrivateAddress(a.address))),
  };
}

/**
 * True when every host is on this machine or a private network: `localhost`, a private
 * address, or a name that resolves only to those, such as a Compose service. A name that does
 * not resolve counts as not private.
 */
export async function hostsArePrivate(
  hosts: readonly string[],
  lookup: (host: string) => Promise<{ address: string }[]> = (host) =>
    dnsLookup(host, { all: true }),
): Promise<boolean> {
  for (const raw of hosts) {
    const host = normalizeHost(raw);
    if (host === 'localhost' || host.endsWith('.localhost')) continue;
    if (isIP(host)) {
      if (!isPrivateAddress(host)) return false;
      continue;
    }
    try {
      const addresses = await lookup(host);
      if (addresses.length === 0 || !addresses.every((entry) => isPrivateAddress(entry.address))) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}
