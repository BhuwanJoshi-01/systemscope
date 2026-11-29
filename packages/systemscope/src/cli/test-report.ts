import type { styleText } from 'node:util';
import { formatMs, type RunRecord, type StepRecord } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { displayPath, escapeData, escapeProperty, type Output, paint } from './output.ts';

type Style = Parameters<typeof styleText>[0];

/** How many runs ended each way. */
export interface Tally {
  failed: number;
  error: number;
  blocked: number;
  passed: number;
  skipped: number;
}

export function tally(runs: readonly RunRecord[]): Tally {
  const counts: Tally = { failed: 0, error: 0, blocked: 0, passed: 0, skipped: 0 };
  for (const run of runs) {
    if (run.status in counts) counts[run.status as keyof Tally] += 1;
  }
  return counts;
}

/** 1 when anything failed or could not run, else 4 when a guard blocked something, else 0. */
export function exitCodeFor(runs: readonly RunRecord[]): ExitCode {
  const counts = tally(runs);
  if (counts.failed > 0 || counts.error > 0) return ExitCode.Failed;
  if (counts.blocked > 0) return ExitCode.Blocked;
  return ExitCode.Ok;
}

const MARK: Record<string, [string, Style]> = {
  passed: ['✔', 'green'],
  failed: ['✖', 'red'],
  error: ['✖', 'red'],
  blocked: ['!', 'yellow'],
  skipped: ['○', 'dim'],
};

const mark = (status: string, out: Output) => {
  const [symbol, style] = MARK[status] ?? ['·', 'dim'];
  return paint(out, style, symbol);
};

const isBad = (step: StepRecord) =>
  step.status === 'failed' || step.status === 'error' || step.status === 'blocked';

/** What a latency step measured: "p50 2ms, p95 4ms, budget 80ms". */
function latencyText(step: StepRecord): string | undefined {
  const l = step.latency;
  if (!l || l.count === 0) return undefined;
  const limit = l.limits.p95 ?? l.limits.p50 ?? l.limits.p99;
  const word = l.strict ? 'limit' : 'budget';
  const warned = Object.values(l.verdicts).includes('warn') ? ', a little over budget' : '';
  return `p50 ${formatMs(l.p50)}, p95 ${formatMs(l.p95)}${limit !== undefined ? `, ${word} ${formatMs(limit)}` : ''}${warned}`;
}

/**
 * What a load step did: "675 sent, 45/s answered, p95 14ms, limit 150ms, 0 failed". A load of a
 * flow counts whole runs, and the calls they made: "120 runs, 24/s finished, …, 240 calls".
 */
