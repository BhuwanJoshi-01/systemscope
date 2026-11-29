import { createInterface } from 'node:readline/promises';
import { Command, CommanderError, Option } from 'commander';
import { checkCommand } from './cli/check.ts';
import { demoCommand } from './cli/demo.ts';
import { exportK6Command, exportMermaidCommand, exportStaticCommand } from './cli/export.ts';
import { initCommand } from './cli/init.ts';
import { stdoutOutput } from './cli/output.ts';
import { scanCommand } from './cli/scan.ts';
import { schemaCommand } from './cli/schema.ts';
import { serveCommand } from './cli/serve.ts';
import { skillInstallCommand } from './cli/skill.ts';
import { testCommand } from './cli/test.ts';
import { trustCommand } from './cli/trust.ts';
import { validateCommand } from './cli/validate.ts';
import { ExitCode } from './exit-codes.ts';
import { VERSION } from './version.ts';

/** Collects a repeatable option; commas split values too: --tag smoke,ci --tag perf. */
const collect = (value: string, previous: string[] = []) => [
  ...previous,
  ...value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean),
];

/** Asks a yes-or-no question on the terminal; undefined when there is no one to ask. */
function terminalQuestion(): ((question: string) => Promise<boolean>) | undefined {
  if (!process.stdin.isTTY) return undefined;
  return async (question) => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return /^y(es)?$/i.test((await prompt.question(question)).trim());
    } finally {
      prompt.close();
    }
  };
}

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
    .command('check')
    .description('check that the map matches the code: no calls, no secrets, safe in CI')
    .argument('[path]', 'manifest file or project folder (default: the current folder)')
    .addOption(
      new Option('--format <format>', 'output format')
        .choices(['text', 'json', 'github', 'markdown'])
        .default('text'),
    )
    .option('--json', 'same as --format json')
    .option('--strict', 'exit with code 1 for warnings too')
    .option('--update-baseline', "save today's drift as known, so only new drift fails")
    .action(async (path: string | undefined, options) => {
      setExit(await checkCommand(path, options, stdoutOutput()));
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
    .option('--scan', 'write it from a scan of the code: services, endpoints and datastores')
    .option(
      '--out <path>',
      'write the manifest here instead (a file or a folder); its project.root points back at the code',
    )
    .action(async (dir: string | undefined, options) => {
      setExit(await initCommand(dir, options, stdoutOutput()));
    });

  program
    .command('serve')
    .description('open the live map: runs a local server on 127.0.0.1 and the web UI')
    .argument('[path]', 'manifest file or project folder (default: the current folder)')
    .option('-p, --port <port>', 'port to listen on (default: 7357, or the next free one)')
    .option('--no-open', 'do not open the browser')
    .option(
      '--otlp-listen <address>',
      'also take OpenTelemetry spans at host:port, for services in containers (e.g. 0.0.0.0:4318)',
    )
    .action(async (path: string | undefined, options) => {
      setExit(await serveCommand(path, options, stdoutOutput()));
    });

  program
    .command('demo')
    .description('open the map of a made-up system, to look around before mapping your own')
    .option('-p, --port <port>', 'port to listen on (default: 7357, or the next free one)')
    .option('--no-open', 'do not open the browser')
    .option(
      '--otlp-listen <address>',
      'also take OpenTelemetry spans at host:port, for services in containers (e.g. 0.0.0.0:4318)',
    )
    .option('--live', 'shoppers use the demo now and then, so the map moves with live traffic')
    .action(async (options) => {
      setExit(await demoCommand(options, stdoutOutput()));
    });

  program
    .command('test')
    .description("run the manifest's tests against an environment, with the same guards as the UI")
    .argument('[tests...]', 'ids of the tests to run (default: every test but load tests)')
    .option(
      '-m, --manifest <path>',
      'manifest file or project folder (default: the current folder)',
    )
    .option('-e, --env <env>', 'environment to test in (default: the default one, or local)')
    .option(
      '-t, --tag <tags>',
      'only tests with one of these tags (repeat or comma-separate)',
      collect,
    )
    .option(
      '--type <types>',
      'only tests of these types: health, smoke, contract, latency, flow, load',
      collect,
    )
    .option('--smoke', 'run the smoke tests; without any, check every part and every plain GET')
    .addOption(
      new Option('--format <format>', 'report format')
        .choices(['pretty', 'github'])
        .default('pretty'),
    )
    .option('--json', 'print the runs as JSON instead of the report')
    .option('--junit <file>', 'also write a JUnit XML report to this file (- prints it instead)')
    .option('--allow-env <envs>', 'unlock these locked environments for this run', collect)
    .option('-y, --yes', 'agree to calls that can change data')
    .option('--trust', 'trust the workspace for this run only, without saving it')
    .action(async (ids: string[], options) => {
      setExit(await testCommand(ids, options, stdoutOutput()));
    });

  program
    .command('trust')
    .description('show what a workspace may reach, and trust it so calls and tests may run')
    .argument('[path]', 'manifest file or project folder (default: the current folder)')
    .option('-y, --yes', 'trust without asking')
    .option('--revoke', 'stop trusting it')
    .action(async (path: string | undefined, options) => {
      setExit(await trustCommand(path, options, stdoutOutput(), terminalQuestion()));
    });

  program
    .command('scan')
    .description("look through a project's code and report what it is made of")
    .argument('[path]', 'project folder (default: the current folder)')
    .option('--json', 'print the scan as JSON')
    .option('-o, --out <file>', 'also write the JSON to this file')
    .action(async (path: string | undefined, options) => {
      setExit(await scanCommand(path, options, stdoutOutput()));
    });

  const skill = program
    .command('skill')
    .description('the agent skill that maps a repository: SKILL.md and its references');
  skill
    .command('install')
    .description("copy the skill where agents find it (this project's .claude/skills by default)")
    .addOption(
      new Option('--scope <scope>', 'this project, or your own skills folder')
        .choices(['project', 'user'])
        .default('project'),
    )
    .option('--dir <dir>', 'another skills folder, for agents that look elsewhere')
    .option('--force', 'replace an installed copy')
    .action(async (options) => {
      setExit(await skillInstallCommand(options, stdoutOutput()));
    });

  program
    .command('schema')
    .description('print the manifest JSON Schema, or write it to a file for offline editors')
    .option('-o, --out <file>', 'write the schema to this file instead of printing it')
    .option('--fragment', 'the schema of included files instead of the root manifest')
    .action(async (options) => {
      setExit(await schemaCommand(options, stdoutOutput()));
    });

  const exporting = program
    .command('export')
    .description("write the map or its tests in another tool's format");
  exporting
    .command('k6')
    .description('write load tests as a k6 script, for bigger loads or places the runner refuses')
    .argument('[tests...]', 'ids of the load tests (default: every load test)')
    .option(
      '-m, --manifest <path>',
      'manifest file or project folder (default: the current folder)',
    )
    .option(
      '-e, --env <env>',
      'environment whose URLs the script calls (default: the default one, or local)',
    )
    .option('-o, --out <file>', 'write the script to this file instead of printing it')
    .action(async (ids: string[], options) => {
      setExit(await exportK6Command(ids, options, stdoutOutput()));
    });
  exporting
    .command('mermaid')
    .description('write the map as a Mermaid flowchart, which GitHub and most docs sites draw')
    .option(
      '-m, --manifest <path>',
      'manifest file or project folder (default: the current folder)',
    )
    .option('-o, --out <file>', 'write the chart to this file instead of printing it')
    .option('--no-tech', "leave out each part's tech")
    .addOption(
      new Option('--direction <direction>', 'left to right, as the map reads, or top to bottom')
        .choices(['LR', 'TB'])
        .default('LR'),
    )
    .option('--markdown', 'wrap it in a ```mermaid block, ready to paste into a README')
    .action(async (options) => {
      setExit(await exportMermaidCommand(options, stdoutOutput()));
    });
  exporting
    .command('static')
    .description('write the map as a folder any web host can serve: read-only, it calls nothing')
    .option(
      '-m, --manifest <path>',
      'manifest file or project folder (default: the current folder)',
    )
    .requiredOption('-o, --out <folder>', 'the folder to write: new, empty, or an earlier export')
    .option('--with-addresses', "keep each environment's URLs and hosts")
    .option('--with-issues', 'keep the known issues')
    .action(async (options) => {
      setExit(await exportStaticCommand(options, stdoutOutput()));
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
