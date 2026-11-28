import { evaluateJsonPath, JsonPathError } from '@systemscope/spec';

/** The parts of an answer that values can be read from. */
export interface Answer {
  status: number;
  headers: Readonly<Record<string, string | readonly string[]>>;
  body: Uint8Array;
}

/** Cookies an answer sets, by name, without their attributes. */
export function cookiesOf(headers: Answer['headers']): Map<string, string> {
  const cookies = new Map<string, string>();
  const raw = headers['set-cookie'];
  for (const line of typeof raw === 'string' ? [raw] : (raw ?? [])) {
    const pair = line.split(';', 1)[0] ?? '';
    const equals = pair.indexOf('=');
    if (equals <= 0) continue;
    const name = pair.slice(0, equals).trim();
    const value = pair
      .slice(equals + 1)
      .trim()
      .replace(/^"(.*)"$/, '$1');
    cookies.set(name, value);
  }
  return cookies;
}

/** A header's value, whatever the case of its name; repeated headers are joined with ", ". */
export function headerOf(headers: Answer['headers'], name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return typeof value === 'string' ? value : value.join(', ');
  }
  return undefined;
}

const NOT_JSON = Symbol('not json');

/**
 * Reads the values an `extract:` map asks for: `$.path` from a JSON body, `header:name`,
 * `cookie:name` or `status`. Every problem is reported, not only the first, so one failed
 * sign-in explains everything that was missing.
 */
export function extractAll(
  spec: Readonly<Record<string, string>>,
  answer: Answer,
): { values: Record<string, unknown>; problems: string[] } {
  const values: Record<string, unknown> = {};
  const problems: string[] = [];
  let body: unknown;
  const json = () => {
    if (body === undefined) {
      try {
        body = JSON.parse(Buffer.from(answer.body).toString('utf8'));
      } catch {
        body = NOT_JSON;
      }
    }
    return body;
  };

  for (const [name, source] of Object.entries(spec)) {
    if (source === 'status') {
      values[name] = answer.status;
    } else if (source.startsWith('header:')) {
      const header = source.slice(7);
      const value = headerOf(answer.headers, header);
      if (value === undefined) problems.push(`${name}: the answer has no ${header} header.`);
      else values[name] = value;
    } else if (source.startsWith('cookie:')) {
      const cookie = source.slice(7);
      const value = cookiesOf(answer.headers).get(cookie);
      if (value === undefined) problems.push(`${name}: the answer set no ${cookie} cookie.`);
      else values[name] = value;
    } else if (source.startsWith('$')) {
      const document = json();
      if (document === NOT_JSON) {
        problems.push(`${name}: the answer is not JSON, so ${source} cannot be read.`);
        continue;
      }
      try {
        const found = evaluateJsonPath(document, source);
        if (found.found) values[name] = found.value;
        else problems.push(`${name}: the answer has nothing at ${found.missing}.`);
      } catch (error) {
        problems.push(`${name}: ${error instanceof JsonPathError ? error.message : String(error)}`);
      }
    } else {
      problems.push(`${name}: "${source}" is not a JSON path, header:, cookie: or status.`);
    }
  }
  return { values, problems };
}
