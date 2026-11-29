import { formatMs, type RunStatus } from '@systemscope/spec';
import { useRuns } from '../api/runs.ts';
import { hrefFor, useRoute } from '../router.ts';
import { timeAgo } from '../ui/time.ts';

/**
 * One colour per state, the same everywhere a run appears and on the map: red when something
 * failed or could not run, amber when a guard said no.
 */
export const STATUS_COLOR: Record<RunStatus, string> = {
  queued: 'var(--text-3)',
  running: 'var(--info)',
  passed: 'var(--ok)',
  failed: 'var(--err)',
  error: 'var(--err)',
  cancelled: 'var(--text-3)',
  skipped: 'var(--text-3)',
  blocked: 'var(--warn)',
};

/** Recent runs from the Console, tests and agents. A run opens in the Console's answer pane. */
export function RunsPanel() {
  const runs = useRuns(true);
  const navigate = useRoute((s) => s.navigate);
  if (runs.isLoading) return <p className="m-0 px-4 py-3 text-text-3">Loading runs…</p>;
  if (!runs.data || runs.data.length === 0) {
    return (
      <p className="m-0 px-4 py-3 text-text-3">
        No runs yet. Send a request from the Console and it appears here.
      </p>
    );
  }
  return (
    <table className="w-full border-collapse text-[12.5px]">
      <thead className="sticky top-0 bg-panel text-left text-text-3">
        <tr>
          <th className="px-4 py-1.5 font-medium">Status</th>
          <th className="px-2 py-1.5 font-medium">What</th>
          <th className="px-2 py-1.5 font-medium">Environment</th>
          <th className="px-2 py-1.5 text-right font-medium">Time</th>
          <th className="px-4 py-1.5 text-right font-medium">When</th>
        </tr>
      </thead>
      <tbody>
        {runs.data.map((run) => {
          // Test runs have many steps: the Tests page shows them all. Calls open in the Console.
          const href = run.kind === 'test' ? `/tests?run=${run.id}` : `/console?run=${run.id}`;
          return (
            <tr key={run.id} className="border-t border-line hover:bg-raised">
              <td className="px-4 py-1">
                <span
                  className="flex items-center gap-1.5"
                  style={{ color: STATUS_COLOR[run.status] }}
                >
                  <span
                    aria-hidden
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ background: STATUS_COLOR[run.status] }}
                  />
                  {run.status}
                </span>
              </td>
              <td className="max-w-[28rem] truncate px-2 py-1">
                <a
                  href={hrefFor(href)}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                      return;
                    event.preventDefault();
                    navigate(href);
                  }}
                  className="text-text no-underline hover:underline"
                >
                  {run.label}
                </a>
              </td>
              <td className="px-2 py-1 text-text-2">{run.env}</td>
              <td className="px-2 py-1 text-right tabular-nums text-text-2">
                {run.durationMs !== undefined ? formatMs(run.durationMs) : ''}
              </td>
              <td className="px-4 py-1 text-right text-text-3">{timeAgo(run.startedAt)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
