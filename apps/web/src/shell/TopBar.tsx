import { Moon, Play, Search, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { PALETTE_SHORTCUT, usePalette } from '../state/palette.ts';
import { useTheme } from '../state/theme.ts';

interface TopBarProps {
  name: string;
  /** Shown next to the name, for example the manifest file. */
  detail?: string;
  status?: ReactNode;
  /** Controls for the whole workspace, such as the environment picker. */
  controls?: ReactNode;
}

/** Project name on the left; actions that affect the whole system on the right. */
export function TopBar({ name, detail, status, controls }: TopBarProps) {
  return (
    <header className="flex h-12 items-center gap-3 border-b border-line bg-panel px-4">
      <Logo />
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate text-[15px] font-semibold">{name}</span>
        {detail && <code className="truncate text-xs text-text-3">{detail}</code>}
      </div>
      <SearchButton />
      <div className="ml-auto flex items-center gap-3">
        {controls}
        {status}
        <button
          type="button"
          disabled
          title="Run every health and smoke test (available once tests can run)"
          className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 font-medium text-accent-text disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Play size={14} strokeWidth={2.25} />
          Run smoke tests
        </button>
        <ThemeToggle />
      </div>
    </header>
  );
}

function SearchButton() {
  const setOpen = usePalette((s) => s.setOpen);
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label="Search"
      aria-keyshortcuts="Control+K Meta+K"
      className="ml-4 hidden h-8 w-60 items-center gap-2 rounded-md border border-line bg-bg px-2.5 text-text-3 hover:border-line-strong hover:text-text-2 md:flex"
    >
      <Search size={14} aria-hidden />
      <span className="flex-1 text-left">Search</span>
      <kbd className="font-sans text-[11px]">{PALETTE_SHORTCUT}</kbd>
    </button>
  );
}

function ThemeToggle() {
  const theme = useTheme((s) => s.theme);
  const toggle = useTheme((s) => s.toggle);
  const label = `Switch to the ${theme === 'dark' ? 'light' : 'dark'} theme`;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className="grid h-8 w-8 place-items-center rounded-md text-text-2 hover:bg-raised hover:text-text"
    >
      {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}

/** Three linked nodes: the smallest possible architecture map. */
function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden className="shrink-0 text-accent">
      <path
        d="M6 7.5 L16 7.5 M6 7.5 L11 16"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        opacity="0.7"
      />
      <rect x="2" y="4.5" width="6" height="6" rx="1.5" fill="currentColor" />
      <rect
        x="14"
        y="4.5"
        width="6"
        height="6"
        rx="1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <rect
        x="8"
        y="13"
        width="6"
        height="6"
        rx="3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}
