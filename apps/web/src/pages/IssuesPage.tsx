import { type Graph, type Issue, SEVERITIES, type Severity } from '@systemscope/spec';
import { useState } from 'react';
import { useSelection } from '../state/selection.ts';
import { EmptyState } from './EmptyState.tsx';

type StatusFilter = 'open' | 'all';

const SEVERITY_COLOR: Record<Severity, string> = {
  critical: 'var(--err)',
  high: 'var(--err)',
  medium: 'var(--warn)',
  low: 'var(--text-3)',
};

const SEVERITY_TITLE: Record<Severity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

/** Issues grouped by severity, worst first. Resolved ones only when asked for. */
export function groupIssues(
  issues: Record<string, Issue>,
  status: StatusFilter,
): { severity: Severity; issues: [string, Issue][] }[] {
  const shown = Object.entries(issues).filter(
    ([, issue]) => status === 'all' || issue.status !== 'resolved',
  );
  return SEVERITIES.map((severity) => ({
    severity,
    issues: shown
      .filter(([, issue]) => issue.severity === severity)
      .sort(([, a], [, b]) => a.title.localeCompare(b.title)),
  })).filter((group) => group.issues.length > 0);
}

/** Known risks, pinned to the parts of the system they affect. */
export function IssuesPage({ graph, issues }: { graph: Graph; issues: Record<string, Issue> }) {
  const select = useSelection((s) => s.select);
  const [status, setStatus] = useState<StatusFilter>('open');
  const groups = groupIssues(issues, status);
  const total = Object.keys(issues).length;

  if (total === 0) {
    return (
      <EmptyState title="No known issues">
        Record risks you know about under <code className="text-text">issues</code> in the manifest.
        They show up here and as badges on the map.
      </EmptyState>
    );
  }

  return (
    <div className="h-full overflow-auto px-6 py-5">
      <div className="flex items-center gap-3">
        <h1 className="m-0 text-[15px] font-semibold">Issues</h1>
        <label className="ml-auto flex items-center gap-1.5 text-text-2">
          <input
            type="checkbox"
            checked={status === 'all'}
            onChange={(e) => setStatus(e.target.checked ? 'all' : 'open')}
          />
          Show resolved
        </label>
      </div>
      {groups.length === 0 && <p className="text-text-3">Every known issue is resolved.</p>}
      {groups.map((group) => (
        <section key={group.severity} className="mt-5">
          <h2
            className="m-0 mb-2 flex items-center gap-2 text-[13px] font-semibold"
            style={{ color: SEVERITY_COLOR[group.severity] }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ background: SEVERITY_COLOR[group.severity] }}
            />
            {SEVERITY_TITLE[group.severity]}
            <span className="font-normal text-text-3">{group.issues.length}</span>
          </h2>
          <ul className="m-0 list-none space-y-2 p-0">
            {group.issues.map(([id, issue]) => (
              <li key={id} className="max-w-[80ch] rounded-lg border border-line bg-panel p-3">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-semibold">{issue.title}</span>
                  {issue.kind && <span className="text-text-3">{issue.kind}</span>}
                  <span className="ml-auto text-text-3">{issue.status ?? 'open'}</span>
                </div>
                {issue.summary && <p className="mb-0 mt-1 text-text-2">{issue.summary}</p>}
                {issue.next && (
                  <p className="mb-0 mt-1">
                    <span className="text-text-3">Next step: </span>
                    {issue.next}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {issue.nodes.map((nodeId) => (
                    <button
                      key={nodeId}
                      type="button"
                      onClick={() => select({ kind: 'node', id: nodeId })}
                      className="rounded border border-line px-1.5 text-[11.5px] text-text-2 hover:border-line-strong hover:text-text"
                    >
                      {graph.nodes.get(nodeId)?.label ?? nodeId}
                    </button>
                  ))}
                  {(issue.endpoints ?? []).map((ref) => (
                    <button
                      key={ref}
                      type="button"
                      onClick={() => select({ kind: 'endpoint', id: ref })}
                      className="rounded border border-line px-1.5 font-mono text-[11px] text-text-2 hover:border-line-strong hover:text-text"
                    >
                      {ref}
                    </button>
                  ))}
                  {issue.evidence && (
                    <code className="ml-auto text-[11px] text-text-3">{issue.evidence}</code>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
