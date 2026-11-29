import { create } from 'zustand';
import { holdsSnapshot } from './snapshot/element.ts';

/** The pages of the app, in the order the rail shows them. */
export const PAGES = [
  { path: '/', id: 'map', label: 'Map' },
  { path: '/endpoints', id: 'endpoints', label: 'Endpoints' },
  { path: '/console', id: 'console', label: 'Console' },
  { path: '/flows', id: 'flows', label: 'Flows' },
  { path: '/tests', id: 'tests', label: 'Tests' },
  { path: '/load', id: 'load', label: 'Load' },
  { path: '/stack', id: 'stack', label: 'Stack' },
  { path: '/issues', id: 'issues', label: 'Issues' },
  { path: '/settings', id: 'settings', label: 'Settings' },
] as const;

export type PageId = (typeof PAGES)[number]['id'];

/** The page for a path; unknown paths show the map. */
export function pageFor(pathname: string): PageId {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return PAGES.find((p) => p.path === clean)?.id ?? 'map';
}

/**
 * Where a page's own address lives. A runner serves index.html at every page path, so pages use
 * the path itself: `/endpoints?id=x`. A static export is files on someone else's host, which
 * knows no page paths, so there pages live after the hash: `#/endpoints?id=x`.
 */
export type RouteMode = 'path' | 'hash';

type Place = Pick<Location, 'pathname' | 'search' | 'hash'>;

/** The page path and query a location stands for. */
export function locate(mode: RouteMode, place: Place): { pathname: string; search: string } {
  if (mode === 'path') return { pathname: place.pathname, search: place.search };
  const inner = place.hash.replace(/^#/, '') || '/';
  const query = inner.indexOf('?');
  return query === -1
    ? { pathname: inner, search: '' }
    : { pathname: inner.slice(0, query), search: inner.slice(query) };
}

/** The address of an app path such as `/console?endpoint=x`. */
export function addressOf(mode: RouteMode, path: string): string {
  return mode === 'path' ? path : `#${path}`;
}

/** Pages live after the hash only in a page that holds its own map. */
const MODE: RouteMode =
  typeof document !== 'undefined' && holdsSnapshot(document) ? 'hash' : 'path';

/** The address for a link to an app path, so it also opens in a new tab. */
export function hrefFor(path: string): string {
  return addressOf(MODE, path);
}

interface RouteState {
  page: PageId;
  search: URLSearchParams;
  navigate(path: string): void;
}

const current = () => {
  if (typeof window === 'undefined')
    return { page: 'map' as PageId, search: new URLSearchParams() };
  const { pathname, search } = locate(MODE, window.location);
  return { page: pageFor(pathname), search: new URLSearchParams(search) };
};

/** The app path and query on screen now, as `navigate` takes them. */
const here = () => {
  const { pathname, search } = locate(MODE, window.location);
  return `${pathname}${search}`;
};

/**
 * A tiny router: the page comes from the address, so links can be shared and the back button
 * works. The runner serves index.html for every page path; a static export routes by hash.
 */
export const useRoute = create<RouteState>((set) => ({
  ...current(),
  navigate(path) {
    if (path === here()) return;
    window.history.pushState(null, '', addressOf(MODE, path));
    set(current());
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => useRoute.setState(current()));
  // Someone typing a new hash, or a plain link to one, moves without a pushState.
  window.addEventListener('hashchange', () => useRoute.setState(current()));
}
