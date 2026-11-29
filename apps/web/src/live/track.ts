/** What a track is measured from: an SVG path, or anything that answers the same two questions. */
export interface Measurable {
  getTotalLength(): number;
  getPointAtLength(length: number): { x: number; y: number };
}

/** How many points a track keeps: enough for a smooth glide, cheap to keep for every edge. */
export const TRACK_POINTS = 64;

/**
 * An edge's path as evenly spaced points, x and y in turn, measured once: asking an SVG path for
 * a point every frame for every packet would be the slow part of the animation.
 */
export function trackOf(path: Measurable, points = TRACK_POINTS): Float32Array {
  const length = path.getTotalLength();
  const table = new Float32Array(points * 2);
  for (let i = 0; i < points; i++) {
    const point = path.getPointAtLength((length * i) / (points - 1));
    table[i * 2] = point.x;
    table[i * 2 + 1] = point.y;
  }
  return table;
}

/** The point a fraction `t` of the way along a track, between its nearest two points. */
export function pointOn(track: Float32Array, t: number): [number, number] {
  const points = track.length / 2;
  if (points === 0) return [0, 0];
  const at = Math.min(1, Math.max(0, t)) * (points - 1);
  const i = Math.min(points - 2, Math.floor(at));
  if (i < 0) return [track[0] ?? 0, track[1] ?? 0];
  const f = at - i;
  const x = (track[i * 2] ?? 0) + ((track[i * 2 + 2] ?? 0) - (track[i * 2] ?? 0)) * f;
  const y = (track[i * 2 + 1] ?? 0) + ((track[i * 2 + 3] ?? 0) - (track[i * 2 + 1] ?? 0)) * f;
  return [x, y];
}
