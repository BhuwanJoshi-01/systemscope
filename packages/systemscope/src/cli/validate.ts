import { relative } from 'node:path';
import { hasErrors } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { loadManifest } from '../manifest/load.ts';
import { formatGithub, formatText, type Output, paint, summarize } from './output.ts';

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
      `${result.diagnostics.length ? '\n' : ''}${paint(out, 'green', '✔')} ${name} is valid: ${g.nodes.size} nodes, ${g.edges.length} edges, ${g.endpoints.size} endpoints, ${flows} flows, ${tests} tests${extra}.\n`,
    );
  }
  return code;
}
