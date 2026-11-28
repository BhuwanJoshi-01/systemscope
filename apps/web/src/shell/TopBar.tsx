import { Play } from 'lucide-react';
import type { ReactNode } from 'react';

interface TopBarProps {
  name: string;
  /** Shown next to the name, for example the manifest file. */
  detail?: string;
  status?: ReactNode;
}

/** Project name on the left; actions that affect the whole system on the right. */
export function TopBar({ name, detail, status }: TopBarProps) {
  return (
    <header className="flex h-12 items-center gap-3 border-b border-line bg-panel px-4">
      <Logo />
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate text-[15px] font-semibold">{name}</span>
        {detail && <code className="truncate text-xs text-text-3">{detail}</code>}
      </div>
      <div className="ml-auto flex items-center gap-3">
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
      </div>
    </header>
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
