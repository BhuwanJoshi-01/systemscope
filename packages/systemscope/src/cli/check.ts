import { resolve } from 'node:path';
import { type DriftItem, hasErrors } from '@systemscope/spec';
import { BaselineError, writeBaseline } from '../drift/baseline.ts';
import { openDrift } from '../drift/open.ts';
import { ExitCode } from '../exit-codes.ts';
import { NotOwnError } from '../files/own.ts';
import { loadManifest } from '../manifest/load.ts';
import { scanProject } from '../scan/scan.ts';
import {
  displayPath,
  escapeData,
  escapeProperty,
  formatText,
  type Output,
  paint,
} from './output.ts';

export interface CheckOptions {
  format?: 'text' | 'json' | 'github' | 'markdown';
  json?: boolean;
  /** Warnings fail too. */
  strict?: boolean;
  /** Save today's drift as known, so only new drift fails. */
  updateBaseline?: boolean;
  cwd?: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function tally(items: readonly DriftItem[]) {
  return {
    error: items.filter((i) => i.severity === 'error').length,
    warning: items.filter((i) => i.severity === 'warning').length,
    info: items.filter((i) => i.severity === 'info').length,
  };
}

/**
 * `systemscope check [path]`: validates the manifest, scans the code and reports where they
 * disagree. It makes no calls and reads no secrets, so it is safe on pull requests from forks.
 * Exit code 0 when the map matches, 1 for drift (warnings too with --strict), 2 for a manifest
 * with errors.
 */
export async function checkCommand(
  path: string | undefined,
  options: CheckOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const format = options.json ? 'json' : (options.format ?? 'text');
  const loaded = await loadManifest(resolve(cwd, path ?? '.'));
  if (!loaded.manifest || !loaded.graph || hasErrors(loaded.diagnostics)) {
    if (format === 'json') {
      out.write(`${JSON.stringify({ ok: false, diagnostics: loaded.diagnostics }, null, 2)}\n`);
    } else {
      out.write(formatText(loaded.diagnostics, out, cwd));
      out.write('Fix the problems in the manifest before checking it against the code.\n');
    }
    return ExitCode.Usage;
  }

  const scan = await scanProject(loaded.projectRoot);
  let drift: Awaited<ReturnType<typeof openDrift>>;
  try {
    drift = await openDrift({ ...loaded, manifest: loaded.manifest, graph: loaded.graph }, scan);
  } catch (error) {
    if (!(error instanceof BaselineError)) throw error;
    out.write(`${paint(out, 'red', '✖')} ${error.message}\n`);
    return ExitCode.Usage;
  }
  const { report, kept, ignored, baselinePath } = drift;

  if (options.updateBaseline) {
    let saved: number;
    try {
      saved = await writeBaseline(baselinePath, kept);
    } catch (error) {
      if (!(error instanceof NotOwnError)) throw error;
      out.write(`${paint(out, 'red', '✖')} ${error.message}\n`);
      return ExitCode.Usage;
    }
    out.write(
      `Saved ${plural(saved, 'known drift item')} to ${displayPath(cwd, baselinePath)}. check passes until something new drifts.\n`,
    );
    return ExitCode.Ok;
  }

  const items = drift.open;
  const baselined = drift.baselined;
  const counts = tally(items);
  const failed = counts.error > 0 || (options.strict === true && counts.warning > 0);
  const code = failed ? ExitCode.Failed : ExitCode.Ok;
  /** Paths in reports are relative to where the command runs, as CI annotations need. */
  const shown = (file: string) => displayPath(cwd, resolve(loaded.projectRoot, file));

  if (format === 'json') {
    out.write(
      `${JSON.stringify({ ok: !failed, counts, baselined, ignored, compared: { nodes: report.nodes, routes: report.routes }, items }, null, 2)}\n`,
    );
    return code;
  }
  if (format === 'github') {
    for (const item of items) {
      const level =
        item.severity === 'error' ? 'error' : item.severity === 'warning' ? 'warning' : 'notice';
      const props = [
        item.at ? `file=${escapeProperty(shown(item.at.file))}` : '',
        item.at?.line ? `line=${item.at.line}` : '',
        item.at?.column ? `col=${item.at.column}` : '',
        `title=${escapeProperty(TITLE[item.kind])}`,
      ].filter(Boolean);
      const fix = item.suggestion
        ? `\nAdd under ${item.suggestion.under} in ${shown(item.suggestion.file)}:\n${item.suggestion.yaml}`
        : '';
      out.write(`::${level} ${props.join(',')}::${escapeData(item.message + fix)}\n`);
    }
    out.write(`${summary(counts, baselined, ignored, report)}\n`);
    return code;
  }
  if (format === 'markdown') {
    out.write(markdown(items, counts, baselined, ignored, report, shown));
    return code;
  }

  for (const item of items) {
    const mark =
      item.severity === 'error'
        ? paint(out, 'red', '✖')
        : item.severity === 'warning'
          ? paint(out, 'yellow', '!')
          : paint(out, 'dim', '·');
    const at = item.at
      ? paint(
          out,
          'dim',
          `  ${shown(item.at.file)}${item.at.line ? `:${item.at.line}` : ''}${item.at.column ? `:${item.at.column}` : ''}`,
        )
      : '';
    out.write(`${mark} ${item.message}${at}\n`);
    if (item.suggestion) {
      out.write(
        paint(
          out,
          'dim',
          `    add under ${item.suggestion.under} in ${shown(item.suggestion.file)}:\n`,
        ),
      );
      out.write(`      ${item.suggestion.yaml}\n`);
    }
  }
  if (items.length > 0) out.write('\n');
  const symbol = failed ? paint(out, 'red', '✖') : paint(out, 'green', '✔');
  out.write(`${symbol} ${summary(counts, baselined, ignored, report)}\n`);
  return code;
}

const TITLE: Record<DriftItem['kind'], string> = {
  'endpoint-missing-in-map': 'Not on the map',
  'endpoint-missing-in-code': 'Not in the code',
  'edge-missing-in-map': 'Arrow not on the map',
  'node-missing-in-map': 'Part not on the map',
  'code-folder-missing': 'Code folder missing',
  'evidence-stale': 'Stale evidence',
  unverifiable: 'Not checked',
};

/** "The map matches the code: 2 parts and 14 routes compared." or the counts of what did not. */
function summary(
  counts: ReturnType<typeof tally>,
  baselined: number,
  ignored: number,
  report: { nodes: number; routes: number },
): string {
  const compared = `${plural(report.nodes, 'part')} and ${plural(report.routes, 'route')} compared`;
  const extra = [
    baselined ? `${baselined} known in the baseline` : '',
    ignored ? `${ignored} ignored` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const tail = extra ? `; ${extra}` : '';
  if (counts.error === 0 && counts.warning === 0)
    return `The map matches the code: ${compared}${tail}.`;
  const parts = [
    counts.error ? plural(counts.error, 'error') : '',
    counts.warning ? plural(counts.warning, 'warning') : '',
    counts.info ? plural(counts.info, 'note') : '',
  ].filter(Boolean);
  return `${parts.join(', ')}: ${compared}${tail}.`;
}

/** A report for a pull request comment: a table, then the YAML to add. */
function markdown(
  items: readonly DriftItem[],
  counts: ReturnType<typeof tally>,
  baselined: number,
  ignored: number,
  report: { nodes: number; routes: number },
  shown: (file: string) => string,
): string {
  const lines = [`### SystemScope check`, '', summary(counts, baselined, ignored, report), ''];
  if (items.length > 0) {
    lines.push('| | What | Where |', '|---|---|---|');
    for (const item of items) {
      const mark = item.severity === 'error' ? '❌' : item.severity === 'warning' ? '⚠️' : 'ℹ️';
      const at = item.at
        ? `\`${shown(item.at.file)}${item.at.line ? `:${item.at.line}` : ''}\``
        : '';
      lines.push(`| ${mark} | ${item.message.replace(/\|/g, '\\|')} | ${at} |`);
    }
    const fixes = items.filter((i) => i.suggestion);
    if (fixes.length > 0) {
      lines.push('', '<details><summary>Add to the map</summary>', '', '```yaml');
      for (const item of fixes) {
        lines.push(
          `# under ${item.suggestion?.under} in ${shown(item.suggestion?.file ?? '')}`,
          item.suggestion?.yaml ?? '',
        );
      }
      lines.push('```', '', '</details>');
    }
  }
  return `${lines.join('\n')}\n`;
}
