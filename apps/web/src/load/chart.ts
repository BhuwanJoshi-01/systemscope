import type { LoadSecondSummary } from '@systemscope/spec';

/** Maps a value from one range onto another, in a straight line. */
export function scale(
  [d0, d1]: readonly [number, number],
  [r0, r1]: readonly [number, number],
): (value: number) => number {
  const span = d1 - d0 || 1;
  return (value) => r0 + ((value - d0) / span) * (r1 - r0);
}

/** A clean top for an axis that `value` fits under: 1, 2, 2.5 or 5 times a power of ten. */
export function niceCeil(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((each) => each * power >= value - 1e-9) ?? 10;
  return step * power;
}

/**
 * Ticks from 0 to `max` at a clean step, 1, 2, 2.5 or 5 times a power of ten, two to five gaps
 * apart. `whole` keeps to whole-number steps, for counts.
 */
export function ticks(max: number, whole = false): number[] {
  const clean = (step: number) => {
    const power = 10 ** Math.floor(Math.log10(step));
    const fits = [1, 2, 2.5, 5].some((each) => Math.abs(step / power - each) < 1e-9);
    return fits && (!whole || Number.isInteger(step));
  };
  const gaps = [4, 5, 3, 2].find((count) => clean(max / count)) ?? 1;
  return Array.from({ length: gaps + 1 }, (_, index) => (max / gaps) * index);
}

/** Seconds along the time axis: a round step so no more than about six ticks show. */
export function secondTicks(seconds: number): number[] {
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((each) => seconds / each <= 6) ?? 600;
  const out: number[] = [];
  for (let at = 0; at <= seconds; at += step) out.push(at);
  return out;
}

/**
 * An SVG path through the points, broken wherever a value is missing (a second with no
 * answered calls has no timings), so a gap never looks like a measurement.
 */
export function linePath(
  values: readonly (number | undefined)[],
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  let path = '';
  let drawing = false;
  values.forEach((value, index) => {
    if (value === undefined) {
      drawing = false;
      return;
    }
    const point = `${x(index).toFixed(1)},${y(value).toFixed(1)}`;
    path += drawing ? `L${point}` : `${path ? ' ' : ''}M${point}`;
    drawing = true;
  });
  return path;
}

/** The seconds of a run laid out by second number, with a gap for any second not reported. */
export function bySecond(seconds: readonly LoadSecondSummary[]): (LoadSecondSummary | undefined)[] {
  const last = seconds.reduce((most, each) => Math.max(most, each.second), -1);
  const slots: (LoadSecondSummary | undefined)[] = Array.from(
    { length: last + 1 },
    () => undefined,
  );
  for (const each of seconds) slots[each.second] = each;
  return slots;
}

/** The second under a point on the time axis: the nearest one reported, if any. */
export function nearestSecond(
  offset: number,
  width: number,
  domain: number,
  reported: number,
): number | undefined {
  if (reported === 0 || width <= 0) return undefined;
  const at = Math.round((offset / width) * domain - 0.5);
  return Math.min(reported - 1, Math.max(0, at));
}
