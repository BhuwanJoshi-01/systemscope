import { Worker } from 'node:worker_threads';
import type { LoadFlow } from './flow.ts';
import type { LoadOptions, LoadRequest, LoadSecond } from './generator.ts';

/** Messages from the load worker. */
export type WorkerMessage =
  | { kind: 'second'; second: LoadSecond }
  | { kind: 'done'; cancelled: boolean; durationMs: number }
  | { kind: 'failed'; error: string };

export type LoadOutcome =
  | { ok: true; cancelled: boolean; durationMs: number }
  | { ok: false; error: string };

export interface LoadRun {
  /** Settles when the load is over. Never rejects: a crash is an outcome too. */
  done: Promise<LoadOutcome>;
  /** Stops it: calls in flight get their drain time, then the worker is ended either way. */
  cancel(): void;
}

/**
 * The worker's file, next to this one: the TypeScript source when running from source, the built
 * file in the package.
 */
const WORKER = new URL(
  import.meta.url.endsWith('.ts') ? './load-worker.ts' : './load-worker.js',
  import.meta.url,
);

/** Runs a load test of one prepared call in a worker thread, reporting each second as it ends. */
export function startLoad(
  request: LoadRequest,
  options: LoadOptions,
  onSecond: (second: LoadSecond) => void,
): LoadRun {
  return startWorker({ request }, options, onSecond);
}

/** Runs a load test of a whole flow in a worker thread, reporting each second as it ends. */
export function startFlowLoad(
  flow: LoadFlow,
  options: LoadOptions,
  onSecond: (second: LoadSecond) => void,
): LoadRun {
  return startWorker({ flow }, options, onSecond);
}

function startWorker(
  work: { request: LoadRequest } | { flow: LoadFlow },
  options: LoadOptions,
  onSecond: (second: LoadSecond) => void,
): LoadRun {
  const began = Date.now();
  const worker = new Worker(WORKER, { workerData: { ...work, options } });
  let settle: (outcome: LoadOutcome) => void = () => {};
  let settled = false;
  const done = new Promise<LoadOutcome>((resolve) => {
    settle = (outcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
      void worker.terminate();
    };
  });
  worker.on('message', (message: WorkerMessage) => {
    if (message.kind === 'second') onSecond(message.second);
    else if (message.kind === 'done') {
      settle({ ok: true, cancelled: message.cancelled, durationMs: message.durationMs });
    } else settle({ ok: false, error: message.error });
  });
  worker.on('error', (error) => settle({ ok: false, error: error.message }));
  worker.on('exit', () =>
    settle({ ok: false, error: 'The load test stopped before it finished.' }),
  );
  return {
    done,
    cancel() {
      worker.postMessage('cancel');
      // A worker that does not wind down in time is ended all the same.
      const deadline = setTimeout(
        () => settle({ ok: true, cancelled: true, durationMs: Date.now() - began }),
        (options.drainMs ?? 2000) + 1000,
      );
      void done.then(() => clearTimeout(deadline));
    },
  };
}
