import { Worker } from 'node:worker_threads';
import type { ScanResult } from '@systemscope/spec';

/**
 * The worker's file, next to this one: the TypeScript source when running from source, the built
 * file in the package.
 */
const WORKER = new URL(
  import.meta.url.endsWith('.ts') ? './scan-worker.ts' : './scan-worker.js',
  import.meta.url,
);

/** Far longer than a scan of any real repository takes: past it, something is wrong. */
export const SCAN_TIMEOUT_MS = 120_000;

/** A scan stopped because it took too long. */
export class ScanTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(
      `Looking through the code took longer than ${Math.round(timeoutMs / 1000)} seconds, so it was stopped. Run systemscope check to see the comparison from the command line.`,
    );
    this.name = 'ScanTimeoutError';
  }
}

type ScanMessage = { kind: 'done'; result: ScanResult } | { kind: 'failed'; error: string };

/**
 * Scans a project in a worker thread, as the runner does: its own thread keeps answering
 * meanwhile, and a scan that takes too long is stopped. Never leaves the worker running.
 */
export function scanInWorker(
  root: string,
  options: { timeoutMs?: number; maxFileBytes?: number } = {},
): Promise<ScanResult> {
  const timeoutMs = options.timeoutMs ?? SCAN_TIMEOUT_MS;
  return new Promise<ScanResult>((resolve, reject) => {
    const worker = new Worker(WORKER, {
      workerData: {
        root,
        ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}),
      },
    });
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      settle();
    };
    const timer = setTimeout(
      () => finish(() => reject(new ScanTimeoutError(timeoutMs))),
      timeoutMs,
    );
    worker.on('message', (message: ScanMessage) =>
      finish(() =>
        message.kind === 'done' ? resolve(message.result) : reject(new Error(message.error)),
      ),
    );
    worker.on('error', (error) => finish(() => reject(error)));
    worker.on('exit', () =>
      finish(() => reject(new Error('The scan stopped before it finished.'))),
    );
  });
}
