import { stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  canonicalize,
  type DriftItem,
  endpointId,
  fingerprint,
  type Graph,
  type GraphEndpoint,
  type GraphNode,
  type Manifest,
  type ScanCall,
  type ScanResult,
  type ScanRoute,
} from '@systemscope/spec';
import type { LoadedManifest } from '../manifest/load.ts';
import { crossLinks, linkCalls } from '../scan/links.ts';
import { idFrom, nodeKindFor, workloadsAsServices } from '../scan/starter.ts';

/** A map endpoint, as drift compares it. */
export interface MappedEndpoint {
  method: string;
  canonical: string;
  path: string;
}

/** The segments of a path: `/api/v1/` is `api`, `v1` and an empty last one. */
const segmentsOf = (path: string) => (path === '/' || path === '' ? [] : path.split('/').slice(1));

/** What follows `before` in a canonical path, on a segment boundary; `` when nothing does. */
function tailOf(canonical: string, before: string): string | undefined {
  const path = canonical === '/' ? '' : canonical;
  if (path === before) return '';
  return path.startsWith(`${before}/`) ? path.slice(before.length) : undefined;
}

/** The part of `canonical` between `before` and `tail`, as a path (`/api/v1`), if it has that shape. */
function middleOf(canonical: string, before: string, tail: string): string | undefined {
  const rest = tailOf(canonical, before);
  if (rest === undefined || !rest.endsWith(tail)) return undefined;
  const middle = rest.slice(0, rest.length - tail.length);
  return middle === '' || (middle.startsWith('/') && !middle.endsWith('/')) ? middle : undefined;
}

/**
 * Routes mounted at a prefix the scan could not read lack that prefix. The routes mounted at
 * the same place share it, so it is read from the map: the prefix that places the most of
 * them onto endpoints. Those routes get their full path; a group the map cannot place stays
 * as it was, and is counted as unplaced.
 */
export function placeUnreadable(
  routes: readonly ScanRoute[],
  mapped: readonly MappedEndpoint[],
): { routes: ScanRoute[]; unplaced: number } {
  const groups = new Map<string, ScanRoute[]>();
  for (const route of routes) {
    if (!route.unreadablePrefix) continue;
    const id = `${route.unreadablePrefix.at}\0${route.unreadablePrefix.before}`;
    groups.set(id, [...(groups.get(id) ?? []), route]);
  }
  // Endpoints the other routes already account for need no placing, and get no vote.
  const known = routes.filter((r) => !r.unreadablePrefix);
  const exact = new Set(known.map((r) => `${r.method} ${r.canonical}`));
  const anyMethod = new Set(known.filter((r) => r.method === 'ALL').map((r) => r.canonical));
  const open = mapped.filter(
    (e) => !exact.has(`${e.method} ${e.canonical}`) && !anyMethod.has(e.canonical),
  );
  const placed = new Map<ScanRoute, ScanRoute>();
  let unplaced = 0;
  for (const group of groups.values()) {
    const before = group[0]?.unreadablePrefix?.before ?? '';
    const votes = new Map<string, { routes: Set<ScanRoute>; shown: string }>();
    for (const route of group) {
      const tail = tailOf(route.canonical, before);
      if (tail === undefined) continue;
      for (const endpoint of open) {
        if (route.method !== 'ALL' && endpoint.method !== route.method) continue;
        const middle = middleOf(endpoint.canonical, before, tail);
        if (middle === undefined) continue;
        // The prefix as the map writes it, parameters named.
        const from = segmentsOf(before).length;
        const shown = segmentsOf(endpoint.path).slice(from, from + segmentsOf(middle).length);
        const vote = votes.get(middle) ?? {
          routes: new Set(),
          shown: shown.length > 0 ? `/${shown.join('/')}` : '',
        };
        vote.routes.add(route);
        votes.set(middle, vote);
      }
    }
    const best = [...votes.entries()].sort(
      ([a, x], [b, y]) =>
        y.routes.size - x.routes.size || a.length - b.length || a.localeCompare(b),
    )[0];
    if (!best) {
      unplaced += group.length;
      continue;
    }
    const [middle, { shown }] = best;
    if (middle === '') continue;
    for (const route of group) {
      const tail = tailOf(route.canonical, before) ?? '';
      const segments = segmentsOf(route.path);
      const cut = segmentsOf(before).length;
      const head = segments.slice(0, cut);
      const rest = segments.slice(cut);
      const path = `${head.length > 0 ? `/${head.join('/')}` : ''}${shown}${rest.length > 0 ? `/${rest.join('/')}` : ''}`;
      placed.set(route, {
        ...route,
        path: path || '/',
        canonical: `${before}${middle}${tail}` || '/',
        note: `${route.note ? `${route.note} ` : ''}The map puts it under ${shown}.`,
      });
    }
  }
  return { routes: routes.map((route) => placed.get(route) ?? route), unplaced };
}

