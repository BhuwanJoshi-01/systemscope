import { posix } from 'node:path';
import type { ScanPort, ScanService } from '@systemscope/spec';
import { isMap, LineCounter, parseDocument } from 'yaml';
import type { Detector, ScannedFile } from './scan.ts';
import type { TechDetector } from './tech.ts';
import { SERVICE_IMAGES } from './tech-map.ts';

/** `compose.yaml`, `docker-compose.yml`, and override files such as `docker-compose.dev.yml`. */
export function isComposeFile(path: string): boolean {
  return /^(?:docker-)?compose(?:\.[\w-]+)*\.ya?ml$/.test(posix.basename(path));
}

/** The base file of a folder, as opposed to the override files that change it. */
const isBase = (path: string) => /^(?:docker-)?compose\.ya?ml$/.test(posix.basename(path));

/** Aliases a Compose file may use; past this it is not read (an alias bomb). */
const MAX_ALIASES = 100;
/** Services a Compose file may have; past this the rest are left out. */
const MAX_SERVICES = 500;

/**
 * Fills in Compose's `${VAR:-default}` with its default. A variable with no default cannot be
 * known from the files alone: `unknown` says what it becomes, or undefined drops the whole value.
 */
export function interpolate(text: string, unknown?: string): string | undefined {
  let dropped = false;
  const out = text.replace(
    /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?-)([^}]*)|(:?[?+])[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (whole, _name: string, dash: string | undefined, fallback: string | undefined) => {
      if (whole === '$$') return '$';
      if (dash !== undefined) return fallback ?? '';
      if (unknown === undefined) dropped = true;
      return unknown ?? '';
    },
  );
  return dropped ? undefined : out;
}

/** The ports a service publishes on this machine. A port with no fixed host port is left out. */
export function portsOf(raw: unknown): ScanPort[] {
  const ports: ScanPort[] = [];
  const valid = (n: number) => Number.isInteger(n) && n > 0 && n < 65536;
  for (const item of Array.isArray(raw) ? raw : []) {
    let host: number | undefined;
    let container: number | undefined;
    if (typeof item === 'string') {
      const text = interpolate(item)?.replace(/\/(?:tcp|udp|sctp)$/i, '');
      const match =
        text === undefined
          ? null
          : /^(?:(?:\[[^\]]+\]|[\d.]+):)?(\d+)(?:-\d+)?:(\d+)(?:-\d+)?$/.exec(text);
      if (match) {
        host = Number(match[1]);
        container = Number(match[2]);
      }
    } else if (item && typeof item === 'object') {
      const { published, target } = item as { published?: unknown; target?: unknown };
      const text = published === undefined ? undefined : interpolate(String(published));
      host = text && /^\d+$/.test(text) ? Number(text) : undefined;
      container = typeof target === 'number' ? target : Number(target);
    }
    if (host !== undefined && container !== undefined && valid(host) && valid(container)) {
      ports.push({ host, container });
    }
  }
  return ports;
}

/** `bitnami/postgresql:16`, `docker.io/library/postgres@sha256:…`: the name and the tag. */
export function imageParts(image: string): { name: string; tag?: string } {
  const bare = image.replace(/@sha256:[a-f0-9]+$/i, '');
  const slash = bare.lastIndexOf('/');
  const colon = bare.lastIndexOf(':');
  const name = (colon > slash ? bare.slice(0, colon) : bare)
    .replace(/^(?:index\.)?docker\.io\//, '')
    .replace(/^library\//, '')
    .toLowerCase();
  const tag = colon > slash ? bare.slice(colon + 1) : undefined;
  return { name, ...(tag && tag !== 'latest' ? { tag } : {}) };
}

/** Variable names, as Compose lists or maps them: `KEY=value`, `KEY`, or `{ KEY: value }`. */
function environmentOf(raw: unknown): { name: string; value: string }[] {
  const pairs: { name: string; value: string }[] = [];
  const add = (name: string, value: unknown) => {
    if (/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name)) {
      pairs.push({ name, value: value === null || value === undefined ? '' : String(value) });
    }
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const equals = item.indexOf('=');
      add(
        equals === -1 ? item : item.slice(0, equals),
        equals === -1 ? '' : item.slice(equals + 1),
      );
    }
  } else if (raw && typeof raw === 'object') {
    for (const [name, value] of Object.entries(raw)) add(name, value);
  }
  return pairs;
}

/**
 * The host names a value holds: in a URL (`postgres://user:pw@db:5432/app`), as `host:port`, or
 * the whole value (`REDIS_HOST=cache`). Placeholders count as empty, so a password from a
 * variable does not hide the host after it.
 */
