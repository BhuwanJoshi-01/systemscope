import { parentPort, workerData } from 'node:worker_threads';
import { scanProject } from './scan.ts';

/**
 * A scan in a thread of its own, so that a big repository, or code made to be slow, never stops
 * the runner from answering: its API, its live events, the map. It is told where to look, and
 * posts back what it found.
 */
const { root, maxFileBytes } = workerData as { root: string; maxFileBytes?: number };
try {
  const result = await scanProject(root, maxFileBytes === undefined ? {} : { maxFileBytes });
  parentPort?.postMessage({ kind: 'done', result });
} catch (error) {
  parentPort?.postMessage({ kind: 'failed', error: (error as Error).message });
}
