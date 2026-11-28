import { isAbsolute, relative, sep } from 'node:path';
import { styleText } from 'node:util';
import { countBySeverity, type Diagnostic, formatPath } from '@systemscope/spec';

type Style = Parameters<typeof styleText>[0];

/** Writes to stdout; colours only when stdout is a terminal and NO_COLOR is unset. */
export interface Output {
  write(text: string): void;
  color: boolean;
}

export function stdoutOutput(): Output {
  return {
    write: (text) => process.stdout.write(text),
    color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  };
}

export function paint(out: Output, style: Style, text: string): string {
  return out.color ? styleText(style, text, { validateStream: false }) : text;
}

function location(d: Diagnostic, cwd: string): string {
  const file = d.file ? relative(cwd, d.file) || d.file : '';
  if (!file) return formatPath(d.path);
  return d.line ? `${file}:${d.line}:${d.column ?? 1}` : file;
}

/** Human-readable diagnostics, one block per problem. */
export function formatText(diagnostics: readonly Diagnostic[], out: Output, cwd: string): string {
  const lines: string[] = [];
  const width = Math.min(40, Math.max(0, ...diagnostics.map((d) => location(d, cwd).length)));
  const severityStyle: Record<Diagnostic['severity'], Style> = {
    error: 'red',
    warning: 'yellow',
    info: 'cyan',
  };
  for (const d of diagnostics) {
    const where = location(d, cwd).padEnd(width);
    const severity = paint(out, severityStyle[d.severity], d.severity.padEnd(7));
    lines.push(`${where}  ${severity} ${paint(out, 'dim', d.code)}  ${d.message}`);
    if (d.hint)
      lines.push(
        `${' '.repeat(width + 2 + 8 + d.code.length + 2)}${paint(out, 'dim', `hint: ${d.hint}`)}`,
      );
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/** A path as people read it: relative inside the current folder, absolute outside it. */
export function displayPath(cwd: string, file: string): string {
  const rel = relative(cwd, file);
  return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel : file;
}

/** Text for the message part of a GitHub Actions workflow command. */
export const escapeData = (text: string): string =>
  text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** Text for a property (file, title) of a GitHub Actions workflow command. */
export const escapeProperty = (text: string): string =>
  escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** GitHub Actions workflow commands, so problems show up as annotations on pull requests. */
export function formatGithub(diagnostics: readonly Diagnostic[], cwd: string): string {
  const props = escapeProperty;
  return diagnostics
    .map((d) => {
      const level =
        d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'notice';
      const parts = [
        d.file ? `file=${props(relative(cwd, d.file) || d.file)}` : '',
        d.line ? `line=${d.line}` : '',
        d.column ? `col=${d.column}` : '',
        `title=${props(`${d.code}`)}`,
      ].filter(Boolean);
      return `::${level} ${parts.join(',')}::${escapeData(d.hint ? `${d.message} ${d.hint}` : d.message)}`;
    })
    .join('\n')
    .concat(diagnostics.length ? '\n' : '');
}

/** "2 errors, 1 warning" */
export function summarize(diagnostics: readonly Diagnostic[]): string {
  const counts = countBySeverity(diagnostics);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return [plural(counts.error, 'error'), plural(counts.warning, 'warning')].join(', ');
}
