import { formatMs, type StoredLoad } from '@systemscope/spec';
import { TriangleAlert } from 'lucide-react';

const VERDICT_COLOR = { ok: 'var(--ok)', warn: 'var(--warn)', over: 'var(--err)' } as const;
const VERDICT_WORD = { ok: 'within it', warn: 'near it', over: 'over it' } as const;

const count = (value: number) => Math.round(value).toLocaleString('en');
const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;

/**
 * How a load run went: what it sent and what came back, its timings against what it was held to,
 * and anything that makes the numbers less sure.
 */
export function LoadNumbers({ load }: { load: StoredLoad }) {
  const word = load.strict ? 'Limit' : 'Budget';
  // A share of the calls that finished, as the runner judged it.
  const failedShare = load.done > 0 ? load.errors / load.done : 0;
  const rows: { key: string; took: string; limit?: string; verdict?: 'ok' | 'warn' | 'over' }[] = [
    ...(['p50', 'p95', 'p99'] as const).flatMap((key) => {
      const took = load[key];
      if (took === undefined) return [];
      const limit = load.limits?.[key];
      const verdict = load.verdicts?.[key];
      return [
        {
          key,
          took: formatMs(took),
          ...(limit !== undefined ? { limit: formatMs(limit) } : {}),
          ...(verdict ? { verdict } : {}),
        },
      ];
    }),
    ...(load.max !== undefined ? [{ key: 'slowest', took: formatMs(load.max) }] : []),
    {
      key: 'failed',
      took: percent(failedShare),
      limit: load.limits?.errorRate !== undefined ? percent(load.limits.errorRate) : 'none',
      ...(load.verdicts?.errorRate
        ? { verdict: load.verdicts.errorRate }
        : { verdict: load.errors > 0 ? ('over' as const) : ('ok' as const) }),
    },
  ];
  return (
    <div className="mt-1" data-testid="load-numbers">
      <p className="m-0 text-[12.5px] text-text-2">
        {count(load.sent)} sent, {count(load.done)} answered, {count(load.errors)} failed
        {load.dropped > 0 ? `, ${count(load.dropped)} dropped while every slot was busy` : ''}.{' '}
        {count(load.throughput)} answered a second on average over {formatMs(load.durationMs)}.
      </p>
      <table className="mt-2 border-collapse text-[12.5px] tabular-nums">
        <thead className="text-text-3">
          <tr>
            <th className="pr-4 text-left font-medium" scope="col">
              <span className="sr-only">Measure</span>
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
          {rows.map((row) => (
            <tr key={row.key}>
              <th className="pr-4 text-left font-medium text-text-2" scope="row">
                {row.key}
              </th>
              <td
                className="pr-4 text-right"
                style={row.verdict ? { color: VERDICT_COLOR[row.verdict] } : undefined}
              >
                {row.took}
                {row.verdict && row.limit !== undefined ? (
                  <span className="sr-only">, {VERDICT_WORD[row.verdict]}</span>
                ) : null}
              </td>
              <td className="text-right text-text-3">{row.limit ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(load.warnings ?? []).map((warning) => (
        <p key={warning} className="m-0 mt-2 flex items-start gap-1.5 text-[12.5px] text-text-2">
          <TriangleAlert size={13} aria-hidden className="mt-[2px] shrink-0 text-warn" />
          {warning}
        </p>
      ))}
    </div>
  );
}
