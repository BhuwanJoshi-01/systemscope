/**
 * Matching paths against canonical route patterns (see routes.ts).
 * Patterns use `{}` for one segment and `{*}` for the rest of the path.
 */

function segments(path: string): string[] {
  const clean = (path.split(/[?#]/)[0] ?? '').replace(/^\/+|\/+$/g, '');
  return clean === '' ? [] : clean.split('/');
}

/** A segment pattern such as `{}-{}` or `v{}` compiled to a regex. */
function segmentRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^$()|[\]\\?*]/g, '\\$&')
    .replace(/\\?\{\\?\}|\{\}/g, '([^/]+?)');
  return new RegExp(`^${escaped}$`);
}

function segmentMatches(pattern: string, value: string): boolean {
  if (pattern === '{}') return value.length > 0;
  if (!pattern.includes('{}')) return pattern === value;
  return segmentRegex(pattern).test(value);
}

/**
 * Does a concrete path (/orders/42) match a canonical pattern (/orders/{})?
 * `{*}` matches one or more remaining segments.
 */
export function matchConcrete(pattern: string, path: string): boolean {
  const p = segments(pattern);
  const s = segments(path);
  for (let i = 0; i < p.length; i++) {
    const part = p[i] as string;
    if (part === '{*}') return s.length > i;
    const value = s[i];
    if (value === undefined || !segmentMatches(part, decodeURIComponentSafe(value))) return false;
  }
  return p.length === s.length;
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Could two canonical patterns describe the same request? A `{}` on either
 * side matches any single segment, and `{*}` matches the rest.
 */
export function patternsOverlap(a: string, b: string): boolean {
  const x = segments(a);
  const y = segments(b);
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const p = x[i];
    const q = y[i];
    // A catch-all needs at least one segment on the other side, then matches the rest.
    if (p === '{*}' || q === '{*}') return p !== undefined && q !== undefined;
    if (p === undefined || q === undefined) return false;
    if (p === q || p === '{}' || q === '{}') continue;
    if (p.includes('{}') && segmentMatches(p, q)) continue;
    if (q.includes('{}') && segmentMatches(q, p)) continue;
    return false;
  }
  return true;
}

/**
 * Matches a call path against the END of a route, for callers whose base URL
 * already contains a prefix: `/orders/{}` matches `/v1/orders/{}` with the
 * prefix `/v1`. Returns the prefix, or undefined when there is no match.
 */
export function suffixMatch(callPath: string, routePath: string): string | undefined {
  const call = segments(callPath);
  const route = segments(routePath);
  for (let skip = 0; skip <= route.length - call.length; skip++) {
    const rest = `/${route.slice(skip).join('/')}`;
    if (patternsOverlap(`/${call.join('/')}`, rest))
      return `/${route.slice(0, skip).join('/')}`.replace(/\/$/, '') || '';
  }
  return undefined;
}

/**
 * Higher means more specific: static segments beat parameters, which beat
 * catch-alls, and earlier segments weigh more.
 */
export function specificity(pattern: string): number {
  let score = 0;
  for (const part of segments(pattern)) {
    score *= 4;
    if (part === '{*}') score += 1;
    else if (part === '{}') score += 2;
    else if (part.includes('{}')) score += 2.5;
    else score += 3;
  }
  return score;
}

/** The most specific pattern that matches the path, or undefined. */
export function bestMatch(patterns: readonly string[], path: string): string | undefined {
  let best: string | undefined;
  let bestScore = -1;
  for (const pattern of patterns) {
    if (!matchConcrete(pattern, path)) continue;
    const score = specificity(pattern);
    if (score > bestScore) {
      best = pattern;
      bestScore = score;
    }
  }
  return best;
}
