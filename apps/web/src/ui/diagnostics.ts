import { type Diagnostic, sortDiagnostics } from '@systemscope/spec';
import { plural } from './words.ts';

/** The folder that holds the manifest, with its trailing separator. */
function folderOf(manifestPath: string): string {
  const cut = Math.max(manifestPath.lastIndexOf('/'), manifestPath.lastIndexOf('\\'));
  return manifestPath.slice(0, cut + 1);
}

/**
 * `file:line:col` for a diagnostic, with the file relative to the manifest's folder,
 * the way editors and terminals print locations.
 */
export function locationOf(d: Diagnostic, manifestPath: string): string | undefined {
  if (!d.file) return undefined;
  const folder = folderOf(manifestPath);
  const file = folder && d.file.startsWith(folder) ? d.file.slice(folder.length) : d.file;
  return d.line ? `${file}:${d.line}:${d.column ?? 1}` : file;
}

/** Only the errors, in file and line order. */
export function errorsIn(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return sortDiagnostics(diagnostics).filter((d) => d.severity === 'error');
}

/** Stable React keys for a list that may hold the same diagnostic twice. */
export function diagnosticKeys(diagnostics: readonly Diagnostic[]): string[] {
  const seen = new Map<string, number>();
  return diagnostics.map((d) => {
    const base = `${d.code}:${d.file ?? ''}:${d.line ?? ''}:${d.column ?? ''}:${d.message}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  });
}

/** "none", "1 error", "2 errors and 1 warning": counts in words, leaving out zeros. */
export function summarizeProblems(counts: { error: number; warning: number }): string {
  const parts = [
    counts.error > 0 ? plural(counts.error, 'error') : '',
    counts.warning > 0 ? plural(counts.warning, 'warning') : '',
  ].filter(Boolean);
  return parts.length === 0 ? 'none' : parts.join(' and ');
}
