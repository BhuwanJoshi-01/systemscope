import type { StoredRequest } from '@systemscope/spec';

const REDACTED = '[redacted]';

/**
 * Headers curl sets by itself, or that would be wrong when copied. The traceparent is the run's
 * own: a copy sent later would claim to be part of a trace that is over.
 */
const SKIP = new Set([
  'content-length',
  'host',
  'connection',
  'user-agent',
  'accept-encoding',
  'traceparent',
]);

/** A shell variable name for a hidden value, from where it was: "x-api-key" gives X_API_KEY. */
export function variableName(context: string): string {
  const name = context
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  if (name === '') return 'SECRET';
  return /^[A-Z_]/.test(name) ? name : `V_${name}`;
}

const single = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * Quotes text for a POSIX shell. Hidden values become `${NAME}` inside double quotes, so the
 * person sets them as variables instead of the command ever holding a secret.
 */
function quote(text: string, name: (index: number) => string, used: Set<string>): string {
  if (!text.includes(REDACTED)) return single(text);
  const parts = text.split(REDACTED);
  const escapeLiteral = (literal: string) => literal.replace(/[\\"`$]/g, '\\$&');
  let out = '';
  parts.forEach((part, index) => {
    out += escapeLiteral(part);
    if (index < parts.length - 1) {
      const variable = name(index);
      used.add(variable);
      out += `\${${variable}}`;
    }
  });
  return `"${out}"`;
}

/** The JSON field holding each hidden value in a body, in order, to name its variable. */
function bodyNames(body: string): string[] {
  return [...body.matchAll(/"([^"\\]+)"\s*:\s*"\[redacted\]"/g)].map((m) =>
    variableName(m[1] as string),
  );
}

/**
 * A curl command for a stored (already redacted) request. Hidden values become shell variables
 * named after where they were, listed in a first comment line, so the command holds no secret.
 */
export function curlFor(request: StoredRequest): string {
  const used = new Set<string>();
  const lines: string[] = [];

  let url: URL | undefined;
  try {
    url = new URL(request.url);
  } catch {
    url = undefined;
  }
  const queryNames = url
    ? [...url.searchParams.entries()]
        .filter(([, v]) => v === REDACTED)
        .map(([k]) => variableName(k))
    : [];
  const shownUrl = request.url.replaceAll(encodeURIComponent(REDACTED), REDACTED);
  const method = request.method.toUpperCase();
  lines.push(
    `curl${method === 'GET' ? '' : ` -X ${method}`} ${quote(shownUrl, (i) => queryNames[i] ?? 'SECRET', used)}`,
  );

  for (const [name, value] of Object.entries(request.headers)) {
    if (SKIP.has(name.toLowerCase())) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      lines.push(`-H ${quote(`${name}: ${item}`, () => variableName(name), used)}`);
    }
  }

  if (request.body !== undefined && request.body !== '') {
    const names = bodyNames(request.body);
    lines.push(`--data-raw ${quote(request.body, (i) => names[i] ?? 'SECRET', used)}`);
  }

  const command = lines.join(' \\\n  ');
  return used.size > 0
    ? `# Set first: ${[...used].map((v) => `${v}=…`).join(' ')}\n${command}`
    : command;
}