function loadText(step: StepRecord): string | undefined {
  const l = step.load;
  if (!l) return undefined;
  const limit = l.limits?.p95 ?? l.limits?.p50 ?? l.limits?.p99;
  const word = l.strict ? 'limit' : 'budget';
  const flow = l.flow !== undefined;
  return [
    flow ? `${l.sent.toLocaleString('en')} runs` : `${l.sent.toLocaleString('en')} sent`,
    `${Math.round(l.throughput).toLocaleString('en')}/s ${flow ? 'finished' : 'answered'}`,
    l.p95 !== undefined ? `p95 ${formatMs(l.p95)}` : '',
    limit !== undefined ? `${word} ${formatMs(limit)}` : '',
    flow && l.calls !== undefined ? `${l.calls.toLocaleString('en')} calls` : '',
    `${l.errors.toLocaleString('en')} failed`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** One line per test, then a line for each step that did not pass, and any load warnings. */
export function formatRun(run: RunRecord, out: Output, width = 0): string {
  const id = run.test ?? run.label;
  const name = id.padEnd(width);
  const label = run.label !== id ? `${paint(out, 'dim', run.label)}  ` : '';
  const duration = run.durationMs !== undefined ? paint(out, 'dim', formatMs(run.durationMs)) : '';
  const bad = run.steps.filter(isBad);
  // A flow's hops are described, not called: they are not skipped work.
  const hops = run.steps.filter((s) => s.hop !== undefined && s.status === 'skipped' && !s.error);
  const skipped = run.steps.filter((s) => s.status === 'skipped' && !hops.includes(s));
  const passed = run.steps.filter((s) => s.status === 'passed');

  let detail: string;
  if (run.steps.length === 0) {
    detail =
      run.status === 'skipped'
        ? `skipped: ${run.error ?? 'nothing to check'}`
        : (run.error ?? run.status);
  } else if (bad.length > 0) {
    detail = `${bad.length} of ${run.steps.length} ${run.status === 'blocked' ? 'blocked' : 'did not pass'}`;
  } else if (passed.length === 0) {
    detail = `skipped: ${skipped[0]?.error ?? 'nothing to check'}`;
  } else {
    const only = run.steps.length === 1 ? passed[0] : undefined;
    const timing = only ? (latencyText(only) ?? loadText(only)) : undefined;
    const counts = [
      `${passed.length} passed`,
      skipped.length > 0 ? `${skipped.length} skipped` : '',
      hops.length > 0 ? `${hops.length} ${hops.length === 1 ? 'hop' : 'hops'} described` : '',
    ];
    detail = timing ?? counts.filter(Boolean).join(', ');
  }

  const lines = [
    `  ${mark(run.status, out)} ${name}  ${label}${detail}${duration ? `  ${duration}` : ''}`,
  ];
  for (const step of bad) {
    lines.push(`      ${mark(step.status, out)} ${step.label}: ${step.error ?? step.status}`);
  }
  // A load can pass and still deserve doubt: the generator fell behind, or a rate limit was hit.
  for (const warning of run.steps.flatMap((step) => step.load?.warnings ?? [])) {
    lines.push(`      ${paint(out, 'yellow', '!')} ${warning}`);
  }
  return `${lines.join('\n')}\n`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "✖ 1 failed, 3 passed, 2 skipped in 1.24s" */
export function formatSummary(runs: readonly RunRecord[], durationMs: number, out: Output): string {
  const c = tally(runs);
  const parts = [
    c.failed ? `${c.failed} failed` : '',
    c.error ? plural(c.error, 'error') : '',
    c.blocked ? `${c.blocked} blocked` : '',
    c.passed ? `${c.passed} passed` : '',
    c.skipped ? `${c.skipped} skipped` : '',
  ].filter(Boolean);
  const code = exitCodeFor(runs);
  const symbol =
    code === ExitCode.Ok
      ? paint(out, 'green', '✔')
      : code === ExitCode.Blocked
        ? paint(out, 'yellow', '!')
        : paint(out, 'red', '✖');
  return `${symbol} ${parts.join(', ') || 'no tests'} in ${formatMs(durationMs)}\n`;
}

/** Drops what XML 1.0 does not allow, such as most control characters and lone surrogates. */
function xmlSafe(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const allowed =
      code === 0x9 ||
      code === 0xa ||
      code === 0xd ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      code >= 0x10000;
    if (allowed) out += char;
  }
  return out;
}
const xmlText = (text: string) =>
  xmlSafe(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (text: string) =>
  xmlText(text)
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
    .replace(/\t/g, '&#9;');
const seconds = (ms: number | undefined) => ((ms ?? 0) / 1000).toFixed(3);

/** How long a step took, when it says. */
function stepMs(step: StepRecord): number | undefined {
  const total = step.response?.timings.total;
  if (typeof total === 'number') return total;
  if (step.probe) return step.probe.ms;
  if (step.latency) return step.latency.mean * (step.latency.count + step.latency.errors);
  if (step.load) return step.load.durationMs;
  return undefined;
}

/** The longer story of a failure: the error and every check that did not pass. */
function failureText(step: StepRecord): string {
  const checks = (step.checks ?? [])
    .filter((c) => !c.ok)
    .map((c) => `${c.what}: ${c.problems.join('; ')}`);
  return [step.error ?? step.status, ...checks.filter((line) => line !== step.error)].join('\n');
}

/**
 * A JUnit XML report: each test is a suite and each of its steps a test case, so CI systems
 * show exactly which call or check failed. Blocked steps count as errors.
 */
export function formatJunit(runs: readonly RunRecord[], name: string): string {
  const c = { tests: 0, failures: 0, errors: 0 };
  const suites: string[] = [];
  for (const run of runs) {
    const id = run.test ?? run.label;
    const cases: { name: string; status: string; ms?: number; message?: string; text?: string }[] =
      run.steps.length > 0
        ? run.steps.map((step) => ({
            name: step.label,
            status: step.status,
            ...(stepMs(step) !== undefined ? { ms: stepMs(step) as number } : {}),
            ...(step.error ? { message: step.error } : {}),
            text: failureText(step),
          }))
        : [
            {
              name: id,
              status: run.status,
              ...(run.error ? { message: run.error, text: run.error } : {}),
            },
          ];
    const s = { tests: cases.length, failures: 0, errors: 0, skipped: 0 };
    const body: string[] = [];
    for (const test of cases) {
      const open = `    <testcase name="${xmlAttr(test.name)}" classname="${xmlAttr(id)}" time="${seconds(test.ms)}"`;
      const message = xmlAttr((test.message ?? test.status).split('\n')[0]?.slice(0, 500) ?? '');
      if (test.status === 'failed') {
        s.failures += 1;
        body.push(
          `${open}>\n      <failure type="failed" message="${message}">${xmlText(test.text ?? '')}</failure>\n    </testcase>`,
        );
      } else if (test.status === 'error' || test.status === 'blocked') {
        s.errors += 1;
        body.push(
          `${open}>\n      <error type="${test.status}" message="${message}">${xmlText(test.text ?? '')}</error>\n    </testcase>`,
        );
      } else if (test.status === 'skipped') {
        s.skipped += 1;
        body.push(`${open}>\n      <skipped message="${message}"/>\n    </testcase>`);
      } else {
        body.push(`${open}/>`);
      }
    }
    c.tests += s.tests;
    c.failures += s.failures;
    c.errors += s.errors;
    const timestamp = run.startedAt.replace(/\.\d+Z$|Z$/, '');
    suites.push(
      `  <testsuite name="${xmlAttr(id)}" tests="${s.tests}" failures="${s.failures}" errors="${s.errors}" skipped="${s.skipped}" time="${seconds(run.durationMs)}" timestamp="${xmlAttr(timestamp)}">\n${body.join('\n')}\n  </testsuite>`,
    );
  }
  const time = seconds(runs.reduce((sum, run) => sum + (run.durationMs ?? 0), 0));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    // The common JUnit schema allows skipped counts on each suite only, not on the whole report.
    `<testsuites name="${xmlAttr(name)}" tests="${c.tests}" failures="${c.failures}" errors="${c.errors}" time="${time}">`,
    ...suites,
    '</testsuites>',
    '',
  ].join('\n');
}

/**
 * GitHub Actions annotations for every step that did not pass, placed on the line of the
 * manifest that defines its test when that is known.
 */
export function formatGithubRuns(
  runs: readonly RunRecord[],
  cwd: string,
  locate?: (testId: string) => { file: string; line: number; column: number } | undefined,
): string {
  const lines: string[] = [];
  for (const run of runs) {
    if (run.status === 'passed' || run.status === 'skipped') continue;
    const id = run.test ?? run.label;
    const at = locate?.(id);
    const where = at
      ? [`file=${escapeProperty(displayPath(cwd, at.file))}`, `line=${at.line}`, `col=${at.column}`]
      : [];
    const bad = run.steps.filter(isBad);
    const items =
      bad.length > 0
        ? bad.map((step) => ({ title: `${id}: ${step.label}`, message: failureText(step) }))
        : [{ title: id, message: run.error ?? run.status }];
    for (const item of items) {
      const props = [...where, `title=${escapeProperty(item.title)}`].join(',');
      lines.push(`::error ${props}::${escapeData(item.message)}`);
    }
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}
