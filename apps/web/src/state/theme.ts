import { create } from 'zustand';

export type ThemePreference = 'dark' | 'light' | 'system';
export type Theme = 'dark' | 'light';

/** The same key as public/theme.js, which applies the theme before the first paint. */
export const THEME_KEY = 'systemscope.theme';

export function resolveTheme(preference: ThemePreference, systemIsLight: boolean): Theme {
  if (preference === 'system') return systemIsLight ? 'light' : 'dark';
  return preference;
}

export function parsePreference(saved: string | null | undefined): ThemePreference {
  return saved === 'light' || saved === 'system' ? saved : 'dark';
}

const lightQuery = () =>
  typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: light)');

function readPreference(): ThemePreference {
  try {
    return parsePreference(window.localStorage.getItem(THEME_KEY));
  } catch {
    return 'dark';
  }
}

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

interface ThemeState {
  preference: ThemePreference;
  /** What is on screen now. */
  theme: Theme;
  setPreference(preference: ThemePreference): void;
  /** Switches between dark and light, leaving "match my system" behind. */
  toggle(): void;
}

/** The colour theme. Dark by default; the choice is kept in this browser only. */
export const useTheme = create<ThemeState>((set, get) => {
  const preference = typeof window === 'undefined' ? 'dark' : readPreference();
  return {
    preference,
    theme: resolveTheme(preference, lightQuery()?.matches ?? false),
    setPreference(next) {
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch {
        // Storage can be blocked; the choice then lasts until the tab closes.
      }
      const theme = resolveTheme(next, lightQuery()?.matches ?? false);
      apply(theme);
      set({ preference: next, theme });
    },
    toggle() {
      get().setPreference(get().theme === 'dark' ? 'light' : 'dark');
    },
  };
});

if (typeof window !== 'undefined') {
  apply(useTheme.getState().theme);
  lightQuery()?.addEventListener('change', (event) => {
    if (useTheme.getState().preference !== 'system') return;
    const theme: Theme = event.matches ? 'light' : 'dark';
    apply(theme);
    useTheme.setState({ theme });
  });
}