/** Frameworks whose routes the scanner can find: nodes built with them can be checked. */
export const ROUTE_FRAMEWORKS: ReadonlySet<string> = new Set([
  'express',
  'hono',
  'koa',
  'fastify',
  'nestjs',
  'nextjs',
  'sveltekit',
  'nuxt',
  'gin',
  'echo',
  'fiber',
  'chi',
  'gorilla-mux',
  'net-http',
  'spring',
  'quarkus',
  'micronaut',
  'jax-rs',
  'rails',
  'laravel',
  'phoenix',
  'ktor',
  'aspnet',
  'axum',
  'actix',
  'fastapi',
  'flask',
  'django',
]);

/** What drift found, and how much of the system it could compare. */
export interface DriftReport {
  items: DriftItem[];
  /** Parts whose routes were compared. */
  nodes: number;
  /** Routes in the code that were compared with the map. */
  routes: number;
}

export interface DriftInput {
  loaded: LoadedManifest & { manifest: Manifest; graph: Graph };
  scan: ScanResult;
  /** Whether a path relative to the project exists; replaceable in tests. */
  exists?: (path: string) => Promise<boolean>;
}

const isInside = (folder: string, path: string) => {
  const clean = folder.replace(/^\.\/+|\/+$/g, '');
  return clean === '' || clean === '.' || path === clean || path.startsWith(`${clean}/`);
};

