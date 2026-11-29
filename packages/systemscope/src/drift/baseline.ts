import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import type { DriftItem } from '@systemscope/spec';
import { READ_OWN, refuseLink } from '../files/own.ts';

/** The baseline file used when the manifest names none, next to the manifest. */
export const DEFAULT_BASELINE = 'systemscope.baseline.json';

/** A glob as a regular expression: `*` within a folder, `**` across folders, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let pattern = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i] as string;
    if (char === '*' && glob[i + 1] === '*') {
      // `**/` matches no folders or any number of them.
      if (glob[i + 2] === '/') {
        pattern += '(?:.*/)?';
        i += 2;
      } else {
        pattern += '.*';
        i += 1;
      }
    } else if (char === '*') pattern += '[^/]*';
    else if (char === '?') pattern += '[^/]';
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${pattern}$`);
}

/** True when an ignore pattern names the item's fingerprint or the file it points at. */
export function isIgnored(item: DriftItem, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    const glob = globToRegExp(pattern);
    return glob.test(item.fingerprint) || (item.at?.file !== undefined && glob.test(item.at.file));
  });
}

interface BaselineFile {
  version: 1;
  /** Fingerprints of drift that is known and accepted, sorted. */
  fingerprints: string[];
}

/** A baseline file that cannot be used: a link, or not JSON. */
export class BaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BaselineError';
  }
}

/** The fingerprints in a baseline file; none when the file does not exist. */
export async function readBaseline(path: string): Promise<Set<string>> {
  let text: string;
  try {
    // A baseline is SystemScope's own file: never read through a link.
    text = await readFile(path, { encoding: 'utf8', flag: READ_OWN });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return new Set();
    if (code === 'ELOOP')
      throw new BaselineError(
        `The baseline ${path} is a link. Remove it, and run check --update-baseline again.`,
      );
    throw error;
  }
  let parsed: Partial<BaselineFile>;
  try {
    parsed = JSON.parse(text) as Partial<BaselineFile>;
  } catch {
    throw new BaselineError(
      `The baseline ${path} is not valid JSON. Fix it, or run check --update-baseline to write it again.`,
    );
  }
  return new Set(
    Array.isArray(parsed.fingerprints)
      ? parsed.fingerprints.filter((f) => typeof f === 'string')
      : [],
  );
}

/** Saves the drift that is known today, so only new drift fails from now on. */
export async function writeBaseline(path: string, items: readonly DriftItem[]): Promise<number> {
  const fingerprints = [
    ...new Set(items.filter((i) => i.severity !== 'info').map((i) => i.fingerprint)),
  ].sort();
  const body: BaselineFile = { version: 1, fingerprints };
  // Never through a link where the baseline goes, and never through one planted as the
  // temporary file: a new file with an unguessable name, renamed into place.
  await refuseLink(path);
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx' });
  await rename(temp, path);
  return fingerprints.length;
}
