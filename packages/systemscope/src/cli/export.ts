import { writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { hasErrors, mermaidFlowchart } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { exportK6 } from '../export/k6.ts';
import { loadManifest } from '../manifest/load.ts';
import { formatText, type Output, paint } from './output.ts';
import { pickEnvironment } from './test.ts';

export interface ExportK6Options {
  manifest?: string;
  env?: string;
  out?: string;
  cwd?: string;
}

/**
 * `systemscope export k6`: writes load tests as a k6 script, for loads bigger than the runner
 * allows or in places it refuses, such as production. Nothing is called and no secret is read:
 * the script reads secrets from k6's environment when it runs.
 */
export async function exportK6Command(
  ids: readonly string[],
  options: ExportK6Options,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const fail = (text: string) => {
    out.write(`${text}\n`);
    return ExitCode.Usage;
  };
  const loaded = await loadManifest(resolve(cwd, options.manifest ?? '.'));
  if (!loaded.manifest || !loaded.graph || hasErrors(loaded.diagnostics)) {
    out.write(formatText(loaded.diagnostics, out, cwd));
    return fail('Fix the problems in the manifest before exporting.');
  }
  const { manifest, graph } = loaded;
  const picked = pickEnvironment(manifest, options.env);
  if ('error' in picked) return fail(picked.error);

  const tests = manifest.tests ?? {};
  for (const id of ids) {
    const test = Object.hasOwn(tests, id) ? tests[id] : undefined;
    if (!test) return fail(`There is no test ${id}.`);
    if (test.type !== 'load') return fail(`${id} is a ${test.type} test, not a load test.`);
  }
  const chosen =
    ids.length > 0
      ? [...ids]
      : Object.entries(tests).flatMap(([id, test]) => (test.type === 'load' ? [id] : []));
  if (chosen.length === 0) {
    return fail('The manifest has no load tests. Add one under tests: with type: load.');
  }

  const { script, notes } = exportK6(manifest, graph, chosen, picked.env);
  if (!options.out) {
    // The notes are at the top of the script, as comments.
    out.write(script);
    return ExitCode.Ok;
  }
  const path = resolve(cwd, options.out);
  await writeFile(path, script);
  const shown = relative(cwd, path) || path;
  const count = chosen.length === 1 ? '1 load test' : `${chosen.length} load tests`;
  out.write(`${paint(out, 'green', '✔')} Wrote ${shown}: ${count} for ${picked.env}.\n`);
  for (const note of notes) out.write(`  ${paint(out, 'yellow', '!')} ${note}\n`);
  const run = script
    .split('\n')[1]
    ?.replace(/^\/\/ Run it with: /, '')
    .replace('<this file>', shown);
  if (run) out.write(`  Run it with: ${run}\n`);
  return ExitCode.Ok;
}

export interface ExportMermaidOptions {
  manifest?: string;
  out?: string;
  /** False with --no-tech. */
  tech?: boolean;
  direction?: 'LR' | 'TB';
  /** Wrapped in a fenced block, ready to paste into Markdown. */
  markdown?: boolean;
  cwd?: string;
}

/**
 * `systemscope export mermaid`: the map as a Mermaid flowchart, which GitHub and most
 * documentation sites draw. Nothing is called and no secret is read.
 */
export async function exportMermaidCommand(
  options: ExportMermaidOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const loaded = await loadManifest(resolve(cwd, options.manifest ?? '.'));
  if (!loaded.manifest || !loaded.graph || hasErrors(loaded.diagnostics)) {
    out.write(formatText(loaded.diagnostics, out, cwd));
    out.write('Fix the problems in the manifest before exporting.\n');
    return ExitCode.Usage;
  }
  const chart = mermaidFlowchart(loaded.graph, {
    title: loaded.manifest.name,
    tech: options.tech !== false,
    direction: options.direction ?? 'LR',
  });
  const text = options.markdown ? `\`\`\`mermaid\n${chart}\`\`\`\n` : chart;
  if (!options.out) {
    out.write(text);
    return ExitCode.Ok;
  }
  const path = resolve(cwd, options.out);
  await writeFile(path, text);
  const parts = loaded.graph.nodes.size === 1 ? '1 part' : `${loaded.graph.nodes.size} parts`;
  out.write(`${paint(out, 'green', '✔')} Wrote ${relative(cwd, path) || path}: ${parts}.\n`);
  return ExitCode.Ok;
}
