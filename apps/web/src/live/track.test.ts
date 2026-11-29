import { describe, expect, it } from 'vitest';
import { pointOn, trackOf } from './track.ts';

/** A straight line from (0, 0) to (300, 120), measured as an SVG path would be. */
const line = {
  getTotalLength: () => Math.hypot(300, 120),
  getPointAtLength: (length: number) => {
    const t = length / Math.hypot(300, 120);
    return { x: 300 * t, y: 120 * t };
  },
};

describe('tracks for packets', () => {
  it('measures a path once into evenly spaced points', () => {
    const track = trackOf(line, 4);
    expect([...track].map((n) => Math.round(n))).toEqual([0, 0, 100, 40, 200, 80, 300, 120]);
  });

  it('finds the point a fraction of the way along, between measured points', () => {
    const track = trackOf(line);
    for (const t of [0, 0.25, 0.5, 0.731, 1]) {
      const [x, y] = pointOn(track, t);
      expect(x).toBeCloseTo(300 * t, 3);
      expect(y).toBeCloseTo(120 * t, 3);
    }
  });

  it('keeps to the ends before the start and past the end', () => {
    const track = trackOf(line);
    expect(pointOn(track, -1)).toEqual([0, 0]);
    const [x, y] = pointOn(track, 2);
    expect([Math.round(x), Math.round(y)]).toEqual([300, 120]);
    expect(pointOn(new Float32Array(0), 0.5)).toEqual([0, 0]);
  });
});
