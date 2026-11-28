import type { Budget, HttpMethod } from '@systemscope/spec';
import { formatMs, toMs } from '@systemscope/spec';
import type { ReactNode } from 'react';

/** A titled block in a panel. The heading is plain sentence case, never shouted. */
export function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-line py-3 first:border-t-0 first:pt-0">
      <h3 className="m-0 mb-2 flex items-baseline gap-1.5 text-[12.5px] font-semibold text-text-2">
        {title}
        {count !== undefined && <span className="font-normal text-text-3">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

/** Label and value rows. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (shown.length === 0) return null;
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
      {shown.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-text-3">{label}</dt>
          <dd className="m-0 min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A section of label/value rows that disappears when every value is empty. */
export function FactsSection({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (shown.length === 0) return null;
  return (
    <Section title={title}>
      <Facts rows={shown} />
    </Section>
  );
}

const METHOD_COLORS: Record<string, string> = {
  GET: 'var(--info)',
  POST: 'var(--ok)',
  PUT: 'var(--warn)',
  PATCH: 'var(--warn)',
  DELETE: 'var(--err)',
};

/** An HTTP method in its usual colour. */
export function MethodBadge({ method }: { method: HttpMethod | string }) {
  const color = METHOD_COLORS[method] ?? 'var(--text-3)';
  return (
    <span
      className="inline-block w-[3.6rem] shrink-0 font-mono text-[11px] font-semibold"
      style={{ color }}
    >
      {method}
    </span>
  );
}

/** A small rounded tag. */
export function Tag({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'warn';
}) {
  const tones = {
    neutral: 'border-line text-text-2',
    accent: 'border-accent/50 text-accent',
    warn: 'border-warn/50 text-warn',
  };
  return (
    <span className={`inline-flex items-center rounded border px-1.5 text-[11px] ${tones[tone]}`}>
      {tone === 'neutral' ? children : children}
    </span>
  );
}

/** "p95 under 250ms, errors under 1%" */
export function describeBudget(budget: Budget | undefined): string | undefined {
  if (!budget) return undefined;
  const parts: string[] = [];
  for (const key of ['p50', 'p95', 'p99'] as const) {
    const value = budget[key];
    if (value !== undefined) parts.push(`${key} under ${formatMs(toMs(value))}`);
  }
  if (budget.total !== undefined) parts.push(`total under ${formatMs(toMs(budget.total))}`);
  if (budget.errorRate !== undefined) {
    const rate =
      typeof budget.errorRate === 'number' ? `${budget.errorRate * 100}%` : budget.errorRate;
    parts.push(`errors under ${rate}`);
  }
  return parts.join(', ') || undefined;
}
