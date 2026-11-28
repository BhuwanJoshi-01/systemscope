import { Command, CommanderError, Option } from 'commander';
import { demoCommand } from './cli/demo.ts';
import { initCommand } from './cli/init.ts';
import { stdoutOutput } from './cli/output.ts';
import { schemaCommand } from './cli/schema.ts';
import { serveCommand } from './cli/serve.ts';
import { validateCommand } from './cli/validate.ts';
import { ExitCode } from './exit-codes.ts';
import { VERSION } from './version.ts';

/** Builds the command-line program. Kept separate from bin.ts so tests can drive it. */
export function createProgram(setExit: (code: ExitCode) => void = () => {}): Command {
  const program = new Command('systemscope');
  program
    .description('Map, visualize and test your software architecture.')
    .version(VERSION, '-v, --version', 'print the SystemScope version')
    .helpOption('-h, --help', 'show help')
    .showSuggestionAfterError();

  program
    .command('validate')
    .description('check a manifest and report every problem with its file and line')
    .argument('[path]', 'manifest file or project folder (default: the current folder)')
    .addOption(
      new Option('--format <format>', 'output format')
        .choices(['text', 'json', 'github'])
        .default('text'),
    )
    .option('--json', 'same as --format json')
    .option('--strict', 'exit with code 1 when there are warnings')
    .action(async (path: string | undefined, options) => {
      setExit(await validateCommand(path, options, stdoutOutput()));
    });

  program
    .command('init')
    .description('create a starter systemscope.yaml')
    .argument('[dir]', 'project folder (default: the current folder)')
    .option('--name <name>', 'system name (default: from package.json or the folder name)')
    .option(
      '--schema <pathOrUrl>',
      'schema for the editor modeline (default: the published schema)',
    )
    .option('--force', 'overwrite an existing systemscope.yaml')
    .action(async (dir: string | undefined, options) => {
      setExit(await initCommand(dir, options, stdoutOutput()));
    });

  program
    .command('serve')
    .description('open the live map: runs a local server on 127.0.0.1 and the web UI')
    .argument('[path]', 'manifest file or project folder (default: the current folder)')
    .option('-p, --port <port>', 'port to listen on (default: 7357, or the next free one)')
    .option('--no-open', 'do not open the browser')
    .action(async (path: string | undefined, options) => {
      setExit(await serveCommand(path, options, stdoutOutput()));
    });

  program
    .command('demo')
    .description('open the map of a made-up system, to look around before mapping your own')
    .option('-p, --port <port>', 'port to listen on (default: 7357, or the next free one)')
    .option('--no-open', 'do not open the browser')
    .action(async (options) => {
      setExit(await demoCommand(options, stdoutOutput()));
    });

  program
    .command('schema')
    .description('print the manifest JSON Schema, or write it to a file for offline editors')
    .option('-o, --out <file>', 'write the schema to this file instead of printing it')
    .option('--fragment', 'the schema of included files instead of the root manifest')
    .action(async (options) => {
      setExit(await schemaCommand(options, stdoutOutput()));
    });

  return program;
}

/** Runs the CLI and resolves to the exit code instead of exiting the process. */
export async function run(argv: readonly string[]): Promise<ExitCode> {
  let code: ExitCode = ExitCode.Ok;
  const program = createProgram((c) => {
    code = c;
  }).exitOverride();
  for (const command of program.commands) command.exitOverride();
  try {
    await program.parseAsync([...argv]);
    return code;
  } catch (error) {
    if (error instanceof CommanderError) {
      // --help and --version also end through exitOverride, with exit code 0.
      return error.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
    }
    console.error(error);
    return ExitCode.Internal;
  }
}