export function hostsIn(value: string): string[] {
  const text = interpolate(value, '') ?? '';
  const hosts = new Set<string>();
  for (const match of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([^/:?#,\s]+)/gi)) {
    if (match[1]) hosts.add(match[1].toLowerCase());
  }
  for (const match of text.matchAll(/(?:^|[\s,;=@])([a-z0-9][a-z0-9_.-]*):\d{2,5}\b/gi)) {
    if (match[1]) hosts.add(match[1].toLowerCase());
  }
  if (/^[a-z0-9][a-z0-9_.-]*$/i.test(text.trim())) hosts.add(text.trim().toLowerCase());
  return [...hosts];
}

/** A service as one file has it, before override files are folded in. */
interface Found {
  folder: string;
  base: boolean;
  file: string;
  service: ScanService;
}

/**
 * Services that Docker Compose files run: the image (and the tech it is), the folder each is
 * built from, the ports it publishes here, what it starts after and which other services its
 * environment names. Values in an environment are read for host names, then dropped: they hold
 * passwords. A file that is not YAML, or uses too many aliases, is skipped.
 */
export class ComposeDetector implements Detector {
  readonly #tech: TechDetector | undefined;
  readonly #found: Found[] = [];

  constructor(tech?: TechDetector) {
    this.#tech = tech;
  }

  wants(path: string): boolean {
    return isComposeFile(path);
  }

  file({ path, text }: ScannedFile): void {
    const lines = new LineCounter();
    const document = parseDocument(text, {
      lineCounter: lines,
      merge: true,
      uniqueKeys: false,
      prettyErrors: false,
    });
    if (document.errors.length > 0) return;
    let data: unknown;
    try {
      data = document.toJS({ maxAliasCount: MAX_ALIASES });
    } catch {
      return;
    }
    const services = (data as { services?: unknown } | null)?.services;
    const nodes = document.get('services', true);
    if (!services || typeof services !== 'object' || !isMap(nodes)) return;
    const folder = posix.dirname(path);
    const names = Object.keys(services).filter((name) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name));
    const known = new Set(names.map((name) => name.toLowerCase()));
    for (const pair of nodes.items.slice(0, MAX_SERVICES)) {
      const key = pair.key as { value?: unknown; range?: [number, number, number] } | null;
      const name = typeof key?.value === 'string' ? key.value : undefined;
      if (!name || !names.includes(name)) continue;
      const raw = (services as Record<string, unknown>)[name];
      if (!raw || typeof raw !== 'object') continue;
      const spec = raw as Record<string, unknown>;
      const line = key?.range ? lines.linePos(key.range[0]).line : 1;
      const evidence = `${path}:${line}`;

      const image = typeof spec.image === 'string' ? interpolate(spec.image) : undefined;
      const parts = image ? imageParts(image) : undefined;
      const tech = parts ? SERVICE_IMAGES[parts.name] : undefined;
      if (tech && parts) this.#tech?.found(tech, parts.name, parts.tag, path);

      const context =
        typeof spec.build === 'string'
          ? spec.build
          : (spec.build as { context?: unknown } | undefined)?.context;
      const local =
        typeof context === 'string' && !/^[a-z]+:\/\/|^git@|#/.test(context)
          ? interpolate(context)
          : undefined;
      const build = local === undefined ? undefined : posix.normalize(posix.join(folder, local));

      const dependsOn = Array.isArray(spec.depends_on)
        ? spec.depends_on.filter((item): item is string => typeof item === 'string')
        : spec.depends_on && typeof spec.depends_on === 'object'
          ? Object.keys(spec.depends_on)
          : [];
      const environment = environmentOf(spec.environment);
      const talksTo = new Set<string>();
      for (const { value } of environment) {
        for (const host of hostsIn(value)) {
          if (known.has(host) && host !== name.toLowerCase()) talksTo.add(host);
        }
      }

      this.#found.push({
        folder,
        base: isBase(path),
        file: path,
        service: {
          name,
          evidence,
          ...(image ? { image } : {}),
          ...(tech ? { tech } : {}),
          ...(build && build !== '..' && !build.startsWith('../') ? { build } : {}),
          ports: portsOf(spec.ports),
          dependsOn: dependsOn.filter((other) => known.has(other.toLowerCase())),
          talksTo: [...talksTo],
          env: environment.map(({ name: variable }) => variable),
        },
      });
    }
  }

  /**
   * Every service, with a folder's override files folded into its base file's: a service is
   * where its base file starts it, with every port, dependency and variable any file gives it.
   */
  services(): ScanService[] {
    const merged = new Map<string, ScanService>();
    const order = [...this.#found].sort(
      (a, b) => Number(b.base) - Number(a.base) || a.file.localeCompare(b.file),
    );
    for (const { folder, service } of order) {
      const key = `${folder}\0${service.name}`;
      const known = merged.get(key);
      if (!known) {
        merged.set(key, { ...service });
        continue;
      }
      merged.set(key, {
        ...service,
        ...known,
        ports: [...known.ports, ...service.ports],
        dependsOn: [...known.dependsOn, ...service.dependsOn],
        talksTo: [...known.talksTo, ...service.talksTo],
        env: [...known.env, ...service.env],
      });
    }
    const unique = <T>(items: T[], key: (item: T) => string) =>
      [...new Map(items.map((item) => [key(item), item])).values()].sort((a, b) =>
        key(a).localeCompare(key(b), 'en', { numeric: true }),
      );
    return [...merged.values()]
      .map((service) => ({
        ...service,
        ports: unique(service.ports, (port) => `${port.host}:${port.container}`),
        dependsOn: unique(service.dependsOn, (name) => name),
        talksTo: unique(service.talksTo, (name) => name),
        env: unique(service.env, (name) => name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.evidence.localeCompare(b.evidence));
  }
}
