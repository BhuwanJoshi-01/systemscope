import { parentPort, workerData } from 'node:worker_threads';
import { generateLoad, type LoadOptions, type LoadRequest } from './generator.ts';
import type { WorkerMessage } from './run.ts';

/**
 * The load generator in a thread of its own, so that thousands of calls a second never slow the
 * runner's own work: its API, its live events, the map. It is told what to call, reports every
 * second, and stops when told to.
 */
const { request, options } = workerData as { request: LoadRequest; options: LoadOptions };
const cancel = new AbortController();
const post = (message: WorkerMessage) => parentPort?.postMessage(message);
parentPort?.on('message', (message) => {
  if (message === 'cancel') cancel.abort();
});
try {
  const result = await generateLoad(
    request,
    options,
    (second) => post({ kind: 'second', second }),
    cancel.signal,
  );
  post({ kind: 'done', cancelled: result.cancelled, durationMs: result.durationMs });
} catch (error) {
  post({ kind: 'failed', error: (error as Error).message });
}
