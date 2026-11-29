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

/** Whether `path` ends with `tail` on a segment boundary, with a real segment in `tail`. */
function endsWith(path: string, tail: string): boolean {
  if (tail === '/' || !path.endsWith(tail)) return false;
  return tail.split('/').some((segment) => segment !== '' && !segment.startsWith('{'));
}

const segments = (path: string) => path.split('/').filter(Boolean).length;

/**
 * Matches each call with the routes that answer it: the same method (or one that answers every
 * method), and the same path, or one ending with the other. An exact match beats a suffix one,
 * and a longer shared end beats a shorter; a call can match routes in several places.
 */
export function linkCalls(routes: readonly ScanRoute[], calls: readonly ScanCall[]): CallLink[] {
  const links: CallLink[] = [];
  for (const call of calls) {
    let best: CallLink[] = [];
    let bestScore = 0;
    for (const route of routes) {
      if (route.method !== 'ALL' && call.method !== 'ALL' && route.method !== call.method) continue;
      let score = 0;
      let match: CallLink['match'] = 'suffix';
      if (route.canonical === call.canonical) {
        score = 1000 + segments(route.canonical);
        match = 'exact';
      } else if (endsWith(route.canonical, call.canonical)) score = segments(call.canonical);
      else if (endsWith(call.canonical, route.canonical)) score = segments(route.canonical);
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
 * The arrows between folders that calls show: each call's folder uses each folder whose routes
 * answer it. Calls inside one folder, such as a Next.js page calling its own API, are no arrow.
 */
export function folderLinks(
  links: readonly CallLink[],
  ownerOf: (file: string) => string | undefined,
): FolderLink[] {
  const arrows = new Map<string, FolderLink>();
  for (const link of links) {
    const from = ownerOf(link.call.evidence.replace(/:\d+$/, ''));
    const to = ownerOf(link.route.evidence.replace(/:\d+$/, ''));
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${from}\0${to}\0${link.call.protocol}`;
    const sure =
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
