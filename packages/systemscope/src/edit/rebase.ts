import type { EditOp, ManifestPath } from '@systemscope/spec';
import { sameValue } from './yaml-edit.ts';

/** The value at a path, or undefined when the path goes through something that is not there. */
function valueAt(value: unknown, path: ManifestPath): unknown {
  let here = value;
  for (const step of path) {
    if (here === null || typeof here !== 'object') return undefined;
    here = (here as Record<string | number, unknown>)[step];
  }
  return here;
}

/**
 * The paths a set of edits changes that also changed between the version the edits were made
 * against and the manifest now. Edits to anything else can be replayed on the newer version:
 * other people's changes are kept, and so are these.
 */
export function conflictsBetween(
  base: unknown,
  current: unknown,
  edits: readonly EditOp[],
): ManifestPath[] {
  const seen = new Set<string>();
  const conflicts: ManifestPath[] = [];
  for (const { path } of edits) {
    const key = JSON.stringify(path);
    if (seen.has(key) || sameValue(valueAt(base, path), valueAt(current, path))) continue;
    seen.add(key);
    conflicts.push(path);
  }
  return conflicts;
}
