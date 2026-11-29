import { posix } from 'node:path';
import {
  endpointId,
  SCHEMA_URL,
  type ScanResult,
  type ScanRoute,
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
function idFrom(text: string): string {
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

  // Datastores, queues and outside services first: their ids are the tech ids, which parts use.
  const stores = scan.tech
    .map((t) => ({ t, kind: PART_KINDS[techInfo(t.id)?.category ?? ''] }))
    .filter(
      (entry): entry is { t: ScanResult['tech'][number]; kind: string } => entry.kind !== undefined,
    );
  for (const { t } of stores) taken.add(t.id);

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
    const label =
      module.name?.replace(/^@[^/]+\//, '') ??
      (module.path === '.' ? name : posix.basename(module.path));
    const uses = stores
      .filter(({ t }) => techIn.get(module.path)?.has(t.id))
      .map(({ t, kind: storeKind }) => ({
        to: t.id,
        protocol: protocolFor(t.id, storeKind),
        evidence: fileOf.get(`${module.path}#${t.id}`) ?? module.files[0] ?? '',
        confidence: 'inferred' as const,
      }));
    parts.push({
      id: unique(idFrom(module.path === '.' ? name : posix.basename(module.path))),
      kind,
      label,
      code: module.path,
      tech: tech.filter((id) => !PART_KINDS[techInfo(id)?.category ?? '']),
      routes,
      uses,
    });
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
  for (const { t, kind } of stores) {
    lines.push(
      `  ${t.id}:`,
      `    kind: ${kind}`,
      `    label: ${scalar(techName(t.id))}`,
      `    tech: [${t.id}]`,
      `    evidence: ${scalar(t.where[0] ?? '')}`,
      '    confidence: inferred',
      '',
    );
  }
  if (parts.length === 0 && stores.length === 0) {
    lines.push('  app:', '    kind: service', '    label: My app', '');
  }
  lines.push(
    'environments:',
    '  local:',
    '    kind: local',
    '    default: true',
    '    # urls: { api: http://127.0.0.1:3000 }   where each service answers on your machine',
    '',
    'tests:',
    '  up: { type: health }',
    '  smoke: { type: smoke }',
    '',
  );
  const endpoints = parts.reduce((sum, part) => sum + part.routes.length, 0);
  return { yaml: lines.join('\n'), parts: parts.length, stores: stores.length, endpoints };
}
