import type { RunRecord, StepRecord } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import {
  exitCodeFor,
  formatGithubRuns,
  formatJunit,
  formatRun,
  formatSummary,
  tally,
} from '../src/cli/test-report.ts';
import { ExitCode } from '../src/exit-codes.ts';

const plain = { write: () => {}, color: false };

function run(
  test: string,
  status: RunRecord['status'],
  steps: StepRecord[],
  extra: Partial<RunRecord> = {},
): RunRecord {
  return {
    id: `01J${test.toUpperCase().padEnd(23, '0').slice(0, 23)}`,
    kind: 'test',
    status,
    env: 'local',
    label: test,
    test,
    startedAt: '2026-11-29T10:00:00.123Z',
    durationMs: 1234,
    steps,
    ...extra,
  };
}

const step = (
  label: string,
  status: StepRecord['status'],
  extra: Partial<StepRecord> = {},
): StepRecord => ({
  id: label,
  label,
  status,
  ...extra,
});

describe('exit codes and counts', () => {
  it('fails on failures and errors, blocks on blocks, passes otherwise', () => {
    expect(exitCodeFor([run('a', 'passed', []), run('b', 'skipped', [])])).toBe(ExitCode.Ok);
    expect(exitCodeFor([run('a', 'passed', []), run('b', 'failed', [])])).toBe(ExitCode.Failed);
    expect(exitCodeFor([run('a', 'error', []), run('b', 'blocked', [])])).toBe(ExitCode.Failed);
    expect(exitCodeFor([run('a', 'blocked', [])])).toBe(ExitCode.Blocked);
    expect(
      tally([run('a', 'passed', []), run('b', 'passed', []), run('c', 'skipped', [])]),
    ).toEqual({
      failed: 0,
      error: 0,
      blocked: 0,
      passed: 2,
      skipped: 1,
    });
  });

  it('sums up a suite in one line', () => {
    const runs = [run('a', 'passed', []), run('b', 'failed', []), run('c', 'skipped', [])];
    expect(formatSummary(runs, 1200, plain)).toBe('✖ 1 failed, 1 passed, 1 skipped in 1.20s\n');
    expect(formatSummary([run('a', 'passed', [])], 40, plain)).toBe('✔ 1 passed in 40ms\n');
    expect(formatSummary([run('a', 'blocked', [])], 5, plain)).toBe('! 1 blocked in 5ms\n');
  });
});

describe('the report', () => {
  it('shows a passing test on one line, with timings for latency tests', () => {
    const latency = step('GET /products × 50', 'passed', {
      latency: {
        count: 50,
        errors: 0,
        min: 1,
        max: 9,
        mean: 3,
        p50: 2,
        p95: 4,
        p99: 9,
        limits: { p95: 80 },
        verdicts: { p95: 'ok' },
        strict: false,
      },
    });
    expect(formatRun(run('fast', 'passed', [latency]), plain)).toBe(
      '  ✔ fast  p50 2ms, p95 4ms, budget 80ms  1.23s\n',
    );
    expect(
      formatRun(run('up', 'passed', [step('a', 'passed'), step('b', 'skipped')]), plain, 4),
    ).toBe('  ✔ up    1 passed, 1 skipped  1.23s\n');
  });

  it('shows what a load test did, and anything that makes its numbers less sure', () => {
    const load = step('Load on api.products', 'passed', {
      load: {
        target: 'api.products',
        rps: 50,
        durationMs: 15_000,
        sent: 675,
        done: 675,
        errors: 0,
        dropped: 0,
        throughput: 45,
        p50: 11,
        p95: 14.6,
        p99: 16,
        max: 33,
        saturatedSeconds: 2,
        limits: { p95: 150 },
        verdicts: { p95: 'ok' },
        strict: true,
        warnings: [
          'The generator fell behind in 2 of 15 seconds: for this much load, export the test to k6.',
        ],
        seconds: [],
      },
    });
    expect(formatRun(run('busy', 'passed', [load]), plain)).toBe(
      [
        '  ✔ busy  675 sent, 45/s answered, p95 15ms, limit 150ms, 0 failed  1.23s',
        '      ! The generator fell behind in 2 of 15 seconds: for this much load, export the test to k6.',
        '',
      ].join('\n'),
    );
  });

  it('counts whole runs for a load of a flow, and the calls they made', () => {
    const load = step('Load on the browse flow', 'passed', {
      load: {
        flow: 'browse',
        vus: 4,
        durationMs: 5_000,
        sent: 1179,
        done: 1179,
        errors: 0,
        dropped: 0,
        throughput: 235.4,
        p50: 17,
        p95: 23,
        saturatedSeconds: 0,
        strict: false,
        seconds: [],
        calls: 2358,
      },
    });
    expect(formatRun(run('browsing', 'passed', [load]), plain)).toBe(
      '  ✔ browsing  1,179 runs, 235/s finished, p95 23ms, 2,358 calls, 0 failed  1.23s\n',
    );
  });

  it("counts a flow's hops as described, not skipped", () => {
    const flow = run('checkout', 'passed', [
      step('POST /orders', 'passed'),
      step('api -> jobs', 'skipped', { hop: 'api -> jobs' }),
      step('jobs -> worker', 'skipped', { hop: 'jobs -> worker' }),
      step('GET /orders/{id}', 'passed'),
    ]);
    expect(formatRun(flow, plain)).toBe('  ✔ checkout  2 passed, 2 hops described  1.23s\n');
  });

  it('lists the steps that did not pass under their test', () => {
    const failing = run('smoke', 'failed', [
      step('GET /health', 'passed'),
      step('GET /broken', 'failed', { error: 'status: expected "2xx", got 500' }),
    ]);
    expect(formatRun(failing, plain)).toBe(
      '  ✖ smoke  1 of 2 did not pass  1.23s\n      ✖ GET /broken: status: expected "2xx", got 500\n',
    );
  });

  it('says why a test was skipped, and shows labels that differ from the id', () => {
    const skipped = run('later', 'skipped', [], {
      label: 'Later on',
      error: 'Runs only in local.',
    });
    expect(formatRun(skipped, plain)).toBe(
      '  ○ later  Later on  skipped: Runs only in local.  1.23s\n',
    );
  });
});

