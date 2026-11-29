import { describe, expect, it } from 'vitest';
import { bySecond, linePath, nearestSecond, niceCeil, scale, secondTicks, ticks } from './chart.ts';

describe('chart helpers', () => {
  it('maps values in a straight line, even from an empty range', () => {
    const x = scale([0, 10], [0, 200]);
    expect([x(0), x(5), x(10)]).toEqual([0, 100, 200]);
    // Screen y grows downward: a range can run backwards.
    expect(scale([0, 100], [120, 0])(25)).toBe(90);
    expect(scale([3, 3], [0, 10])(3)).toBe(0);
  });

  it('rounds an axis up to a clean number', () => {
    expect([0, 0.3, 1, 7, 13, 21, 50, 51, 180, 240, 999].map(niceCeil)).toEqual([
      1, 0.5, 1, 10, 20, 25, 50, 100, 200, 250, 1000,
    ]);
    expect(ticks(200)).toEqual([0, 50, 100, 150, 200]);
    // Never 0, 13, 25, 38, 50: a step that is not clean moves to a count that is.
    expect(ticks(50, true)).toEqual([0, 10, 20, 30, 40, 50]);
    expect(ticks(10, true)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(ticks(1, true)).toEqual([0, 1]);
    expect(ticks(2.5)).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
  });

  it('spaces time ticks so about six show, whatever the length', () => {
    expect(secondTicks(5)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(secondTicks(15)).toEqual([0, 5, 10, 15]);
    expect(secondTicks(120)).toEqual([0, 30, 60, 90, 120]);
    expect(secondTicks(600)).toEqual([0, 120, 240, 360, 480, 600]);
  });

  it('draws a line that breaks where a value is missing', () => {
    const path = linePath(
      [10, 20, undefined, 30, 40],
      (index) => index * 10,
      (value) => 100 - value,
    );
    expect(path).toBe('M0.0,90.0L10.0,80.0 M30.0,70.0L40.0,60.0');
    expect(
      linePath(
        [undefined],
        (i) => i,
        (v) => v,
      ),
    ).toBe('');
  });

  it('lays seconds out by number, leaving a gap for one never reported', () => {
    const second = (n: number) => ({
      second: n,
      sent: 1,
      done: 1,
      errors: 0,
      dropped: 0,
      saturated: false,
    });
    const slots = bySecond([second(2), second(0)]);
    expect(slots.map((slot) => slot?.second)).toEqual([0, undefined, 2]);
    expect(bySecond([])).toEqual([]);
  });

  it('finds the second under the pointer, within what was reported', () => {
    // 10 seconds across 200px: each second is 20px wide.
    expect(nearestSecond(5, 200, 10, 4)).toBe(0);
    expect(nearestSecond(45, 200, 10, 4)).toBe(2);
    expect(nearestSecond(190, 200, 10, 4)).toBe(3);
    expect(nearestSecond(-30, 200, 10, 4)).toBe(0);
    expect(nearestSecond(50, 200, 10, 0)).toBeUndefined();
  });
});
