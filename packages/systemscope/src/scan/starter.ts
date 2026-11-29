import { posix } from 'node:path';
import {
  endpointId,
  SCHEMA_URL,
  type ScanResult,
  type ScanRoute,
  type ScanService,
  type ScanWorkload,
  techInfo,
  techName,
} from '@systemscope/spec';
import { isTestPath } from './files.ts';
import { folderLinks, linkCalls } from './links.ts';

/** Frameworks that serve requests: a module with one is a service. */
const SERVERS = new Set([
  'express',
  'hono',
  'koa',
  'fastify',
  'nestjs',
  'fastapi',
  'flask',
  'django',
  'rails',
  'laravel',
  'spring',
  'aspnet',
  'gin',
  'echo',
  'fiber',
  'chi',
  'axum',
]);
const INTERFACES = new Set([
  'react',
  'vue',
  'svelte',
  'angular',
  'nextjs',
  'nuxt',
  'sveltekit',
  'remix',
  'vite',
]);
const MOBILE = new Set(['react-native', 'flutter']);
const CONSUMERS = new Set(['bullmq', 'celery', 'sidekiq']);

/** Catalog categories that are parts of a system of their own, and the kind of node they make. */
const PART_KINDS: Record<string, string> = {
  database: 'database',
  cache: 'cache',
  queue: 'queue',
  search: 'search',
  storage: 'storage',
  email: 'email',
  service: 'external',
};

const QUEUE_PROTOCOLS: Record<string, string> = {
  bullmq: 'redis',
  sidekiq: 'redis',
  celery: 'redis',
  rabbitmq: 'amqp',
  kafka: 'kafka',
  nats: 'nats',
  sqs: 'sqs',
};

/** Web servers and proxies a Compose file runs in front of the parts: gateways. */
const GATEWAYS = new Set(['nginx', 'caddy', 'traefik']);

/** The port each kind of server listens on inside its container, to find the one published. */
const USUAL_PORTS: Record<string, number> = {
  postgresql: 5432,
  cockroachdb: 26257,
  mysql: 3306,
  mariadb: 3306,
  mongodb: 27017,
  cassandra: 9042,
  redis: 6379,
  valkey: 6379,
  dragonfly: 6379,
  memcached: 11211,
  rabbitmq: 5672,
  kafka: 9092,
  nats: 4222,
  elasticsearch: 9200,
  opensearch: 9200,
  meilisearch: 7700,
  typesense: 8108,
  minio: 9000,
  seaweedfs: 8333,
  nginx: 80,
  caddy: 80,
  traefik: 80,
};

/** The URL scheme a connection to each store takes. */
const SCHEMES: Record<string, string> = {
  postgresql: 'postgres',
  cockroachdb: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  mongodb: 'mongodb',
  redis: 'redis',
  valkey: 'redis',
  dragonfly: 'redis',
  rabbitmq: 'amqp',
  nats: 'nats',
  elasticsearch: 'http',
  opensearch: 'http',
  meilisearch: 'http',
  typesense: 'http',
  minio: 'http',
  seaweedfs: 'http',
};

/** A datastore, queue, outside service or gateway, and the Compose service that runs it. */
interface Store {
  id: string;
  kind: string;
  tech: string;
  evidence: string;
  service?: ScanService;
}

/** The kind of node a tech is when it runs on its own: a database, a gateway… or not one. */
export function nodeKindFor(tech: string | undefined): string | undefined {
  if (!tech) return undefined;
  if (GATEWAYS.has(tech)) return 'gateway';
  return PART_KINDS[techInfo(tech)?.category ?? ''];
}

/**
 * Kubernetes workloads, as the Compose services the starter and drift already read: a Service a
 * workload names stands for the workload behind it, and a workload with the name of a code
 * folder or package is built from that folder.
 */