describe('JUnit XML', () => {
  it('makes each test a suite and each step a case, counting blocked steps as errors', () => {
    const xml = formatJunit(
      [
        run('up', 'passed', [
          step('api is up', 'passed', {
            probe: { kind: 'http', target: 'api:80', ms: 12, timings: {} },
          }),
        ]),
        run('smoke', 'failed', [
          step('GET /broken', 'failed', {
            error: 'status: expected "2xx", got 500',
            checks: [{ what: 'status', ok: false, problems: ['expected "2xx", got 500'] }],
          }),
          step('POST /orders', 'blocked', { error: 'shared is read-only.' }),
        ]),
        run('later', 'skipped', [], { error: 'Flow tests are not available yet.' }),
      ],
      'Shop (local)',
    );
    expect(xml).toContain(
      '<testsuites name="Shop (local)" tests="4" failures="1" errors="1" time="3.702">',
    );
    expect(xml).toContain(
      '<testsuite name="up" tests="1" failures="0" errors="0" skipped="0" time="1.234" timestamp="2026-11-29T10:00:00">',
    );
    expect(xml).toContain('<testcase name="api is up" classname="up" time="0.012"/>');
    expect(xml).toContain(
      '<error type="blocked" message="shared is read-only.">shared is read-only.</error>',
    );
    expect(xml).toContain('<skipped message="Flow tests are not available yet."/>');
  });

  it('escapes markup and drops characters XML cannot hold', () => {
    const control = String.fromCharCode(1);
    const lone = String.fromCharCode(0xd800);
    const xml = formatJunit(
      [
        run('a&b', 'failed', [
          step('GET /<x>', 'failed', {
            error: `bad "quote" 'apos' & <tag>${control}${lone}\nsecond line`,
          }),
        ]),
      ],
      'n',
    );
    expect(xml).toContain('<testsuite name="a&amp;b"');
    expect(xml).toContain('<testcase name="GET /&lt;x&gt;" classname="a&amp;b"');
    expect(xml).toContain(`message="bad &quot;quote&quot; 'apos' &amp; &lt;tag&gt;"`);
    expect(xml).toContain(`>bad "quote" 'apos' &amp; &lt;tag&gt;\nsecond line</failure>`);
    expect(xml).not.toContain(control);
    expect(xml).not.toContain(lone);
  });
});

describe('GitHub annotations', () => {
  it('annotates each step that did not pass, escaping what GitHub needs escaped', () => {
    const runs = [
      run('passing', 'passed', [step('GET /', 'passed')]),
      run('smoke', 'failed', [step('GET /a,b', 'failed', { error: 'line one\nline two: 100%' })]),
      run('gone', 'error', [], { error: 'There is no test gone.' }),
    ];
    const at = (id: string) =>
      id === 'smoke' ? { file: '/repo/systemscope.yaml', line: 9, column: 3 } : undefined;
    expect(formatGithubRuns(runs, '/repo', at)).toBe(
      '::error file=systemscope.yaml,line=9,col=3,title=smoke%3A GET /a%2Cb::line one%0Aline two: 100%25\n' +
        '::error title=gone::There is no test gone.\n',
    );
    expect(formatGithubRuns([runs[0] as RunRecord], '/repo')).toBe('');
    const outside = () => ({ file: '/elsewhere/systemscope.yaml', line: 1, column: 1 });
    expect(formatGithubRuns([runs[1] as RunRecord], '/repo', outside)).toContain(
      'file=/elsewhere/systemscope.yaml,',
    );
  });
});
