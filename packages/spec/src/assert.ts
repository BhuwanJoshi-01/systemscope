import { evaluateJsonPath } from './jsonpath.ts';
import { type Expect, type Matcher, statusMatches } from './schema/expect.ts';
import { toMs } from './units.ts';

/** Text longer than this is cut before `matches` runs, so a huge body cannot stall a test. */
export const MATCH_LIMIT = 64 * 1024;

/**
 * A group that repeats and itself holds a repetition, such as `(a+)+` or `(.*)*`, can take
 * exponential time on unlucky text. Such patterns are refused instead of run.
 */
export function isRiskyPattern(pattern: string): boolean {
  return /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/.test(pattern);
}

const show = (value: unknown) => (value === undefined ? 'nothing' : JSON.stringify(value));

/** JSON type names: null, array, object, string, number, boolean. */
export function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** Deep equality for JSON values. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => jsonEqual(item, b[i]));
  }
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  return (
    ka.length === kb.length &&
    ka.every((k) => Object.hasOwn(b as object, k) && jsonEqual((a as never)[k], (b as never)[k]))
  );
}

const sizeOf = (value: unknown): number | undefined => {
  if (typeof value === 'string' || Array.isArray(value)) return value.length;
  if (value !== null && typeof value === 'object') return Object.keys(value).length;
  return undefined;
};

function compare(
  label: string,
  value: number,
  ops: { gt?: number; gte?: number; lt?: number; lte?: number; eq?: number },
): string[] {
  const out: string[] = [];
  if (ops.eq !== undefined && value !== ops.eq)
    out.push(`${label} should be ${ops.eq}, got ${value}`);
  if (ops.gt !== undefined && !(value > ops.gt))
    out.push(`${label} should be more than ${ops.gt}, got ${value}`);
  if (ops.gte !== undefined && !(value >= ops.gte))
    out.push(`${label} should be at least ${ops.gte}, got ${value}`);
  if (ops.lt !== undefined && !(value < ops.lt))
    out.push(`${label} should be less than ${ops.lt}, got ${value}`);
  if (ops.lte !== undefined && !(value <= ops.lte))
    out.push(`${label} should be at most ${ops.lte}, got ${value}`);
  return out;
}

/**
 * Checks one value against a matcher: a plain value must be equal; an object of checks must
 * pass every check. Returns what failed, in plain words; an empty list means it passed.
 * `present` is false when the value does not exist at all (a missing field or header).
 */
export function checkValue(matcher: Matcher, value: unknown, present: boolean): string[] {
  if (matcher === null || typeof matcher !== 'object') {
    if (!present) return [`expected ${show(matcher)}, but it is missing`];
    return jsonEqual(value, matcher) ? [] : [`expected ${show(matcher)}, got ${show(value)}`];
  }
  const ops = matcher;
  if (ops.exists === false) return present ? [`should be missing, got ${show(value)}`] : [];
  if (!present) return ['is missing'];

  const out: string[] = [];
  if ('eq' in ops && !jsonEqual(value, ops.eq))
    out.push(`expected ${show(ops.eq)}, got ${show(value)}`);
  if ('ne' in ops && jsonEqual(value, ops.ne)) out.push(`should not be ${show(ops.ne)}`);
  if (
    ops.gt !== undefined ||
    ops.gte !== undefined ||
    ops.lt !== undefined ||
    ops.lte !== undefined
  ) {
    if (typeof value !== 'number') out.push(`should be a number, got ${show(value)}`);
    else
      out.push(
        ...compare('the value', value, {
          ...(ops.gt !== undefined ? { gt: ops.gt } : {}),
          ...(ops.gte !== undefined ? { gte: ops.gte } : {}),
          ...(ops.lt !== undefined ? { lt: ops.lt } : {}),
          ...(ops.lte !== undefined ? { lte: ops.lte } : {}),
        }),
      );
  }
  if (ops.in && !ops.in.some((item) => jsonEqual(item, value))) {
    out.push(`should be one of ${show(ops.in)}, got ${show(value)}`);
  }
  if (ops.contains !== undefined) {
    const found =
      typeof value === 'string'
        ? value.includes(String(ops.contains))
        : Array.isArray(value) && value.some((item) => jsonEqual(item, ops.contains));
    if (!found) out.push(`should contain ${show(ops.contains)}, got ${show(value)}`);
  }
  if (ops.matches !== undefined) {
    if (isRiskyPattern(ops.matches)) {
      out.push(
        `the pattern ${show(ops.matches)} repeats a repetition, which can hang; simplify it`,
      );
    } else if (typeof value !== 'string') {
      out.push(`should be text matching ${show(ops.matches)}, got ${show(value)}`);
    } else {
      let pattern: RegExp | undefined;
      try {
        pattern = new RegExp(ops.matches);
      } catch {
        out.push(`${show(ops.matches)} is not a valid regular expression`);
      }
      if (pattern && !pattern.test(value.slice(0, MATCH_LIMIT))) {
        out.push(`should match ${show(ops.matches)}, got ${show(value)}`);
      }
    }
  }
  if (ops.type !== undefined && jsonType(value) !== ops.type) {
    out.push(
      `should be ${ops.type === 'array' || ops.type === 'object' ? 'an' : 'a'} ${ops.type}, got ${jsonType(value)}`,
    );
  }
  if (ops.length !== undefined || ops.empty !== undefined) {
    const size = sizeOf(value);
    if (size === undefined) out.push(`has no length: ${show(value)}`);
    else {
      if (typeof ops.length === 'number' && size !== ops.length) {
        out.push(`should have length ${ops.length}, got ${size}`);
      } else if (typeof ops.length === 'object') {
        out.push(...compare('the length', size, ops.length));
      }
      if (ops.empty === true && size !== 0) out.push(`should be empty, has ${size}`);
      if (ops.empty === false && size === 0) out.push('should not be empty');
    }
  }
  return out;
}

