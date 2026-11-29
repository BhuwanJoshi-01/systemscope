import {
  formatMs,
  type RunRecord,
  type RunStatus,
  type StepRecord,
  type StoredLatency,
} from '@systemscope/spec';
import { LoadNumbers } from '../load/LoadNumbers.tsx';
import { STATUS_COLOR } from '../runs/RunsPanel.tsx';
import { timeAgo } from '../ui/time.ts';

/** One word per state, the same on every page. */
export const STATUS_WORD: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  error: 'Could not run',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
  blocked: 'Blocked',
};

/** A coloured dot that says the state in words to screen readers. */
export function StatusMark({ status }: { status: RunStatus }) {
  return (
    <span
      role="img"
      aria-label={STATUS_WORD[status]}
      className="mt-[5px] h-2 w-2 shrink-0 rounded-full"
      style={{ background: STATUS_COLOR[status] }}
    />
  );
}

const VERDICT_COLOR = { ok: 'var(--ok)', warn: 'var(--warn)', over: 'var(--err)' } as const;

/** p50, p95 and p99 of a latency test, each against its limit. */
function LatencyNumbers({ latency }: { latency: StoredLatency }) {
  const word = latency.strict ? 'Limit' : 'Budget';
  return (
    <div className="mt-1">
      <table className="border-collapse text-[12.5px] tabular-nums">
        <thead className="text-text-3">
          <tr>
            <th className="pr-4 text-left font-medium" scope="col">
              <span className="sr-only">Percentile</span>
            </th>
            <th className="pr-4 text-right font-medium" scope="col">
              Took
            </th>
            <th className="text-right font-medium" scope="col">
              {word}
            </th>
          </tr>
        </thead>
        <tbody>
          {(['p50', 'p95', 'p99'] as const).map((key) => {
            const limit = latency.limits[key];
            const verdict = latency.verdicts[key];
            return (
              <tr key={key}>
                <th className="pr-4 text-left font-medium text-text-2" scope="row">
                  {key}
                </th>
                <td
                  className="pr-4 text-right"
                  style={verdict ? { color: VERDICT_COLOR[verdict] } : undefined}
                >
                  {formatMs(latency[key])}
                </td>
                <td className="text-right text-text-3">
                  {limit !== undefined ? formatMs(limit) : ''}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="m-0 mt-1 text-[12px] text-text-3">
        {latency.count} call{latency.count === 1 ? '' : 's'} timed
        {latency.errors > 0 ? `, ${latency.errors} failed` : ''}
      </p>
    </div>
  );
}

/** What happened in one step, in a line or two. */
function StepOutcome({ step }: { step: StepRecord }) {
  const lines: string[] = [];
  if (step.probe) {
    const { detail, target, ms, version } = step.probe;
    lines.push(
      [
        detail ?? 'answered',
        `from ${target}`,
        `in ${formatMs(ms)}`,
        version ? `version ${version}` : '',
      ]
        .filter(Boolean)
        .join(', '),
    );
  } else if (step.response && step.status === 'passed') {
    const total = step.response.timings.total;
    lines.push(
      `${step.response.status} ${step.response.statusText ?? ''}`.trim() +
        (typeof total === 'number' ? ` in ${formatMs(total)}` : ''),
    );
  }
  const tone =
    step.status === 'failed' || step.status === 'error'
      ? 'text-err'
      : step.status === 'blocked'
        ? 'text-warn'
        : 'text-text-2';
  return (
    <div className="min-w-0">
      {step.error && step.status !== 'passed' ? (
        <p className={`m-0 break-words ${tone}`}>{step.error}</p>
      ) : null}
      {lines.map((line) => (
        <p key={line} className="m-0 text-text-2">
          {line}
        </p>
      ))}
      {step.probe?.note ? <p className="m-0 text-[12px] text-text-3">{step.probe.note}</p> : null}
      {step.latency ? <LatencyNumbers latency={step.latency} /> : null}
      {step.load ? <LoadNumbers load={step.load} /> : null}
    </div>
  );
}

/** A test run: how it ended, then every step with what it found. */
export function RunDetail({ run }: { run: RunRecord }) {
  return (
    <article aria-label={`Result of ${run.test ?? run.label}`}>
      <h2 className="m-0 text-[15px] font-semibold">{run.label}</h2>
      <p className="m-0 mt-1 flex items-start gap-1.5 text-text-2">
        <StatusMark status={run.status} />
        <span>
          {STATUS_WORD[run.status]} in {run.env}
          {run.durationMs !== undefined ? `, ${formatMs(run.durationMs)}` : ''},{' '}
          {timeAgo(run.startedAt)}
        </span>
      </p>
      {run.error ? <p className="mb-0 mt-2 text-text-2">{run.error}</p> : null}
      {run.steps.length > 0 ? (
        <ol aria-label="Steps" className="m-0 mt-4 list-none space-y-3 p-0">
          {run.steps.map((step) => (
            <li key={step.id} className="flex gap-2 border-t border-line pt-3">
              <StatusMark status={step.status} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{step.label}</span>
                  {step.node ? <code className="text-[12px] text-text-3">{step.node}</code> : null}
                </div>
                <StepOutcome step={step} />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </article>
  );
}
