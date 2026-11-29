import { formatMs, type LoadSecondSummary } from '@systemscope/spec';
import { TriangleAlert } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { bySecond, linePath, nearestSecond, niceCeil, scale, secondTicks, ticks } from './chart.ts';

const PLOT = 120;
const TOP = 12;
const LEFT = 48;
const RIGHT = 16;
const AXIS = 22;

/** The width an element is given, kept up to date as the page resizes. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

interface Series {
  name: string;
  color: string;
  values: (number | undefined)[];
  /** How a value reads in the legend and tooltip. */
  format: (value: number) => string;
}

interface FrameProps {
  title: string;
  series: Series[];
  max: number;
  tick: (value: number) => string;
  /** Counts take whole-number ticks. */
  whole?: boolean;
  reference?: { value: number; label: string };
  slots: (LoadSecondSummary | undefined)[];
  domain: number;
  width: number;
  hover: number | undefined;
  onHover: (second: number | undefined) => void;
  /** Said in the middle of the plot while it has nothing to show. */
  empty?: string;
}

/** One chart: its title, its legend with the latest or hovered values, and its plot. */
function Frame({
  title,
  series,
  max,
  tick,
  whole = false,
  reference,
  slots,
  domain,
  width,
  hover,
  onHover,
  empty,
}: FrameProps) {
  const plotWidth = Math.max(0, width - LEFT - RIGHT);
  const x = scale([0, domain], [LEFT, LEFT + plotWidth]);
  const y = scale([0, max], [TOP + PLOT, TOP]);
  const center = (index: number) => x(index + 0.5);
  const shown = hover ?? slots.length - 1;
  const last = (values: (number | undefined)[]) => {
    for (let index = values.length - 1; index >= 0; index--) {
      const value = values[index];
      if (value !== undefined) return { index, value };
    }
    return undefined;
  };
  return (
    <figure className="m-0">
      <figcaption className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12.5px]">
        <span className="font-semibold text-text">{title}</span>
        {series.map((each) => {
          const value = each.values[shown];
          return (
            <span key={each.name} className="flex items-center gap-1.5 text-text-3">
              <span aria-hidden className="h-0.5 w-3 rounded" style={{ background: each.color }} />
              {each.name}
              <span className="tabular-nums text-text-2">
                {value === undefined ? '–' : each.format(value)}
              </span>
            </span>
          );
        })}
      </figcaption>
      <svg
        width={width}
        height={TOP + PLOT + AXIS}
        aria-hidden
        className="block overflow-visible"
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          onHover(nearestSecond(event.clientX - box.left - LEFT, plotWidth, domain, slots.length));
        }}
        onPointerLeave={() => onHover(undefined)}
      >
        {slots.map((slot, index) =>
          slot?.saturated ? (
            <rect
              // A second's number is who it is.
              key={`behind-${slot.second}`}
              x={x(index)}
              y={TOP}
              width={Math.max(1, x(index + 1) - x(index))}
              height={PLOT}
              fill="var(--warn)"
              opacity={0.12}
            />
          ) : null,
        )}
        {empty && slots.length === 0 ? (
          <text
            x={LEFT + plotWidth / 2}
            y={TOP + PLOT / 2}
            textAnchor="middle"
            dominantBaseline="middle"
            className="fill-text-3 text-[12.5px]"
          >
            {empty}
          </text>
        ) : null}
        {ticks(max, whole).map((value) => (
          <g key={value}>
            <line
              x1={LEFT}
              x2={LEFT + plotWidth}
              y1={y(value)}
              y2={y(value)}
              stroke="var(--line)"
              strokeWidth={1}
            />
            <text
              x={LEFT - 8}
              y={y(value)}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-text-3 text-[11px] tabular-nums"
            >
              {tick(value)}
            </text>
          </g>
        ))}
        {secondTicks(domain).map((second) => (
          <text
            key={second}
            x={x(second)}
            y={TOP + PLOT + 15}
            textAnchor="middle"
            className="fill-text-3 text-[11px] tabular-nums"
          >
            {second}s
          </text>
        ))}
        {reference ? (
          <g>
            <line
              x1={LEFT}
              x2={LEFT + plotWidth}
              y1={y(reference.value)}
              y2={y(reference.value)}
              stroke="var(--text-2)"
              strokeWidth={1}
              strokeDasharray="4 3"
            />
            <text
              x={LEFT + plotWidth}
              y={y(reference.value) - 5}
              textAnchor="end"
              className="fill-text-2 text-[11px]"
            >
              {reference.label}
            </text>
          </g>
        ) : null}
        {series.map((each) => (
          <path
            key={each.name}
            d={linePath(each.values, center, y)}
            fill="none"
            stroke={each.color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {hover !== undefined ? (
          <line
            x1={center(hover)}
            x2={center(hover)}
            y1={TOP}
            y2={TOP + PLOT}
            stroke="var(--text-3)"
            strokeWidth={1}
          />
        ) : null}
        {series.map((each) => {
          const at =
            hover !== undefined
              ? each.values[hover] === undefined
                ? undefined
                : { index: hover, value: each.values[hover] as number }
              : last(each.values);
          return at ? (
            <circle
              key={each.name}
              cx={center(at.index)}
              cy={y(at.value)}
              r={4}
              fill={each.color}
              stroke="var(--panel)"
              strokeWidth={2}
            />
          ) : null;
        })}
      </svg>
    </figure>
  );
}

const count = (value: number) => Math.round(value).toLocaleString('en');

export interface LoadChartProps {
  seconds: readonly LoadSecondSummary[];
  /** How long the run is planned to last, in seconds: the time axis spans all of it. */
  plannedSeconds: number;
  /** Calls a second the test aims for, for a rate. */
  target?: number;
  /** The p95 the run is judged against: the test's own limit, or the endpoint's budget. */
  limit?: { ms: number; word: 'limit' | 'budget' };
  /** A run has started and its first second is not in yet. */
  waiting?: boolean;
  /** What each count is: a call, or for a load of a flow, a whole run of it. */
  unit?: 'call' | 'run';
}

/** About how wide the tooltip is, to keep it beside the crosshair and inside the chart. */
const TIP_WIDTH = 150;

/**
 * A load run second by second: calls sent and failed against the target rate, and how long calls
 * took against the limit. One crosshair runs through both charts; arrow keys move it too. The same
 * numbers are in a table below, for anyone who cannot or would rather not read a chart.
 */
export function LoadChart({
  seconds,
  plannedSeconds,
  target,
  limit,
  waiting,
  unit = 'call',
}: LoadChartProps) {
  const { ref, width } = useWidth();
  const [hover, setHover] = useState<number>();
  const slots = bySecond(seconds);
  const domain = Math.max(1, plannedSeconds, slots.length);
  const sent = slots.map((slot) => slot?.sent);
  const failed = slots.map((slot) => slot?.errors);
  const p50 = slots.map((slot) => slot?.p50);
  const p95 = slots.map((slot) => slot?.p95);
  const most = (values: (number | undefined)[]) =>
    values.reduce<number>((top, value) => Math.max(top, value ?? 0), 0);
  const behind = slots.some((slot) => slot?.saturated);

  const move = (event: KeyboardEvent) => {
    if (slots.length === 0) return;
    const now = hover ?? slots.length - 1;
    const next =
      event.key === 'ArrowLeft'
        ? Math.max(0, now - 1)
        : event.key === 'ArrowRight'
          ? Math.min(slots.length - 1, now + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? slots.length - 1
              : undefined;
    if (event.key === 'Escape') setHover(undefined);
    if (next === undefined) return;
    event.preventDefault();
    setHover(next);
  };

  const at = hover === undefined ? undefined : slots[hover];
  // Beside the crosshair, not over it, on whichever side has room.
  const cross = hover === undefined ? 0 : LEFT + ((hover + 0.5) / domain) * (width - LEFT - RIGHT);
  const flip = cross + 12 + TIP_WIDTH > width;
  // Read out as the arrow keys move from second to second.
  const readout = slots[hover ?? slots.length - 1];
  const spoken = readout
    ? [
        `${readout.second}s to ${readout.second + 1}s: ${count(readout.sent)} sent`,
        `${count(readout.errors)} failed`,
        ...(readout.p95 !== undefined ? [`p95 ${formatMs(readout.p95)}`] : []),
        ...(readout.saturated ? ['the generator fell behind'] : []),
      ].join(', ')
    : 'No seconds yet';
  return (
    <div>
      <div
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-label="Seconds of the run"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, slots.length - 1)}
        aria-valuenow={hover ?? Math.max(0, slots.length - 1)}
        aria-valuetext={spoken}
        onKeyDown={move}
        onBlur={() => setHover(undefined)}
        className="relative flex flex-col gap-3 rounded-md outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
        data-testid="load-chart"
        data-seconds={slots.length}
      >
        {width > 0 ? (
          <>
            <Frame
              title={unit === 'run' ? 'Runs a second' : 'Calls a second'}
              series={[
                { name: 'Sent', color: 'var(--accent)', values: sent, format: count },
                { name: 'Failed', color: 'var(--err)', values: failed, format: count },
              ]}
              max={niceCeil(Math.max(most(sent), target ?? 0, 1))}
              tick={count}
              whole
              {...(waiting ? { empty: 'Waiting for the first second…' } : {})}
              {...(target !== undefined
                ? { reference: { value: target, label: `target ${count(target)}/s` } }
                : {})}
              slots={slots}
              domain={domain}
              width={width}
              hover={hover}
              onHover={setHover}
            />
            <Frame
              title={unit === 'run' ? 'Time per run' : 'Time per call'}
              series={[
                { name: 'p95', color: 'var(--accent)', values: p95, format: formatMs },
                { name: 'p50', color: 'var(--text-3)', values: p50, format: formatMs },
              ]}
              max={niceCeil(Math.max(most(p95), (limit?.ms ?? 0) * 1.1, 1))}
              tick={(value) => (value === 0 ? '0' : formatMs(value))}
              {...(limit !== undefined
                ? {
                    reference: {
                      value: limit.ms,
                      label: `p95 ${limit.word} ${formatMs(limit.ms)}`,
                    },
                  }
                : {})}
              slots={slots}
              domain={domain}
              width={width}
              hover={hover}
              onHover={setHover}
            />
          </>
        ) : null}
        {behind ? (
          <p className="m-0 flex items-center gap-1.5 text-[12px] text-text-3">
            <span aria-hidden className="h-3 w-3 rounded-sm bg-warn/20" />
            <TriangleAlert size={12} aria-hidden className="text-warn" />
            Shaded seconds: the generator fell behind, so their numbers are less sure.
          </p>
        ) : null}
        {at ? (
          <Tip left={flip ? cross - 12 : cross + 12} flip={flip}>
            <span className="text-text-3">
              {at.second}s to {at.second + 1}s
            </span>
            <Row value={count(at.sent)} label="sent" />
            <Row value={count(at.done)} label="answered" />
            <Row value={count(at.errors)} label="failed" />
            {at.dropped > 0 ? <Row value={count(at.dropped)} label="dropped" /> : null}
            {at.p50 !== undefined ? <Row value={formatMs(at.p50)} label="p50" /> : null}
            {at.p95 !== undefined ? <Row value={formatMs(at.p95)} label="p95" /> : null}
            {at.max !== undefined ? <Row value={formatMs(at.max)} label="slowest" /> : null}
            {at.saturated ? <span className="text-warn">The generator fell behind</span> : null}
          </Tip>
        ) : null}
      </div>
      <SecondsTable slots={slots} />
    </div>
  );
}

function Tip({ left, flip, children }: { left: number; flip: boolean; children: ReactNode }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute top-6 z-10 flex flex-col gap-0.5 rounded-md border border-line bg-raised px-2.5 py-2 text-[12px] shadow-lg ${flip ? '-translate-x-full' : ''}`}
      style={{ left }}
    >
      {children}
    </div>
  );
}

function Row({ value, label }: { value: string; label: string }) {
  return (
    <span className="flex items-baseline gap-1.5">
      <strong className="font-semibold tabular-nums text-text">{value}</strong>
      <span className="text-text-3">{label}</span>
    </span>
  );
}

/** Every second as a table: the same numbers as the charts, without needing to read them. */
function SecondsTable({ slots }: { slots: (LoadSecondSummary | undefined)[] }) {
  const rows = slots.filter((slot): slot is LoadSecondSummary => slot !== undefined);
  if (rows.length === 0) return null;
  const ms = (value: number | undefined) => (value === undefined ? '–' : formatMs(value));
  return (
    <details className="mt-3 text-[12.5px]">
      <summary className="cursor-pointer text-text-2 hover:text-text">
        Every second as a table
      </summary>
      <div className="mt-2 max-h-64 overflow-auto rounded-md border border-line">
        <table className="w-full border-collapse text-right tabular-nums">
          <thead className="sticky top-0 bg-panel text-text-3">
            <tr>
              {['Second', 'Sent', 'Answered', 'Failed', 'Dropped', 'p50', 'p95', 'Slowest'].map(
                (heading) => (
                  <th key={heading} scope="col" className="px-2.5 py-1.5 font-medium">
                    {heading}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.second} className="border-t border-line">
                <th scope="row" className="px-2.5 py-1 font-normal text-text-2">
                  {row.second}s{row.saturated ? ' (behind)' : ''}
                </th>
                <td className="px-2.5 py-1">{count(row.sent)}</td>
                <td className="px-2.5 py-1">{count(row.done)}</td>
                <td className="px-2.5 py-1">{count(row.errors)}</td>
                <td className="px-2.5 py-1">{count(row.dropped)}</td>
                <td className="px-2.5 py-1">{ms(row.p50)}</td>
                <td className="px-2.5 py-1">{ms(row.p95)}</td>
                <td className="px-2.5 py-1">{ms(row.max)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
