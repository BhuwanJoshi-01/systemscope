import { writeFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';
import { hasErrors, mermaidFlowchart, snapshotOf } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { exportK6 } from '../export/k6.ts';
import { ExportFolderError, writeStaticExport } from '../export/static.ts';
import { NotOwnError } from '../files/own.ts';
import { layoutFileOf, readLayout } from '../layout/file.ts';
import { loadManifest } from '../manifest/load.ts';
import { resolveUiDir } from '../runner/static.ts';
import { formatText, type Output, paint } from './output.ts';
import { pickEnvironment } from './test.ts';

/** A path as people read it: short inside the current folder, whole anywhere else. */
export function shownPath(cwd: string, path: string): string {
  const near = relative(cwd, path);
  return near === '' ? '.' : near.startsWith('..') ? path : near;
}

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
  const shown = shownPath(cwd, path);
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
  out.write(`${paint(out, 'green', '✔')} Wrote ${shownPath(cwd, path)}: ${parts}.\n`);
  return ExitCode.Ok;
}

export interface ExportStaticOptions {
  manifest?: string;
  out: string;
  /** Keep each environment's URLs and hosts. */
  withAddresses?: boolean;
  /** Keep the known issues. */
  withIssues?: boolean;
  cwd?: string;
  /** The built web UI to copy; found next to the CLI by default. */
  uiDir?: string;
}

/** How big a number of bytes is, for people. */
function size(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} kB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * `systemscope export static`: the map as a folder any web host can serve, such as GitHub Pages:
 * read-only, with no runner behind it. Nothing is called and no secret is read. Environment
 * addresses and issues stay out unless asked for.
 */
export async function exportStaticCommand(
  options: ExportStaticOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const loaded = await loadManifest(resolve(cwd, options.manifest ?? '.'));
  if (!loaded.manifest || !loaded.graph || hasErrors(loaded.diagnostics)) {
    out.write(formatText(loaded.diagnostics, out, cwd));
    out.write('Fix the problems in the manifest before exporting.\n');
    return ExitCode.Usage;
  }
  const ui = options.uiDir ?? resolveUiDir();
  if (!ui) {
    out.write(
      'The SystemScope web UI is not built, so there is nothing to show the map with. From the repository, run pnpm build.\n',
    );
    return ExitCode.Internal;
  }
  const base = dirname(loaded.path);
  const snapshot = snapshotOf(loaded.manifest, {
    files: loaded.files.map((file) => relative(base, file) || basename(file)),
    version: loaded.version,
    layout: await readLayout(layoutFileOf(loaded.path)),
    addresses: options.withAddresses === true,
    issues: options.withIssues === true,
  });
  const folder = resolve(cwd, options.out);
  let written: { files: number; bytes: number };
  try {
    written = await writeStaticExport(ui, folder, snapshot);
  } catch (error) {
    if (error instanceof ExportFolderError || error instanceof NotOwnError) {
      out.write(`${error.message}\n`);
      return ExitCode.Usage;
    }
    throw error;
  }
  const parts = loaded.graph.nodes.size === 1 ? '1 part' : `${loaded.graph.nodes.size} parts`;
  const shown = shownPath(cwd, folder);
  out.write(
    `${paint(out, 'green', '✔')} Wrote the ${loaded.manifest.name} map to ${shown}: ${parts}, ${written.files} files, ${size(written.bytes)}.\n`,
  );
  const left = [
    ...(options.withAddresses ? [] : ['environment addresses (--with-addresses keeps them)']),
    ...(options.withIssues ? [] : ['issues (--with-issues keeps them)']),
  ];
  if (left.length > 0) out.write(`  Left out: ${left.join(', ')}.\n`);
  out.write(
    '  Put the folder on any web host, such as GitHub Pages. Browsers do not run it from a file.\n',
  );
  return ExitCode.Ok;
}