export function workloadsAsServices(
  workloads: readonly ScanWorkload[],
  folders: readonly { path: string; name?: string }[] = [],
): ScanService[] {
  const behind = new Map<string, string>();
  for (const workload of workloads) {
    for (const service of workload.services) behind.set(service, workload.name);
  }
  return workloads.map((workload) => {
    const folder = folders.find(
      (each) =>
        posix.basename(each.path) === workload.name ||
        each.name?.replace(/^@[^/]+\//, '') === workload.name,
    );
    return {
      name: workload.name,
      evidence: workload.evidence,
      ...(workload.images[0] ? { image: workload.images[0] } : {}),
      ...(workload.tech ? { tech: workload.tech } : {}),
      ...(folder ? { build: folder.path } : {}),
      ports: [],
      dependsOn: [],
      talksTo: [...new Set(workload.talksTo.map((name) => behind.get(name) ?? name))]
        .filter((name) => name !== workload.name)
        .sort(),
      env: workload.env,
    };
  });
}

/** How a service talks to a part of this kind. */
function protocolFor(id: string, kind: string): string {
  if (kind === 'database') return id === 'mongodb' ? 'mongodb' : 'sql';
  if (kind === 'cache') return 'redis';
  if (kind === 'queue') return QUEUE_PROTOCOLS[id] ?? 'event';
  if (kind === 'storage') return 's3';
  if (kind === 'email') return 'smtp';
  return 'http';
}

/** A YAML scalar: plain when that is safe, otherwise a double-quoted (JSON) string. */
/**
 * The `project:` lines of a manifest kept away from its code: `root` is the code's folder, from
 * the manifest's folder. None when the manifest sits with the code.
 */
export function projectLines(root: string | undefined): string[] {
  if (!root) return [];
  return [
    '# The code this map describes, from the folder of this file.',
    'project:',
    `  root: ${scalar(root)}`,
  ];
}

function scalar(text: string): string {
  const plain =
    /^[A-Za-z0-9_./-][A-Za-z0-9_ ./-]*$/.test(text) &&
    !/^(true|false|null|yes|no|on|off|~|-?\d[\d._]*)$/i.test(text) &&
    !text.endsWith(' ');
  return plain ? text : JSON.stringify(text);
}

/** A node id from a name: lower case, dashes for anything else, starting with a letter. */
export function idFrom(text: string): string {
  const id = text
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return /^[a-z]/.test(id) ? id : `p-${id || 'app'}`;
}

/** A starter manifest, and how much the scan put in it. */
export interface Starter {
  yaml: string;
  /** Services, apps and workers. */
  parts: number;
  /** Datastores, queues and outside services. */
  stores: number;
  endpoints: number;
}

/** Names that only ever mean a health check, wherever they sit: `/utils/health-check`. */
const HEALTH_NAMES = [
  'health',
  'healthz',
  'healthcheck',
  'health-check',
  'health_check',
  'livez',
  'readyz',
  'liveness',
  'readiness',
];
/** Names that mean a health check only right under the root or `/api/v1`: not `/jobs/status`. */
const ROOT_HEALTH_NAMES = ['live', 'ready', 'status', 'ping'];

/** How much a path looks like a health check: lower is better, undefined is not at all. */
function healthRank(path: string): number | undefined {
  const segments = path.replace(/\/$/, '').split('/').slice(1);
  if (segments.some((segment) => segment.includes('{'))) return undefined;
  const last = segments.at(-1)?.toLowerCase() ?? '';
  const named = HEALTH_NAMES.indexOf(last);
  if (named >= 0) return named;
  const atRoot = /^(?:api)?(?:\/?v\d+)?$/.test(segments.slice(0, -1).join('/'));
  const rootNamed = ROOT_HEALTH_NAMES.indexOf(last);
  return atRoot && rootNamed >= 0 ? HEALTH_NAMES.length + rootNamed : undefined;
}

/**
 * The route a part's health check should call: a GET (or a route answering every method) that
 * looks like one. Confirmed beats inferred, `health` beats `ping`, and a short path beats a long one.
 */
export function healthRoute(routes: readonly ScanRoute[]): ScanRoute | undefined {
  return routes
    .map((route) => ({ route, rank: healthRank(route.path) }))
    .filter(
      (c): c is { route: ScanRoute; rank: number } =>
        c.rank !== undefined && (c.route.method === 'GET' || c.route.method === 'ALL'),
    )
    .sort(
      (a, b) =>
        Number(a.route.confidence !== 'confirmed') - Number(b.route.confidence !== 'confirmed') ||
        a.rank - b.rank ||
        a.route.path.length - b.route.path.length ||
        a.route.path.localeCompare(b.route.path),
    )[0]?.route;
}

interface Part {
  id: string;
  kind: string;
  label: string;
  code: string;
  tech: string[];
  routes: ScanRoute[];
  /** The Compose service built from its folder. */
  service?: ScanService;
  uses: {
    to: string;
    protocol: string;
    evidence: string;
    confidence: 'confirmed' | 'inferred';
    /** A second arrow to the same node needs a name of its own. */
    name?: string;
  }[];
}

/**
 * A starter manifest from a scan: a node for each service, app and worker found in the code,
 * with its endpoints and the datastores and services it uses, and a node for each of those.
 * Everything the scan guessed is marked `confidence: inferred` for a person to check.
 */
export function starterFromScan(
  scan: ScanResult,
  name: string,
  schema: string = SCHEMA_URL,
  root?: string,
): Starter {
  const modules = scan.modules.filter((m) => m.path === '.' || !isTestPath(`${m.path}/x`));
  const folders = modules.map((m) => m.path).sort((a, b) => b.length - a.length);
  const ownerOf = (file: string) =>
    folders.find((folder) => folder === '.' || file === folder || file.startsWith(`${folder}/`));

  const techIn = new Map<string, Set<string>>();
  const fileOf = new Map<string, string>();
  for (const t of scan.tech) {
    for (const file of t.where) {
      const folder = ownerOf(file);
      if (!folder) continue;
      techIn.set(folder, (techIn.get(folder) ?? new Set()).add(t.id));
      fileOf.set(`${folder}#${t.id}`, file);
    }
  }
  const routesIn = new Map<string, ScanRoute[]>();
  for (const route of scan.routes) {
    const folder = ownerOf(route.evidence.replace(/:\d+$/, ''));
    if (folder) routesIn.set(folder, [...(routesIn.get(folder) ?? []), route]);
  }

  const taken = new Set<string>();
  const unique = (id: string) => {
    let candidate = id;
    for (let n = 2; taken.has(candidate); n++) candidate = `${id}-${n}`;
    taken.add(candidate);
    return candidate;
  };

  // Datastores, queues and outside services first: parts point at them. A Compose file or a
  // Kubernetes manifest names the ones it runs, so those take its names (`db`); the rest take
  // their tech's id. Compose comes first: it says where things answer on this machine.
  const composed = new Set(scan.services.map((service) => service.name));
  const services = [
    ...scan.services,
    ...workloadsAsServices(scan.workloads ?? [], modules).filter(
      (service) => !composed.has(service.name),
    ),
  ];
  const storeKind = (tech: string | undefined) =>
    tech ? PART_KINDS[techInfo(tech)?.category ?? ''] : undefined;
  const stores: Store[] = [];
  for (const service of services) {
    const kind = storeKind(service.tech);
    if (kind && service.tech) {
      stores.push({
        id: unique(idFrom(service.name)),
        kind,
        tech: service.tech,
        evidence: service.evidence,
        service,
      });
    } else if (service.tech && GATEWAYS.has(service.tech)) {
      stores.push({
        id: unique(idFrom(service.name)),
        kind: 'gateway',
        tech: service.tech,
        evidence: service.evidence,
        service,
      });
    }
  }
  for (const t of scan.tech) {
    const kind = storeKind(t.id);
    if (!kind || stores.some((store) => store.tech === t.id)) continue;
    stores.push({ id: unique(t.id), kind, tech: t.id, evidence: t.where[0] ?? '' });
  }

  const parts: Part[] = [];
  for (const module of modules) {
    const tech = [...(techIn.get(module.path) ?? [])].sort();
    const routes = routesIn.get(module.path) ?? [];
    const has = (set: Set<string>) => tech.some((id) => set.has(id));
    const kind =
      routes.length > 0 || has(SERVERS)
        ? 'service'
        : has(MOBILE)
          ? 'mobile'
          : has(INTERFACES)
            ? 'frontend'
            : has(CONSUMERS)
              ? 'worker'
              : undefined;
    if (!kind) continue;
    // The Compose service built from this folder, if any: the part goes by its name.
    const service = services.find((each) => each.build === module.path);
    const label =
      module.name?.replace(/^@[^/]+\//, '') ??
      (module.path === '.' ? name : posix.basename(module.path));
    // The store a part uses for a tech: the one its Compose service names, else the first.
    const storeFor = (techId: string) => {
      const candidates = stores.filter((store) => store.tech === techId);
      const named = candidates.find(
        (store) =>
          store.service &&
          (service?.dependsOn.includes(store.service.name) ||
            service?.talksTo.includes(store.service.name)),
      );
      return named ?? candidates[0];
    };
    const uses = tech.flatMap((techId) => {
      const store = storeKind(techId) ? storeFor(techId) : undefined;
      if (!store) return [];
      return [
        {
          to: store.id,
          protocol: protocolFor(techId, store.kind),
          evidence: fileOf.get(`${module.path}#${techId}`) ?? module.files[0] ?? '',
          confidence: 'inferred' as const,
        },
      ];
    });
    parts.push({
      id: unique(
        idFrom(service?.name ?? (module.path === '.' ? name : posix.basename(module.path))),
      ),
      kind,
      label,
      code: module.path,
      tech: tech.filter((id) => !PART_KINDS[techInfo(id)?.category ?? '']),
      routes,
      uses,
      ...(service ? { service } : {}),
    });
  }

  // What a part's Compose service starts after, or names in its environment, it uses.
  const byService = new Map<string, { id: string; protocol: string }>();
  for (const store of stores) {
    if (store.service) {
      byService.set(store.service.name, {
        id: store.id,
        protocol: store.kind === 'gateway' ? 'http' : protocolFor(store.tech, store.kind),
      });
    }
  }
  for (const part of parts) {
    if (part.service) byService.set(part.service.name, { id: part.id, protocol: 'http' });
  }
  for (const part of parts) {
    const service = part.service;
    if (!service) continue;
    for (const other of [...new Set([...service.dependsOn, ...service.talksTo])].sort()) {
      const target = byService.get(other);
      if (!target || target.id === part.id || part.uses.some((use) => use.to === target.id))
        continue;
      part.uses.push({
        to: target.id,
        protocol: target.protocol,
        evidence: service.evidence,
        confidence: 'inferred',
      });
    }
  }

  // Arrows between parts, from the calls one makes to the other's routes.
  const partIn = new Map(parts.map((part) => [part.code, part]));
  for (const arrow of folderLinks(linkCalls(scan.routes, scan.calls), ownerOf)) {
    const from = partIn.get(arrow.from);
    const to = partIn.get(arrow.to);
    if (!from || !to) continue;
    const second = from.uses.some((use) => use.to === to.id);
    from.uses.push({
      to: to.id,
      protocol: arrow.protocol,
      evidence: arrow.evidence,
      confidence: arrow.confidence,
      ...(second ? { name: arrow.protocol } : {}),
    });
  }

  const lines: string[] = [
    `# yaml-language-server: $schema=${schema}`,
    '#',
    '# Written by `systemscope init --scan` from the code. It is a starting point:',
    '#   - everything marked confidence: inferred is a guess; check it, then confirm it;',
    "#   - add each service's address under environments, so calls and tests can reach it;",
    '#   - run `systemscope check` to see what still differs from the code.',
    '',
    'version: 1',
    `name: ${scalar(name)}`,
    ...projectLines(root),
    '',
    'nodes:',
  ];
  for (const part of parts) {
    lines.push(`  ${part.id}:`, `    kind: ${part.kind}`, `    label: ${scalar(part.label)}`);
    if (part.tech.length > 0) lines.push(`    tech: [${part.tech.join(', ')}]`);
    lines.push(`    code: ${scalar(part.code)}`, '    confidence: inferred');
    const health = healthRoute(part.routes);
    if (health) lines.push(`    health: { path: ${scalar(health.path)} }`);
    if (part.routes.length > 0) {
      lines.push('    endpoints:');
      const ids = new Set<string>();
      for (const route of part.routes) {
        // The manifest has no ALL: a route that answers every method is written as GET.
        const method = route.method === 'ALL' ? 'GET' : route.method;
        const id = endpointId(method, route.path, ids);
        ids.add(id);
        const note = route.method === 'ALL' ? '  # answers every method' : '';
        lines.push(
          `      ${id}: { method: ${method}, path: ${scalar(route.path)}, evidence: ${scalar(route.evidence)}, confidence: ${route.confidence} }${note}`,
        );
      }
    }
    if (part.uses.length > 0) {
      lines.push('    uses:');
      for (const use of part.uses) {
        lines.push(
          `      - { to: ${use.to}, ${use.name ? `name: ${use.name}, ` : ''}protocol: ${use.protocol}, evidence: ${scalar(use.evidence)}, confidence: ${use.confidence} }`,
        );
      }
    }
    lines.push('');
  }
  for (const store of stores) {
    lines.push(
      `  ${store.id}:`,
      `    kind: ${store.kind}`,
      `    label: ${scalar(store.service ? store.service.name : techName(store.tech))}`,
      `    tech: [${store.tech}]`,
      `    evidence: ${scalar(store.evidence)}`,
      '    confidence: inferred',
      '',
    );
  }
  if (parts.length === 0 && stores.length === 0) {
    lines.push('  app:', '    kind: service', '    label: My app', '');
  }
  // What Compose or Kubernetes runs that is neither a part from this code nor a known store: said,
  // with the file that runs it, not guessed.
  const mapped = new Set([...byService.keys()]);
  const unmapped = [
    ...new Map(
      services
        .filter((service) => !mapped.has(service.name))
        .map((service) => [service.name, service.evidence.replace(/:\d+$/, '')]),
    ),
  ];
  if (unmapped.length > 0) {
    const one = unmapped.length === 1;
    lines.push(
      `  # Also run: ${unmapped.map(([run, file]) => `${run} (${file})`).join(', ')}. Add ${one ? 'it' : 'them'} here if ${one ? 'it is' : 'they are'} part of the system.`,
      '',
    );
  }

  // Where each part answers on this machine, from the ports Compose publishes.
  const urls: string[] = [];
  const connections: string[] = [];
  for (const part of parts) {
    const port = part.service?.ports[0];
    if (port) urls.push(`${part.id}: http://127.0.0.1:${port.host}`);
  }
  for (const store of stores) {
    const ports = store.service?.ports ?? [];
    if (ports.length === 0) continue;
    const usual = USUAL_PORTS[store.tech];
    const port = ports.find((each) => each.container === usual) ?? ports[0];
    if (!port) continue;
    if (store.kind === 'gateway') urls.push(`${store.id}: http://127.0.0.1:${port.host}`);
    else connections.push(`${store.id}: ${SCHEMES[store.tech] ?? 'tcp'}://127.0.0.1:${port.host}`);
  }
  lines.push('environments:', '  local:', '    kind: local', '    default: true');
  if (urls.length > 0 || connections.length > 0) {
    lines.push('    # From the ports Docker Compose publishes on this machine.');
    if (urls.length > 0) lines.push(`    urls: { ${urls.join(', ')} }`);
    if (connections.length > 0) {
      lines.push(
        '    # Give a user and password as ${env:NAME}, never as text.',
        `    connections: { ${connections.join(', ')} }`,
      );
    }
  } else {
    lines.push(
      '    # urls: { api: http://127.0.0.1:3000 }   where each service answers on your machine',
    );
  }
  // Where Ingresses route to each part: a deployed environment's addresses, for a person to place.
  const routed = (scan.workloads ?? []).flatMap((workload) => {
    const node =
      parts.find((part) => part.service?.name === workload.name) ??
      stores.find((store) => store.service?.name === workload.name);
    const route = workload.routes[0];
    return node && route
      ? [`${node.id}: https://${route.replace(/^\*/, 'example.com').replace(/\/$/, '')}`]
      : [];
  });
  if (routed.length > 0) {
    lines.push(
      '  # Kubernetes Ingresses route to these; give them to the environment they belong to:',
      `  # urls: { ${routed.join(', ')} }`,
    );
  }
  lines.push('', 'tests:', '  up: { type: health }', '  smoke: { type: smoke }', '');
  const endpoints = parts.reduce((sum, part) => sum + part.routes.length, 0);
  return { yaml: lines.join('\n'), parts: parts.length, stores: stores.length, endpoints };
}
