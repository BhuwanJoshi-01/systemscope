import { ChevronDown, ChevronUp, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Rail } from './Rail.tsx';
import { TopBar } from './TopBar.tsx';

interface ShellProps {
  name: string;
  detail?: string;
  /** Connection status shown in the top bar. */
  status?: ReactNode;
  /** The page itself. */
  children: ReactNode;
  /** Details of whatever is selected; the panel collapses to a thin rail. */
  inspector?: ReactNode;
  /** Runs, console and logs. */
  bottom?: ReactNode;
  /** A message about the whole workspace, shown above the page (for example manifest errors). */
  notice?: ReactNode;
  /** Workspace controls in the top bar. */
  controls?: ReactNode;
  /** The top bar's main action. */
  action?: ReactNode;
}

/**
 * The frame around every page:
 *
 *   top bar
 *   rail | page                         | inspector
 *        | bottom panel (runs, console)  |
 */
export function Shell({
  name,
  detail,
  status,
  children,
  inspector,
  bottom,
  notice,
  controls,
  action,
}: ShellProps) {
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [bottomOpen, setBottomOpen] = useState(false);
  return (
    <div className="grid h-full grid-rows-[auto_1fr] overflow-hidden">
      <TopBar name={name} detail={detail} status={status} controls={controls} action={action} />
      <div className="flex min-h-0">
        <Rail />
        <div className="flex min-w-0 flex-1 flex-col">
          {notice}
          <main className="relative min-h-0 flex-1 overflow-hidden">{children}</main>
          {bottom !== undefined && (
            <section aria-label="Runs" className="border-t border-line bg-panel">
              <button
                type="button"
                onClick={() => setBottomOpen((open) => !open)}
                aria-expanded={bottomOpen}
                className="flex h-9 w-full items-center gap-2 px-4 text-text-2 hover:text-text"
              >
                {bottomOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                Runs
              </button>
              {bottomOpen && (
                <div className="h-56 overflow-auto border-t border-line">{bottom}</div>
              )}
            </section>
          )}
        </div>
        {inspector !== undefined && (
          <aside
            aria-label="Inspector"
            className={`flex shrink-0 flex-col border-l border-line bg-panel transition-[width] duration-150 ${
              inspectorOpen ? 'w-[360px]' : 'w-11'
            }`}
          >
            <button
              type="button"
              onClick={() => setInspectorOpen((open) => !open)}
              aria-expanded={inspectorOpen}
              aria-label={inspectorOpen ? 'Collapse the inspector' : 'Expand the inspector'}
              className="flex h-10 items-center justify-center self-end px-3 text-text-3 hover:text-text"
            >
              {inspectorOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
            {inspectorOpen && (
              <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">{inspector}</div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
