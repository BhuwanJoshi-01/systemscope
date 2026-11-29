import { parentPort, workerData } from 'node:worker_threads';
import { guardedLookup, pinnedLookup } from '../http/client.ts';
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
  // Every connection goes through the same DNS guard as any other call, and, when the runner
  // checked where the load goes, only to the addresses it checked.
  const host = new URL(request.url).hostname;
  const result = await generateLoad(
    request,
    options,
    (second) => post({ kind: 'second', second }),
    cancel.signal,
    guardedLookup(request.addresses ? pinnedLookup({ [host]: request.addresses }) : undefined),
  );
  post({ kind: 'done', cancelled: result.cancelled, durationMs: result.durationMs });
} catch (error) {
  post({ kind: 'failed', error: (error as Error).message });
}
