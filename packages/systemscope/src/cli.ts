import { Command, CommanderError } from 'commander';
import { ExitCode } from './exit-codes.ts';
import { VERSION } from './version.ts';

/** Builds the command-line program. Kept separate from bin.ts so tests can drive it. */
export function createProgram(): Command {
  const program = new Command('systemscope');
  program
    .description('Map, visualize and test your software architecture.')
    .version(VERSION, '-v, --version', 'print the SystemScope version')
    .helpOption('-h, --help', 'show help')
    .showSuggestionAfterError();
  return program;
}

/** Runs the CLI and resolves to the exit code instead of exiting the process. */
export async function run(argv: readonly string[]): Promise<ExitCode> {
  const program = createProgram().exitOverride();
  try {
    await program.parseAsync([...argv]);
    return ExitCode.Ok;
  } catch (error) {
    if (error instanceof CommanderError) {
      // --help and --version also end through exitOverride, with exit code 0.
      return error.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
    }
    console.error(error);
    return ExitCode.Internal;
  }
}
