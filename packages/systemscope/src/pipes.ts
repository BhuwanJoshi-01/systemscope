import type { Writable } from 'node:stream';

/**
 * When output is piped into a program that stops reading early
 * (`systemscope schema | head`), writes fail with EPIPE. That is not an
 * error for a command-line tool: stop quietly instead of crashing.
 */
export function exitQuietlyOnClosedPipe(
  stream: Writable,
  exit: (code: number) => void = process.exit,
): void {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') exit(0);
    else throw error;
  });
}
