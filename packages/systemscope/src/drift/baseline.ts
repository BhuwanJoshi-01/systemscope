import { readFile, rename, writeFile } from 'node:fs/promises';
import type { DriftItem } from '@systemscope/spec';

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

/** The fingerprints in a baseline file; none when the file does not exist. */
export async function readBaseline(path: string): Promise<Set<string>> {
  const text = await readFile(path, 'utf8').catch(() => undefined);
  if (text === undefined) return new Set();
  const parsed = JSON.parse(text) as Partial<BaselineFile>;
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
  const temp = `${path}.tmp`;
  await writeFile(temp, `${JSON.stringify(body, null, 2)}\n`);
  await rename(temp, path);
  return fingerprints.length;
}
