import type { ScanCall, ScanRoute } from '@systemscope/spec';

/** A call matched with the route that answers it. */
export interface CallLink {
  call: ScanCall;
  route: ScanRoute;
  /**
   * `exact` when the paths are the same; `suffix` when one ends with the other: a prefix sits in
   * the call's base (`${API_URL}` is `…/api`), or a proxy takes it off on the way.
   */
  match: 'exact' | 'suffix';
}

const parts = (canonical: string) => canonical.split('/').filter(Boolean);
const isParam = (segment: string) => segment.startsWith('{');

/**
 * How well a call's segments fit a route's, position by position: an equal segment scores 2, a
 * value the call writes out where the route has a parameter scores 1, a route catch-all takes the
 * rest. Undefined when they do not fit, or when no written-out segment is equal.
 */
function fit(route: readonly string[], call: readonly string[]): number | undefined {
  let score = 0;
  let equal = 0;
  for (let i = 0; i < route.length; i++) {
    const own = route[i] ?? '';
    if (own === '{*}') return equal > 0 || i > 0 ? score + 1 : undefined;
    const given = call[i];
    if (given === undefined) return undefined;
    if (own === given && !isParam(own)) {
      score += 2;
      equal += 1;
    } else if (isParam(own)) score += 1;
    else return undefined;
  }
  return route.length === call.length && equal > 0 ? score : undefined;
}

/**
 * Matches each call with the routes that answer it: the same method (or one that answers every
 * method), and paths that fit segment by segment, or whose ends fit: a prefix may sit in the
 * call's base, or a proxy may take it off. The best fit wins, and a call can match routes in
 * several places.
 */
export function linkCalls(routes: readonly ScanRoute[], calls: readonly ScanCall[]): CallLink[] {
  const links: CallLink[] = [];
  for (const call of calls) {
    const given = parts(call.canonical);
    let best: CallLink[] = [];
    let bestScore = 0;
    for (const route of routes) {
      if (route.method !== 'ALL' && call.method !== 'ALL' && route.method !== call.method) continue;
      const own = parts(route.canonical);
      let score = 0;
      let match: CallLink['match'] = 'suffix';
      const whole = fit(own, given);
      if (whole !== undefined) {
        score = 1000 + whole;
        match = 'exact';
      } else if (own.length > given.length) {
        score = fit(own.slice(own.length - given.length), given) ?? 0;
      } else if (given.length > own.length) {
        score = fit(own, given.slice(given.length - own.length)) ?? 0;
      }
      if (score === 0 || score < bestScore) continue;
      if (score > bestScore) {
        best = [];
        bestScore = score;
      }
      best.push({ call, route, match });
    }
    links.push(...best);
  }
  return links;
}

/** A link that says one part calls another. */
export interface CrossLink<Owner> {
  link: CallLink;
  from: Owner;
  to: Owner;
  /** True when several parts answer the call alike and its base named this one: a guess. */
  named: boolean;
}

/** Words in a base that say nothing about which part it means. */
const VAGUE = new Set([
  'url',
  'uri',
  'urls',
  'base',
  'host',
  'hosts',
  'env',
  'http',
  'https',
  'endpoint',
  'endpoints',
  'origin',
  'root',
  'server',
  'service',
  'services',
  'process',
  'import',
  'meta',
  'vite',
  'next',
  'public',
  'config',
  'settings',
  'window',
  'location',
  'prefix',
  'path',
  'the',
]);

/** The words of a name: `searchUrl`, `SEARCH_URL` and `services/search` all say `search`. */
function wordsOf(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !VAGUE.has(word));
}

/** Two words agree when one starts the other: `reco` and `recommend`, `search` and `search`. */
const agree = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/** The one part, of those that answer a call alike, that the call's base names. */
function namedBy<Owner>(
  base: string | undefined,
  candidates: readonly Owner[],
  namesOf: (owner: Owner) => readonly string[],
): Owner | undefined {
  const said = wordsOf(base ?? '');
  if (said.length === 0) return undefined;
  const hits = candidates.filter((candidate) =>
    namesOf(candidate).some((name) =>
      wordsOf(name).some((word) => said.some((other) => agree(word, other))),
    ),
  );
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * The links that show one part calling another. When the best fits of a call are routes of
 * several parts, its base may name one of them: `${env.searchUrl}/query` goes to the search
 * service even when the recommendations service has `/query` too, as a guess. Otherwise it draws no
 * arrow: a smoke script calling its own service's `/health` would be taken for a call to every
 * other service with one, and a wrong arrow is worse than a missing one, which a person adds.
 * `namesOf` gives the names of a part: its id, its folder.
 */
export function crossLinks<Owner>(
  links: readonly CallLink[],
  ownerOf: (file: string) => Owner | undefined,
  namesOf: (owner: Owner) => readonly string[] = () => [],
): CrossLink<Owner>[] {
  const byCall = new Map<ScanCall, CallLink[]>();
  for (const link of links) {
    const same = byCall.get(link.call);
    if (same) same.push(link);
    else byCall.set(link.call, [link]);
  }
  const file = (evidence: string) => evidence.replace(/:\d+$/, '');
  const result: CrossLink<Owner>[] = [];
  for (const [call, fits] of byCall) {
    const from = ownerOf(file(call.evidence));
    if (from === undefined) continue;
    const owners = fits.map((link) => ownerOf(file(link.route.evidence)));
    const targets = [...new Set(owners)];
    const known = targets.filter((owner): owner is Owner => owner !== undefined);
    const named = targets.length > 1 ? namedBy(call.base, known, namesOf) : undefined;
    const to = targets.length === 1 ? targets[0] : named;
    if (to === undefined || to === from) continue;
    fits.forEach((link, i) => {
      if (owners[i] === to) result.push({ link, from, to, named: named !== undefined });
    });
  }
  return result;
}

/** One arrow between folders of the project, with the calls that show it. */
export interface FolderLink {
  from: string;
  to: string;
  protocol: ScanCall['protocol'];
  /** The first call that shows it. */
  evidence: string;
  /** Confirmed when a confirmed call matches a confirmed route exactly. */
  confidence: 'confirmed' | 'inferred';
  calls: number;
}

/**
 * The arrows between folders that calls show: each call's folder uses the folder whose routes
 * answer it. Calls inside one folder, such as a Next.js page calling its own API, are no arrow,
 * and neither are calls that could go to several folders (see `crossLinks`).
 */
export function folderLinks(
  links: readonly CallLink[],
  ownerOf: (file: string) => string | undefined,
): FolderLink[] {
  const arrows = new Map<string, FolderLink>();
  for (const { link, from, to, named } of crossLinks(links, ownerOf, (folder) => [folder])) {
    const key = `${from}\0${to}\0${link.call.protocol}`;
    const sure =
      !named &&
      link.match === 'exact' &&
      link.call.confidence === 'confirmed' &&
      link.route.confidence === 'confirmed';
    const arrow = arrows.get(key);
    if (arrow) {
      arrow.calls += 1;
      if (sure) arrow.confidence = 'confirmed';
    } else {
      arrows.set(key, {
        from,
        to,
        protocol: link.call.protocol,
        evidence: link.call.evidence,
        confidence: sure ? 'confirmed' : 'inferred',
        calls: 1,
      });
    }
  }
  return [...arrows.values()].sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      a.protocol.localeCompare(b.protocol),
  );
}
