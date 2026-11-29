/**
 * Diagnostics: every problem SystemScope finds in a manifest, with a stable
 * code, a plain-language message, an optional hint and (once the loader has
 * mapped it back to the YAML) a file position.
 */

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type ManifestPath = (string | number)[];

export interface Diagnostic {
  code: DiagnosticCode;
  severity: DiagnosticSeverity;
  message: string;
  /** Where the problem is inside the merged manifest, for example ['nodes', 'api', 'uses', 0, 'to']. */
  path: ManifestPath;
  /** How to fix it, when there is a clear fix. */
  hint?: string;
  /** Filled in by the loader from the YAML source. */
  file?: string;
  line?: number;
  column?: number;
}

interface CodeInfo {
  title: string;
  severity: DiagnosticSeverity;
}

/** Every diagnostic code. The number groups them: 1xx files and schema, 2xx references, 3xx placeholders and secrets. */
export const DIAGNOSTIC_CODES = {
  SS100: { title: 'YAML syntax error', severity: 'error' },
  SS101: { title: 'Unknown key', severity: 'error' },
  SS102: { title: 'Invalid value', severity: 'error' },
  SS103: { title: 'Missing required key', severity: 'error' },
  SS104: { title: 'Wrong type', severity: 'error' },
  SS105: { title: 'Duplicate key', severity: 'error' },
  SS110: { title: 'Included file not found', severity: 'error' },
  SS111: { title: 'Include cycle', severity: 'error' },
  SS112: { title: 'Defined in two files', severity: 'error' },
  SS113: { title: 'Section not allowed in an included file', severity: 'warning' },
  SS114: { title: 'Project folder too wide', severity: 'error' },
  SS115: { title: 'Baseline outside the manifest folder', severity: 'error' },
  SS116: { title: 'Included file outside the manifest folder', severity: 'error' },
  SS200: { title: 'Unknown node', severity: 'error' },
  SS201: { title: 'Unknown group', severity: 'error' },
  SS202: { title: 'Unknown endpoint', severity: 'error' },
  SS203: { title: 'Unknown environment', severity: 'error' },
  SS204: { title: 'Unknown auth profile', severity: 'error' },
  SS205: { title: 'Unknown flow', severity: 'error' },
  SS206: { title: 'Hop does not match an edge', severity: 'error' },
  SS207: { title: 'Duplicate edge', severity: 'error' },
  SS208: { title: 'Node uses itself', severity: 'warning' },
  SS209: { title: 'Group cycle', severity: 'error' },
  SS210: { title: 'Step implies an undeclared edge', severity: 'warning' },
  SS211: { title: 'Unknown step', severity: 'error' },
  SS212: { title: 'Duplicate route', severity: 'warning' },
  SS213: { title: 'Several default environments', severity: 'warning' },
  SS214: { title: 'Node has no address in this environment', severity: 'info' },
  SS215: { title: 'Endpoint kind does not fit the node', severity: 'warning' },
  SS300: { title: 'Placeholder syntax error', severity: 'error' },
  SS301: { title: 'Secret in a plain-value field', severity: 'error' },
  SS302: { title: 'Possible real secret', severity: 'warning' },
  SS303: { title: 'Unknown variable', severity: 'warning' },
  SS304: { title: 'Variable not extracted before use', severity: 'warning' },
} as const satisfies Record<string, CodeInfo>;

export type DiagnosticCode = keyof typeof DIAGNOSTIC_CODES;

/** Builds a diagnostic with the code's default severity unless one is given. */
export function diagnostic(
  code: DiagnosticCode,
  path: ManifestPath,
  message: string,
  extra: { hint?: string; severity?: DiagnosticSeverity } = {},
): Diagnostic {
  const d: Diagnostic = {
    code,
    severity: extra.severity ?? DIAGNOSTIC_CODES[code].severity,
    message,
    path,
  };
  if (extra.hint) d.hint = extra.hint;
  return d;
}

/** Formats a path for people: nodes.api.uses[0].to */
export function formatPath(path: ManifestPath): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') out += `[${part}]`;
    else if (/^[A-Za-z_$][\w$-]*$/.test(part)) out += out ? `.${part}` : part;
    else out += `[${JSON.stringify(part)}]`;
  }
  return out || '(root)';
}

/** Errors first, then warnings, then info; then by file position, then by path. */
export function sortDiagnostics(list: readonly Diagnostic[]): Diagnostic[] {
  const rank: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, info: 2 };
  return [...list].sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] ||
      (a.file ?? '').localeCompare(b.file ?? '') ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.column ?? 0) - (b.column ?? 0) ||
      formatPath(a.path).localeCompare(formatPath(b.path)),
  );
}

export function hasErrors(list: readonly Diagnostic[]): boolean {
  return list.some((d) => d.severity === 'error');
}

/** Counts by severity, for summaries such as "2 errors, 1 warning". */
export function countBySeverity(list: readonly Diagnostic[]): Record<DiagnosticSeverity, number> {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const d of list) counts[d.severity] += 1;
  return counts;
}