/** What a check looked at and whether it passed. */
export interface CheckResult {
  /** "status", "header content-type", "$.items", "latency" or "schema". */
  what: string;
  ok: boolean;
  /** Why it failed. */
  problems: string[];
}

/** The parts of an answer that `expect` can check. */
export interface CheckedAnswer {
  status: number;
  headers: Readonly<Record<string, string | readonly string[]>>;
  /** The body as text, when there is one. */
  text?: string;
  /** Milliseconds the call took. */
  durationMs?: number;
}

const headerValue = (headers: CheckedAnswer['headers'], name: string) => {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return typeof value === 'string' ? value : value.join(', ');
  }
  return undefined;
};

/**
 * Checks an answer against an `expect` block: status, headers, body paths and latency. A JSON
 * Schema (`schema`) is checked by the runner, which passes `checkSchema` for it.
 */
export function evaluateExpect(
  expect: Expect,
  answer: CheckedAnswer,
  checkSchema?: (schema: NonNullable<Expect['schema']>, body: unknown) => string[],
): CheckResult[] {
  const results: CheckResult[] = [];
  if (expect.status !== undefined) {
    const ok = statusMatches(expect.status, answer.status);
    results.push({
      what: 'status',
      ok,
      problems: ok ? [] : [`expected ${show(expect.status)}, got ${answer.status}`],
    });
  }
  for (const [name, matcher] of Object.entries(expect.headers ?? {})) {
    const value = headerValue(answer.headers, name);
    const problems = checkValue(matcher, value, value !== undefined);
    results.push({ what: `header ${name.toLowerCase()}`, ok: problems.length === 0, problems });
  }

  let json: unknown;
  let parsed = false;
  const body = () => {
    if (!parsed) {
      parsed = true;
      try {
        json = answer.text === undefined ? undefined : JSON.parse(answer.text);
      } catch {
        json = undefined;
      }
    }
    return json;
  };
  for (const [path, matcher] of Object.entries(expect.body ?? {})) {
    const document = body();
    if (document === undefined) {
      results.push({ what: path, ok: false, problems: ['the answer is not JSON'] });
      continue;
    }
    const found = evaluateJsonPath(document, path);
    const problems = checkValue(matcher, found.found ? found.value : undefined, found.found);
    results.push({ what: path, ok: problems.length === 0, problems });
  }

  if (expect.latency && answer.durationMs !== undefined) {
    const limits = {
      ...(expect.latency.lt !== undefined ? { lt: toMs(expect.latency.lt) } : {}),
      ...(expect.latency.lte !== undefined ? { lte: toMs(expect.latency.lte) } : {}),
      ...(expect.latency.gt !== undefined ? { gt: toMs(expect.latency.gt) } : {}),
      ...(expect.latency.gte !== undefined ? { gte: toMs(expect.latency.gte) } : {}),
    };
    const problems = compare('the time in ms', Math.round(answer.durationMs), limits);
    results.push({ what: 'latency', ok: problems.length === 0, problems });
  }

  if (expect.schema !== undefined) {
    const problems = checkSchema
      ? checkSchema(expect.schema, body())
      : ['schema checks need the runner'];
    results.push({ what: 'schema', ok: problems.length === 0, problems });
  }
  return results;
}
