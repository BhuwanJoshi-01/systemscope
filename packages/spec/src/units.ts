import { DURATION_PATTERN, PERCENT_PATTERN } from './schema/primitives.ts';

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/**
 * Converts a manifest duration to milliseconds.
 * Numbers are already milliseconds; strings carry a unit: "250ms", "1.5s", "2m", "1h".
 * Throws on anything else, because the schema should have rejected it earlier.
 */
export function toMs(value: number | string): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`Invalid duration: ${value}`);
    return value;
  }
  if (!DURATION_PATTERN.test(value)) throw new RangeError(`Invalid duration: "${value}"`);
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value);
  if (!match) throw new RangeError(`Invalid duration: "${value}"`);
  const [, amount, unit] = match;
  return Number(amount) * (UNIT_MS[unit as string] as number);
}

/**
 * Converts a manifest percentage to a share between 0 and 1.
 * Numbers must already be a share (0.01); strings are percentages ("1%").
 */
export function toShare(value: number | string): number {
  if (typeof value === 'number') {
    if (!(value >= 0 && value <= 1)) throw new RangeError(`Invalid share: ${value}`);
    return value;
  }
  if (!PERCENT_PATTERN.test(value)) throw new RangeError(`Invalid percentage: "${value}"`);
  const share = Number(value.slice(0, -1)) / 100;
  if (share > 1) throw new RangeError(`Percentage above 100%: "${value}"`);
  return share;
}

/** Formats milliseconds for people: 0.42ms, 12ms, 1.25s, 2m 5s. */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '–';
  if (ms < 1) return `${Number(ms.toFixed(2))}ms`;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}