/** The `file:line` in evidence such as `src/app.ts:42-50`, or nothing for URLs and scans. */
function evidenceFile(evidence: string): string | undefined {
  if (/^[a-z]+:\/\//i.test(evidence) || evidence.startsWith('scan:')) return undefined;
  return evidence.replace(/:\d+(-\d+)?$/, '') || undefined;
}

/**
 * `{ method: GET, path: "/x", evidence: "a.ts:3", confidence: confirmed }` as one flow-style
 * line. The manifest has no ALL: a route that answers every method is written as GET.
 */
function yamlLine(id: string, route: ScanRoute): string {
  const quote = (text: string) => (/^[\w./-]+$/.test(text) ? text : JSON.stringify(text));
  const method = route.method === 'ALL' ? 'GET' : route.method;
  const note = route.method === 'ALL' ? '  # answers every method' : '';
  return `${id}: { method: ${method}, path: ${quote(route.path)}, evidence: ${quote(route.evidence)}, confidence: ${route.confidence} }${note}`;
}

/**
 * Where the map and the code disagree. Routes are attributed to the node whose `code` folder
 * holds them; only nodes the scanner can read are compared. A confirmed fact on one side with
 * nothing on the other is an error; an inferred one is a warning.
 */
export async function computeDrift(input: DriftInput): Promise<DriftReport> {
  const { loaded, scan } = input;
  const { graph } = loaded;
  const root = loaded.projectRoot;
  const exists =
    input.exists ??
    ((path: string) =>
      stat(join(root, path)).then(
        () => true,
        () => false,
      ));
  const manifestFile = (at: (string | number)[]) =>
    loaded.locate?.(at) ?? { file: loaded.path, line: undefined, column: undefined };
  const where = (at: (string | number)[]) => {
    const found = manifestFile(at);
    return {
      file: relative(root, found.file) || found.file,
      ...(found.line ? { line: found.line } : {}),
      ...(found.column ? { column: found.column } : {}),
    };
  };
  const items: DriftItem[] = [];
  let comparedNodes = 0;
  /** Parts with code that no detector reads, and the HTTP endpoints the map gives them. */
  const unread: { code: string; http: GraphEndpoint[] }[] = [];
  let comparedRoutes = 0;

  // Routes by the node that owns them: the deepest `code` folder that holds their file.
  const owners = [...graph.nodes.values()]
    .filter((node) => node.node.code !== undefined)
    .sort((a, b) => (b.node.code?.length ?? 0) - (a.node.code?.length ?? 0));
  const routesOf = new Map<string, ScanRoute[]>();
  let unclaimed = 0;
  for (const route of scan.routes) {
    const file = route.evidence.replace(/:\d+$/, '');
    const owner = owners.find((node) => isInside(node.node.code ?? '', file));
    if (!owner) {
      unclaimed += 1;
      continue;
    }
    routesOf.set(owner.id, [...(routesOf.get(owner.id) ?? []), route]);
  }

  for (const node of graph.nodes.values()) {
    const code = node.node.code;
    const endpoints = node.endpointIds
      .map((id) => graph.endpoints.get(`${node.id}.${id}`))
      .filter((e) => e !== undefined);
    const http = endpoints.filter((e) => e.endpoint.method && e.endpoint.path);
    if (code !== undefined && !(await exists(code))) {
      items.push({
        kind: 'code-folder-missing',
        severity: 'error',
        fingerprint: fingerprint('code-folder-missing', node.id, code),
        message: `${node.label}'s code folder ${code} does not exist.`,
        node: node.id,
        at: where(['nodes', node.id, 'code']),
      });
      continue;
    }
    const found = routesOf.get(node.id) ?? [];
    const covered =
      (node.node.tech ?? []).some((tech) => ROUTE_FRAMEWORKS.has(tech)) || found.length > 0;
    if (code === undefined || !covered) {
      if (code !== undefined && http.length > 0) unread.push({ code, http });
      if (http.length > 0) {
        items.push({
          kind: 'unverifiable',
          severity: 'info',
          fingerprint: fingerprint('unverifiable', node.id),
          message:
            code === undefined
              ? `${node.label}'s endpoints cannot be checked: it has no code folder. Set code: to the folder of its source.`
              : `${node.label}'s endpoints cannot be checked yet: the scanner does not read its framework.`,
          node: node.id,
          at: where(['nodes', node.id]),
        });
      }
      continue;
    }

    comparedNodes += 1;
    comparedRoutes += found.length;
    const mapped = http.map((e) => ({
      method: e.endpoint.method ?? '',
      canonical: canonicalize(e.endpoint.path ?? '/', 'openapi'),
      path: e.endpoint.path ?? '/',
    }));
    const { routes, unplaced } = placeUnreadable(found, mapped);

    // In the code, not on the map.
    const onMap = new Set(
      http.map((e) => `${e.endpoint.method} ${canonicalize(e.endpoint.path ?? '/', 'openapi')}`),
    );
    const anyMethod = new Set(http.map((e) => canonicalize(e.endpoint.path ?? '/', 'openapi')));
    const taken = new Set(node.endpointIds);
    for (const route of routes) {
      const known =
        route.method === 'ALL'
          ? anyMethod.has(route.canonical)
          : onMap.has(`${route.method} ${route.canonical}`);
      if (known) continue;
      const id = endpointId(route.method === 'ALL' ? 'GET' : route.method, route.path, taken);
      taken.add(id);
      const [file, line] = route.evidence.split(/:(?=\d+$)/);
      const home = manifestFile(['nodes', node.id]);
      items.push({
        kind: 'endpoint-missing-in-map',
        severity: route.confidence === 'confirmed' ? 'error' : 'warning',
        fingerprint: fingerprint('endpoint-missing-in-map', node.id, route.method, route.canonical),
        message:
          route.method === 'ALL'
            ? `${route.path} (every method) is in ${node.label}'s code but not on the map.`
            : `${route.method} ${route.path} is in ${node.label}'s code but not on the map.`,
        node: node.id,
        route: { method: route.method, path: route.path, canonical: route.canonical },
        at: { file: file ?? route.evidence, ...(line ? { line: Number(line) } : {}) },
        suggestion: {
          file: relative(root, home.file) || home.file,
          under: `nodes.${node.id}.endpoints`,
          yaml: yamlLine(id, route),
          add: {
            path: ['nodes', node.id, 'endpoints', id],
            value: {
              method: route.method === 'ALL' ? 'GET' : route.method,
              path: route.path,
              evidence: route.evidence,
              confidence: route.confidence,
            },
          },
        },
      });
    }

    // On the map, not in the code.
    const inCode = new Set(routes.map((r) => `${r.method} ${r.canonical}`));
    const anyInCode = new Set(routes.filter((r) => r.method === 'ALL').map((r) => r.canonical));
    for (const entry of http) {
      const canonical = canonicalize(entry.endpoint.path ?? '/', 'openapi');
      if (inCode.has(`${entry.endpoint.method} ${canonical}`) || anyInCode.has(canonical)) continue;
      const id = entry.ref.slice(node.id.length + 1);
      // Routes the map could not place may be this endpoint: the scan cannot be sure it is gone.
      const doubtful = unplaced > 0;
      items.push({
        kind: 'endpoint-missing-in-code',
        severity: entry.endpoint.confidence === 'inferred' || doubtful ? 'warning' : 'error',
        fingerprint: fingerprint(
          'endpoint-missing-in-code',
          node.id,
          entry.endpoint.method ?? '',
          canonical,
        ),
        message:
          `${entry.endpoint.method} ${entry.endpoint.path} is on the map but not in ${node.label}'s code.` +
          (doubtful
            ? ` Some of ${node.label}'s routes are mounted at a prefix the scan cannot read, so it may be one of them.`
            : ''),
        node: node.id,
        endpoint: entry.ref,
        at: where(['nodes', node.id, 'endpoints', id]),
      });
    }
  }

  // Arrows: calls one part makes to another's routes, or to a host an outside service names.
  const nodeOf = (evidence: string) => {
    const file = evidence.replace(/:\d+$/, '');
    return owners.find((node) => isInside(node.node.code ?? '', file));
  };
  const arrows = new Map<
    string,
    { from: GraphNode; to: GraphNode; call: ScanCall; sure: boolean }
  >();
  const remember = (
    from: GraphNode | undefined,
    to: GraphNode | undefined,
    call: ScanCall,
    sure: boolean,
  ) => {
    if (!from || !to || from.id === to.id) return;
    const key = `${from.id}\0${to.id}`;
    const seen = arrows.get(key);
    if (!seen || (sure && !seen.sure)) arrows.set(key, { from, to, call, sure });
  };
  // A part no detector reads still answers the endpoints the map gives it. Calls are linked to
  // those as well, so a call to it is not taken for a call to a part whose route ends alike.
  const mapRoutes: ScanRoute[] = unread.flatMap(({ code, http }) =>
    http.map((entry) => ({
      method: entry.endpoint.method ?? 'ALL',
      path: entry.endpoint.path ?? '/',
      canonical: (entry.routeKey ?? '').slice((entry.routeKey ?? '').indexOf(' ') + 1),
      framework: 'map',
      evidence: code,
      confidence: entry.endpoint.confidence === 'inferred' ? 'inferred' : 'confirmed',
    })),
  );
  const links = linkCalls([...scan.routes, ...mapRoutes], scan.calls);
  const namesOf = (node: GraphNode) => [node.id, node.node.code ?? ''];
  for (const { link, from, to, named } of crossLinks(links, nodeOf, namesOf)) {
    const sure =
      !named &&
      link.match === 'exact' &&
      link.call.confidence === 'confirmed' &&
      link.route.confidence === 'confirmed';
    remember(from, to, link.call, sure);
  }
  const byHost = new Map<string, GraphNode>();
  for (const node of graph.nodes.values()) {
    for (const host of node.node.hosts ?? []) byHost.set(host.toLowerCase(), node);
  }
  for (const call of scan.calls) {
    const host = /^(?:https?|wss?):\/\/([^/:?#]+)/.exec(call.base ?? '')?.[1]?.toLowerCase();
    const target = host ? byHost.get(host) : undefined;
    remember(nodeOf(call.evidence), target, call, call.confidence === 'confirmed');
  }
  for (const { from, to, call, sure } of arrows.values()) {
    if (graph.edges.some((edge) => edge.from === from.id && edge.to === to.id)) continue;
    const [file, line] = call.evidence.split(/:(?=\d+$)/);
    const home = manifestFile(['nodes', from.id]);
    const what = `${call.method === 'ALL' ? '' : `${call.method} `}${call.path}`;
    items.push({
      kind: 'edge-missing-in-map',
      severity: sure ? 'error' : 'warning',
      fingerprint: fingerprint('edge-missing-in-map', from.id, to.id),
      message: `${from.label} calls ${to.label} (${what}), but the map has no arrow from ${from.id} to ${to.id}.`,
      node: from.id,
      at: { file: file ?? call.evidence, ...(line ? { line: Number(line) } : {}) },
      suggestion: {
        file: relative(root, home.file) || home.file,
        under: `nodes.${from.id}.uses`,
        yaml: `- { to: ${to.id}, protocol: ${call.protocol}, evidence: "${call.evidence}", confidence: ${sure ? 'confirmed' : 'inferred'} }`,
        add: {
          path: ['nodes', from.id, 'uses'],
          value: {
            to: to.id,
            protocol: call.protocol,
            evidence: call.evidence,
            confidence: sure ? 'confirmed' : 'inferred',
          },
          append: true,
        },
      },
    });
  }

  if (unclaimed > 0 && owners.length > 0) {
    items.push({
      kind: 'unverifiable',
      severity: 'info',
      fingerprint: fingerprint('unverifiable', 'unclaimed-routes'),
      message: `${unclaimed} route${unclaimed === 1 ? ' is' : 's are'} in folders no node's code: points at, so ${unclaimed === 1 ? 'it was' : 'they were'} not compared.`,
    });
  }

  // Each service Docker Compose runs needs a node: one with its name or label, the folder it is
  // built from, or the tech its image is. A datastore or a service built here that has none is a
  // warning; any other image, often a tool such as an admin page, only a note.
  const nodes = [...graph.nodes.values()];
  const composed = new Set((scan.services ?? []).map((service) => service.name));
  const running = [
    ...(scan.services ?? []),
    ...workloadsAsServices(scan.workloads ?? []).filter((service) => !composed.has(service.name)),
  ];
  for (const service of running) {
    const name = service.name.toLowerCase();
    const onMap = nodes.some(
      (node) =>
        node.id.toLowerCase() === name ||
        node.label.toLowerCase() === name ||
        (service.build !== undefined && node.node.code === service.build) ||
        (service.tech !== undefined && (node.node.tech ?? []).includes(service.tech)),
    );
    if (onMap) continue;
    const kind = service.build ? 'service' : (nodeKindFor(service.tech) ?? 'service');
    const known = service.build !== undefined || nodeKindFor(service.tech) !== undefined;
    const [file, line] = service.evidence.split(/:(?=\d+$)/);
    const id = idFrom(service.name);
    const value = {
      kind,
      ...(service.tech ? { tech: [service.tech] } : {}),
      ...(service.build ? { code: service.build } : {}),
      evidence: service.evidence,
      confidence: 'inferred',
    };
    items.push({
      kind: 'node-missing-in-map',
      severity: known ? 'warning' : 'info',
      fingerprint: fingerprint('node-missing-in-map', file ?? service.evidence, service.name),
      message: `${file} runs ${service.name}${service.image ? ` (${service.image})` : ''}, but the map has no node for it.`,
      at: { file: file ?? service.evidence, ...(line ? { line: Number(line) } : {}) },
      suggestion: {
        file: relative(root, loaded.path) || loaded.path,
        under: 'nodes',
        yaml: `${id}: { kind: ${kind}, ${service.tech ? `tech: [${service.tech}], ` : ''}${service.build ? `code: ${service.build}, ` : ''}evidence: "${service.evidence}", confidence: inferred }`,
        add: { path: ['nodes', id], value },
      },
    });
  }

  // Evidence that points at files which are gone.
  const evidence: [(string | number)[], string][] = [];
  for (const node of graph.nodes.values()) {
    if (node.node.evidence) evidence.push([['nodes', node.id, 'evidence'], node.node.evidence]);
    for (const id of node.endpointIds) {
      const entry = graph.endpoints.get(`${node.id}.${id}`);
      if (entry?.endpoint.evidence)
        evidence.push([['nodes', node.id, 'endpoints', id, 'evidence'], entry.endpoint.evidence]);
    }
    (node.node.uses ?? []).forEach((use, i) => {
      if (use.evidence) evidence.push([['nodes', node.id, 'uses', i, 'evidence'], use.evidence]);
    });
  }
  for (const [path, value] of evidence) {
    const file = evidenceFile(value);
    if (!file || (await exists(file))) continue;
    items.push({
      kind: 'evidence-stale',
      severity: 'warning',
      fingerprint: fingerprint('evidence-stale', path.join('.'), file),
      message: `Evidence ${value} points at a file that no longer exists.`,
      node: String(path[1]),
      at: where(path),
    });
  }

  const order = { error: 0, warning: 1, info: 2 };
  items.sort(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      (a.node ?? '').localeCompare(b.node ?? '') ||
      a.message.localeCompare(b.message),
  );
  return { items, nodes: comparedNodes, routes: comparedRoutes };
}
