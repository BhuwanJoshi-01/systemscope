import { create } from 'zustand';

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

interface RouteState {
  page: PageId;
  search: URLSearchParams;
  navigate(path: string): void;
}

const current = () =>
  typeof window === 'undefined'
    ? { page: 'map' as PageId, search: new URLSearchParams() }
    : {
        page: pageFor(window.location.pathname),
        search: new URLSearchParams(window.location.search),
      };

/**
 * A tiny router: the page comes from the URL path, so links can be shared and
 * the back button works. The runner serves index.html for every page path.
 */
export const useRoute = create<RouteState>((set) => ({
  ...current(),
  navigate(path) {
    if (path === `${window.location.pathname}${window.location.search}`) return;
    window.history.pushState(null, '', path);
    set(current());
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => useRoute.setState(current()));
}
