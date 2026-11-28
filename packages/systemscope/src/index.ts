/**
 * Programmatic entry point of the `systemscope` package. The CLI is the main
 * interface; this module exposes the same building blocks for scripts.
 */
export { createProgram, run } from './cli.ts';
export { ExitCode } from './exit-codes.ts';
export { VERSION } from './version.ts';
