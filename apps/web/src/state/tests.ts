import type {
  BlockedPayload,
  ConfirmPayload,
  RunRecord,
  StepEvent,
  TestRunRequest,
  TestSuitePayload,
} from '@systemscope/spec';
import { create } from 'zustand';
import { sendJson } from '../api/client.ts';
import { type HealthBoard, recordStep } from '../tests/health.ts';

/** The browser and the runner share a clock, but allow for a little rounding. */
const CLOCK_SLACK_MS = 2_000;

/** A suite of tests this page started, and the runs that finished so far. */
export interface Suite {
  env: string;
  tests: string[];
  /** When it was asked for, in ms, to tell its runs from older ones. */
  since: number;
  finished: Readonly<Record<string, RunRecord>>;
}

/** A question the runner asked before it would run the tests. */
export type Pending =
  | { kind: 'confirm'; reason: string; confirmId: string; request: TestRunRequest }
  | { kind: 'unlock'; env: string; request: TestRunRequest };

export interface TestsState {
  board: HealthBoard;
  /** The latest finished run of each test, per environment. */
  latest: Readonly<Record<string, Readonly<Record<string, RunRecord>>>>;
  /** Test runs in progress: run id to its test and environment. */
  running: Readonly<Record<string, { test: string; env: string }>>;
  suite?: Suite;
  starting: boolean;
  pending?: Pending;
  problem?: string;
  /** Asks the runner to run tests; answers its questions through `pending`. */
  start(request: TestRunRequest): Promise<void>;
  /** Says yes to the pending question about calls that change data. */
  confirm(): Promise<void>;
  /** Unlocks the pending environment; returns why not, when it did not work. */
  unlock(typed: string): Promise<string | undefined>;
  dismiss(): void;
  runStarted(run: RunRecord): void;
  stepFinished(event: StepEvent): void;
  runFinished(run: RunRecord): void;
}

const startedAfter = (run: RunRecord, since: number) =>
  Date.parse(run.startedAt) >= since - CLOCK_SLACK_MS;

/** The store for test runs and the health they show on the map. `send` is swappable for tests. */
export function createTestsStore(send: typeof sendJson = sendJson) {
  return create<TestsState>((set, get) => ({
    board: {},
    latest: {},
    running: {},
    starting: false,
    async start(request) {
      set({ starting: true, problem: undefined });
      const since = Date.now();
      try {
        const answer = await send('POST', '/api/tests/run', request);
        if (answer.status === 202) {
          // A flow run by itself is followed on the Flows page, not as a suite of tests.
          if (request.flow !== undefined) return;
          const { tests } = answer.body as TestSuitePayload;
          // Quick tests can finish before this answer arrives; they still belong to the suite.
          const finished: Record<string, RunRecord> = {};
          for (const [test, run] of Object.entries(get().latest[request.env] ?? {})) {
            if (tests.includes(test) && startedAfter(run, since)) finished[test] = run;
          }
          set({ suite: { env: request.env, tests, since, finished } });
          return;
        }
        if (answer.status === 428) {
          const question = answer.body as ConfirmPayload;
          set({
            pending: {
              kind: 'confirm',
              reason: question.reason,
              confirmId: question.confirmId,
              request,
            },
          });
          return;
        }
        const blocked = answer.body as Partial<BlockedPayload>;
        if (answer.status === 403 && blocked.code === 'locked') {
          set({ pending: { kind: 'unlock', env: request.env, request } });
          return;
        }
        set({
          problem:
            blocked.code === 'untrusted'
              ? 'Trust this workspace first: the banner above shows what it may reach.'
              : (blocked.error ?? `The runner answered ${answer.status}.`),
        });
      } catch (error) {
        set({ problem: (error as Error).message });
      } finally {
        set({ starting: false });
      }
    },
    async confirm() {
      const pending = get().pending;
      if (pending?.kind !== 'confirm') return;
      set({ pending: undefined });
      await get().start({ ...pending.request, confirm: pending.confirmId });
    },
    async unlock(typed) {
      const pending = get().pending;
      if (pending?.kind !== 'unlock') return undefined;
      const answer = await send('POST', '/api/unlock', { env: pending.env, name: typed });
      if (answer.status !== 200) {
        return (answer.body as { error?: string }).error ?? 'That did not unlock it.';
      }
      set({ pending: undefined });
      await get().start(pending.request);
      return undefined;
    },
    dismiss() {
      set({ pending: undefined, problem: undefined });
    },
    runStarted(run) {
      if (run.kind !== 'test' || run.test === undefined) return;
      const test = run.test;
      set((s) => ({ running: { ...s.running, [run.id]: { test, env: run.env } } }));
    },
    stepFinished({ runId, step }) {
      const run = get().running[runId];
      if (!run) return;
      set((s) => ({ board: recordStep(s.board, run.env, run.test, step) }));
    },
    runFinished(run) {
      if (run.kind !== 'test' || run.test === undefined) return;
      const test = run.test;
      set((s) => {
        const { [run.id]: _done, ...running } = s.running;
        // The finished run has every step, including any the stream missed.
        let board = s.board;
        for (const step of run.steps) board = recordStep(board, run.env, test, step);
        const suite =
          s.suite?.env === run.env &&
          s.suite.tests.includes(test) &&
          startedAfter(run, s.suite.since)
            ? { ...s.suite, finished: { ...s.suite.finished, [test]: run } }
            : s.suite;
        return {
          running,
          board,
          latest: { ...s.latest, [run.env]: { ...s.latest[run.env], [test]: run } },
          suite,
        };
      });
    },
  }));
}

export const useTests = createTestsStore();

/** How far a suite got, and how its finished tests ended. */
export function suiteProgress(suite: Suite | undefined) {
  if (!suite) return undefined;
  const runs = Object.values(suite.finished);
  return {
    done: runs.length,
    total: suite.tests.length,
    failed: runs.filter((r) => r.status === 'failed' || r.status === 'error').length,
    blocked: runs.filter((r) => r.status === 'blocked').length,
  };
}
