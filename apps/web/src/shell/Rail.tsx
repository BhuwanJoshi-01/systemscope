import {
  FlaskConical,
  Gauge,
  Layers,
  type LucideIcon,
  Network,
  Route,
  Settings,
  SquareTerminal,
  TriangleAlert,
  Workflow,
} from 'lucide-react';
import { hrefFor, PAGES, type PageId, useRoute } from '../router.ts';

const ICONS: Record<PageId, LucideIcon> = {
  map: Network,
  endpoints: Route,
  console: SquareTerminal,
  flows: Workflow,
  tests: FlaskConical,
  load: Gauge,
  stack: Layers,
  issues: TriangleAlert,
  settings: Settings,
};

/** The page navigation down the left edge. */
export function Rail() {
  const page = useRoute((s) => s.page);
  const navigate = useRoute((s) => s.navigate);
  return (
    <nav
      aria-label="Pages"
      className="flex w-14 flex-col items-center gap-1 border-r border-line bg-panel py-2"
    >
      {PAGES.map((p) => {
        const Icon = ICONS[p.id];
        const active = p.id === page;
        return (
          <a
            key={p.id}
            href={hrefFor(p.path)}
            title={p.label}
            aria-label={p.label}
            aria-current={active ? 'page' : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              navigate(p.path);
            }}
            className={`group relative flex h-10 w-10 items-center justify-center rounded-md transition-colors ${
              active ? 'bg-raised text-accent' : 'text-text-3 hover:bg-raised hover:text-text'
            } ${p.id === 'settings' ? 'mt-auto' : ''}`}
          >
            {active && (
              <span className="absolute -left-2 h-5 w-0.5 rounded-full bg-accent" aria-hidden />
            )}
            <Icon size={18} strokeWidth={1.75} />
          </a>
        );
      })}
    </nav>
  );
}
