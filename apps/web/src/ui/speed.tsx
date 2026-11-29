import { formatMs, type SpeedStat } from '@systemscope/spec';
import type { ReactNode } from 'react';
import { Facts, Section } from './parts.tsx';
import { timeAgo } from './time.ts';

/** Within the budget, up to 25% over it, or further over. */
export const VERDICT_COLOR = { ok: 'var(--ok)', warn: 'var(--warn)', over: 'var(--err)' } as const;

export const VERDICT_WORD = {
  ok: 'within budget',
  warn: 'a little over budget',
  over: 'over budget',
} as const;

/** Where the numbers come from: "the last 8 health checks", "a latency test of 50 calls". */
export function measuredBy(stat: Pick<SpeedStat, 'count' | 'source'>): string {
  const plural = stat.count === 1 ? '' : 's';
  if (stat.source === 'latency test') return `a latency test of ${stat.count} call${plural}`;
  const what = stat.source === 'calls' ? 'call' : 'health check';
  return stat.count === 1 ? `the last ${what}` : `the last ${stat.count} ${what}s`;
}

/** "p95 12ms from the last 8 health checks; the budget is 50ms (within budget)". */
export function describeSpeed(stat: SpeedStat): string {
  const budget =
    stat.budget !== undefined
      ? `; the budget is ${formatMs(stat.budget)}${stat.verdict ? ` (${VERDICT_WORD[stat.verdict]})` : ''}`
      : '';
  return `p95 ${formatMs(stat.p95)} from ${measuredBy(stat)}${budget}`;
}

/** A small "p95 12ms", coloured by how it compares with the budget. */
export function SpeedBadge({ stat }: { stat: SpeedStat | undefined }) {
  if (!stat) return null;
  return (
    <span
      title={describeSpeed(stat)}
      className="tabular-nums"
      style={stat.verdict ? { color: VERDICT_COLOR[stat.verdict] } : undefined}
    >
      p95 {formatMs(stat.p95)}
    </span>
  );
}

/** Rows for an inspector: what was measured, against what, and how fresh it is. */
export function speedFacts(stat: SpeedStat): [string, ReactNode][] {
  return [
    [
      'p95',
      <span
        key="p95"
        className="tabular-nums"
        style={stat.verdict ? { color: VERDICT_COLOR[stat.verdict] } : undefined}
      >
        {formatMs(stat.p95)}
        {stat.verdict ? ` (${VERDICT_WORD[stat.verdict]})` : ''}
      </span>,
    ],
    ['p50', formatMs(stat.p50)],
    ['Held to', stat.budget !== undefined ? `p95 ${formatMs(stat.budget)}` : 'no budget'],
    ['Measured by', measuredBy(stat)],
    ['Last measured', timeAgo(stat.at)],
  ];
}

/** An inspector section with what was measured, shown once there is something. */
export function MeasuredSpeed({ stat }: { stat: SpeedStat | undefined }) {
  if (!stat) return null;
  return (
    <Section title="Measured speed">
      <Facts rows={speedFacts(stat)} />
    </Section>
  );
}
