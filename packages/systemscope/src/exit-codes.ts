/**
 * Process exit codes shared by every command, so scripts and CI can tell
 * "your system has a problem" apart from "you called the tool wrongly".
 */
export const ExitCode = {
  /** Everything passed. */
  Ok: 0,
  /** Tests failed or drift was found. */
  Failed: 1,
  /** The manifest is invalid, or the command was used wrongly. */
  Usage: 2,
  /** A bug or unexpected error inside SystemScope. */
  Internal: 3,
  /** A safety guard refused to run something (trust, locked env, confirmation). */
  Blocked: 4,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
