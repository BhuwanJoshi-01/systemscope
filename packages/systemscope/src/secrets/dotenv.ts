export interface DotenvProblem {
  /** 1-based line where the problem starts. */
  line: number;
  /** What is wrong. Never contains a value from the file: values are often secrets. */
  message: string;
}

export interface DotenvFile {
  values: Map<string, string>;
  problems: DotenvProblem[];
}

const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };

/**
 * Reads a `.env` file the way most tools do:
 *
 * - `KEY=value` lines, blank lines and `#` comments, with an optional `export ` prefix;
 * - unquoted values end at ` #` (a comment) and are trimmed;
 * - values in single quotes or backticks are taken as written; values in double quotes
 *   understand `\n`, `\r`, `\t`, `\"` and `\\`; quoted values may span several lines.
 *
 * References such as `$OTHER` are not expanded, because tools disagree on how. When a key
 * appears twice, the later line wins. Lines that cannot be read are reported, never guessed.
 */
export function parseDotenv(text: string): DotenvFile {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const values = new Map<string, string>();
  const problems: DotenvProblem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const start = i + 1;
    const line = (lines[i] ?? '').trim();
    if (line === '' || line.startsWith('#')) continue;

    const body = line.startsWith('export ') ? line.slice(7).trimStart() : line;
    const equals = body.indexOf('=');
    if (equals === -1) {
      problems.push({ line: start, message: 'Expected KEY=value.' });
      continue;
    }
    const key = body.slice(0, equals).trim();
    if (!KEY.test(key)) {
      problems.push({
        line: start,
        message: 'A key must start with a letter or _ and contain only letters, digits, _ . and -.',
      });
      continue;
    }

    let rest = body.slice(equals + 1).trimStart();
    const quote = rest[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      // Collect lines until the closing quote, which may be on a later line.
      let raw = rest.slice(1);
      let close = closingQuote(raw, quote);
      while (close === -1 && i + 1 < lines.length) {
        i += 1;
        raw += `\n${lines[i] ?? ''}`;
        close = closingQuote(raw, quote);
      }
      if (close === -1) {
        problems.push({ line: start, message: `The value of ${key} has no closing ${quote}.` });
        continue;
      }
      const after = raw.slice(close + 1).trim();
      if (after !== '' && !after.startsWith('#')) {
        problems.push({
          line: start,
          message: `Unexpected text after the closing ${quote} in the value of ${key}.`,
        });
        continue;
      }
      const inner = raw.slice(0, close);
      values.set(key, quote === '"' ? unescapeDoubleQuoted(inner) : inner);
      continue;
    }

    const comment = rest.search(/\s#/);
    if (comment !== -1) rest = rest.slice(0, comment);
    values.set(key, rest.trim());
  }
  return { values, problems };
}

/** Index of the quote that closes a value, skipping `\"` inside double quotes. */
function closingQuote(text: string, quote: string): number {
  for (let i = 0; i < text.length; i++) {
    if (quote === '"' && text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return -1;
}

function unescapeDoubleQuoted(text: string): string {
  return text.replace(/\\(.)/g, (whole, char: string) => ESCAPES[char] ?? whole);
}
