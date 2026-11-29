import { parentPort, workerData } from 'node:worker_threads';
import { guardedLookup, pinnedLookup } from '../http/client.ts';
import { generateFlowLoad, type LoadFlow } from './flow.ts';
import { generateLoad, type LoadOptions, type LoadRequest } from './generator.ts';
import type { WorkerMessage } from './run.ts';

/**
 * The load generator in a thread of its own, so that thousands of calls a second never slow the
 * runner's own work: its API, its live events, the map. It is told what to call, one prepared
 * call or a whole flow, reports every second, and stops when told to.
 */
const { request, flow, options } = workerData as {
  request?: LoadRequest;
  flow?: LoadFlow;
  options: LoadOptions;
};
const cancel = new AbortController();
const post = (message: WorkerMessage) => parentPort?.postMessage(message);
parentPort?.on('message', (message) => {
  if (message === 'cancel') cancel.abort();
});
const onSecond = (second: Parameters<Parameters<typeof generateLoad>[2]>[0]) =>
  post({ kind: 'second', second });
try {
  // Every connection goes through the same DNS guard as any other call, and, when the runner
  // checked where the load goes, only to the addresses it checked.
  let result: Awaited<ReturnType<typeof generateLoad>>;
  if (flow) {
    const lookup = guardedLookup(flow.addresses ? pinnedLookup(flow.addresses) : undefined);
    result = await generateFlowLoad(flow, options, onSecond, cancel.signal, lookup);
  } else if (request) {
    const host = new URL(request.url).hostname;
    const lookup = guardedLookup(
      request.addresses ? pinnedLookup({ [host]: request.addresses }) : undefined,
    );
    result = await generateLoad(request, options, onSecond, cancel.signal, lookup);
  } else {
    throw new Error('The load worker was given nothing to run.');
  }
  post({ kind: 'done', cancelled: result.cancelled, durationMs: result.durationMs });
} catch (error) {
  post({ kind: 'failed', error: (error as Error).message });
}
