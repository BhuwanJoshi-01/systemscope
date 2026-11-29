import { spawn } from 'node:child_process';
import { relative } from 'node:path';
import { countBySeverity } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { findManifest } from '../manifest/load.ts';
import { DEFAULT_PORT, startRunner } from '../runner/server.ts';
import { type Output, paint } from './output.ts';

export interface ServeOptions {
  port?: string;
  open?: boolean;
  cwd?: string;
  /** False when the project has no code to compare the map with, like the demo. */
  drift?: boolean;
}

/** Opens a URL in the default browser; failures are ignored (the link is printed anyway). */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const command = platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '""', url] : [url];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // no browser available: the printed link still works
  }
}

/** `systemscope serve [path]`: runs the local runner and the web UI. */
export async function serveCommand(
  path: string | undefined,
  options: ServeOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const manifestPath = await findManifest(path ?? cwd);
  if (!manifestPath) {
    out.write(
      `${paint(out, 'red', '✖')} No systemscope.yaml found. Run \`systemscope init\` first.\n`,
    );
    return ExitCode.Usage;
  }
  const explicitPort = options.port !== undefined;
  const port = explicitPort ? Number(options.port) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    out.write(`${paint(out, 'red', '✖')} --port must be a number between 0 and 65535.\n`);
    return ExitCode.Usage;
  }

  let runner: Awaited<ReturnType<typeof startRunner>>;
  try {
    runner = await startRunner({
      manifestPath,
      port,
      portFallback: !explicitPort,
      // A fixed sign-in token for automation (browser tests); random otherwise.
      token: process.env.SYSTEMSCOPE_TOKEN || undefined,
      ...(options.drift === false ? { drift: false } : {}),
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      out.write(
        `${paint(out, 'red', '✖')} Port ${port} is in use. Pick another one with --port.\n`,
      );
      return ExitCode.Usage;
    }
    throw error;
  }

  const loaded = runner.workspace.current;
  const name = loaded?.manifest?.name ?? relative(cwd, manifestPath);
  out.write(
    `\n  ${paint(out, 'bold', 'SystemScope')} is running for ${paint(out, 'cyan', name)}\n\n`,
  );
  out.write(`  Open  ${paint(out, 'underline', runner.url)}\n`);
  for (const problem of runner.configProblems) {
    out.write(`  ${paint(out, 'yellow', problem)}\n`);
  }
  out.write(`  File  ${relative(cwd, manifestPath) || manifestPath}\n`);
  if (loaded) {
    const counts = countBySeverity(loaded.diagnostics);
    if (counts.error) {
      out.write(
        `  ${paint(out, 'yellow', `The manifest has ${counts.error} error(s); the map shows the problems.`)}\n`,
      );
    }
  }
  out.write(
    `\n  ${paint(out, 'dim', 'The link is for you only: it signs this browser in. Press Ctrl+C to stop.')}\n\n`,
  );
  if (options.open !== false) openBrowser(runner.url);

  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      void runner.close().then(resolve);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
  out.write('  Stopped.\n');
  return ExitCode.Ok;
}
