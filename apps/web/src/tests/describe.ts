import { formatMs, type RunSummary, type Test } from '@systemscope/spec';

export type TestType = Test['type'];

/** Each kind of test, in the order the page lists them, with the question it answers. */
export const TEST_TYPES: readonly {
  type: TestType;
  title: string;
  question: string;
  /** What to know about running this kind, if anything. */
  note?: string;
}[] = [
  { type: 'health', title: 'Health', question: 'Is each part up?' },
  { type: 'smoke', title: 'Smoke', question: 'Do the endpoints answer?' },
  {
    type: 'contract',
    title: 'Contract',
    question: 'Do answers match what each endpoint declares?',
  },
  { type: 'latency', title: 'Latency', question: 'Are endpoints fast enough?' },
  { type: 'flow', title: 'Flow', question: 'Do journeys work from start to end?' },
  {
    type: 'load',
    title: 'Load',
    question: 'How does the system hold up under load?',
    note: 'Each runs on its own, from its Run button, never with every test.',
  },
];

const list = (items: readonly string[]) => items.join(', ');

/** A duration as the manifest wrote it ("15s"), or formatted when it was a number of ms. */
const written = (value: number | string) => (typeof value === 'string' ? value : formatMs(value));

/** What a test checks, in a few words: "api.products.list, 50 calls, p95 within 80ms". */
export function describeTest(test: Test): string {
  switch (test.type) {
    case 'health':
      return test.target === undefined
        ? 'every part that can be checked'
        : list([test.target].flat());
    case 'smoke':
      if (test.calls) return list(test.calls);
      return test.target === undefined
        ? 'every plain GET'
        : `every plain GET of ${list([test.target].flat())}`;
    case 'contract':
      return list([test.target].flat());
    case 'latency': {
      const parts = [test.target, `${test.samples ?? 20} calls`];
      const p95 = test.thresholds?.p95;
      if (p95 !== undefined) parts.push(`p95 within ${written(p95)}`);
      return parts.join(', ');
    }
    case 'flow':
      return `the ${test.flow} flow`;
    case 'load': {
      const what = test.target ?? `the ${test.flow} flow`;
      const rate =
        test.profile.rps !== undefined
          ? `${test.profile.rps} calls a second`
          : `${test.profile.vus} users`;
      return `${what}, ${rate} for ${written(test.profile.duration)}`;
    }
  }
}

/** The newest stored run of each test in one environment, from runs listed newest first. */
export function latestByTest(
  runs: readonly RunSummary[],
  env: string | null,
): Record<string, RunSummary> {
  const latest: Record<string, RunSummary> = {};
  for (const run of runs) {
    if (run.kind !== 'test' || run.test === undefined || run.env !== env) continue;
    latest[run.test] ??= run;
  }
  return latest;
}

/** Of two runs, the one that started last. */
export function newer<A extends { startedAt: string }, B extends { startedAt: string }>(
  a: A | undefined,
  b: B | undefined,
): A | B | undefined {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a.startedAt) >= Date.parse(b.startedAt) ? a : b;
}
