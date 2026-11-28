import { relative } from 'node:path';
import { hasErrors } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { loadManifest } from '../manifest/load.ts';
import { formatGithub, formatText, type Output, paint, summarize } from './output.ts';

/** "1 node", "2 nodes". */
export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

export interface ValidateOptions {
  format?: 'text' | 'json' | 'github';
  json?: boolean;
  strict?: boolean;
  cwd?: string;
}

/** `systemscope validate [path]`: checks a manifest and prints every problem. */
export async function validateCommand(
  path: string | undefined,
  options: ValidateOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const format = options.json ? 'json' : (options.format ?? 'text');
  const result = await loadManifest(path ?? cwd);
  const failed = hasErrors(result.diagnostics);
  const warned = result.diagnostics.some((d) => d.severity === 'warning');
  const code = failed ? ExitCode.Usage : warned && options.strict ? ExitCode.Failed : ExitCode.Ok;

  if (format === 'json') {
    out.write(
      `${JSON.stringify(
        {
          ok: code === ExitCode.Ok,
          manifest: result.path,
          files: result.files,
          version: result.version,
          diagnostics: result.diagnostics,
        },
        null,
        2,
      )}\n`,
    );
    return code;
  }
  if (format === 'github') {
    out.write(formatGithub(result.diagnostics, cwd));
    return code;
  }

  out.write(formatText(result.diagnostics, out, cwd));
  const name = relative(cwd, result.path) || result.path;
  if (failed || (warned && options.strict)) {
    out.write(`\n${paint(out, 'red', '✖')} ${name}: ${summarize(result.diagnostics)}\n`);
  } else if (result.graph) {
    const g = result.graph;
    const flows = Object.keys(result.manifest?.flows ?? {}).length;
    const tests = Object.keys(result.manifest?.tests ?? {}).length;
    const extra = warned ? ` (${summarize(result.diagnostics)})` : '';
    out.write(
      `${result.diagnostics.length ? '\n' : ''}${paint(out, 'green', '✔')} ${name} is valid: ${count(g.nodes.size, 'node')}, ${count(g.edges.length, 'edge')}, ${count(g.endpoints.size, 'endpoint')}, ${count(flows, 'flow')}, ${count(tests, 'test')}${extra}.\n`,
    );
  }
  return code;
}
