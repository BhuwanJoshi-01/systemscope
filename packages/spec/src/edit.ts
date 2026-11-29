import { z } from 'zod';
import type { ManifestPath } from './diagnostics.ts';
import type { Addition } from './drift.ts';

/**
 * One change to a manifest, as the map's edit mode makes it and the runner writes it back to
 * YAML. Paths are manifest paths, such as `['nodes', 'api', 'label']`: the runner finds the file
 * that holds each one, so an edit never needs to know how the manifest is split into files.
 */
export type EditOp =
  | {
      /** Sets the value at a path: replaces it, or adds the key to its map. */
      op: 'set';
      path: ManifestPath;
      value: unknown;
      /**
       * For a new entry of a section that files share, such as a node or a test: the file to
       * write it in, relative to the root manifest's folder. The root manifest by default.
       */
      file?: string;
    }
  | {
      /** Adds an item at the end of the list at a path, making the list when there is none. */
      op: 'append';
      path: ManifestPath;
      value: unknown;
    }
  | {
      /** Removes a key from its map, or an item from its list. */
      op: 'remove';
      path: ManifestPath;
    };

/** An edit that does not fit the manifest it is applied to. */
export class EditError extends Error {
  readonly path: ManifestPath;
  constructor(message: string, path: ManifestPath) {
    super(message);
    this.name = 'EditError';
    this.path = path;
  }
}

type Container = Record<string, unknown> | unknown[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const shown = (path: ManifestPath) => path.map(String).join('.');

/** A deep copy of plain data, the maps, lists and scalars manifests are made of. */
function copy<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copy) as T;
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) as T;
  }
  return value;
}

/** The map or list a path's last step is taken in. Every step before it must already exist. */
function parentOf(root: unknown, path: ManifestPath): Container {
  let here: unknown = root;
  for (const step of path.slice(0, -1)) {
    if (Array.isArray(here) && typeof step === 'number') here = here[step];
    else if (isRecord(here) && typeof step === 'string') here = here[step];
    else here = undefined;
    if (here === undefined) {
      throw new EditError(`${shown(path)}: there is nothing at ${String(step)}.`, path);
    }
  }
  if (!Array.isArray(here) && !isRecord(here)) {
    throw new EditError(
      `${shown(path)}: ${shown(path.slice(0, -1))} is not a map or a list.`,
      path,
    );
  }
  return here;
}

function applyOne(root: unknown, edit: EditOp): void {
  const { path } = edit;
  const last = path.at(-1);
  if (last === undefined) throw new EditError('An edit needs a path.', path);
  // Plain objects would take this key for their prototype.
  if (path.includes('__proto__'))
    throw new EditError(`${shown(path)}: __proto__ is not a key.`, path);
  const parent = parentOf(root, path);
  if (Array.isArray(parent)) {
    if (typeof last !== 'number' || last < 0 || last >= parent.length) {
      throw new EditError(`${shown(path)}: the list has no item ${String(last)}.`, path);
    }
  } else if (typeof last !== 'string') {
    throw new EditError(`${shown(path)}: a map's keys are names, not numbers.`, path);
  }
  const key = last as never;
  const current: unknown = (parent as Record<string, unknown>)[key];

  if (edit.op === 'set') {
    (parent as Record<string, unknown>)[key] = copy(edit.value);
  } else if (edit.op === 'append') {
    if (current === undefined && !Array.isArray(parent)) {
      parent[last as string] = [copy(edit.value)];
    } else if (Array.isArray(current)) {
      current.push(copy(edit.value));
    } else {
      throw new EditError(`${shown(path)} is not a list.`, path);
    }
  } else if (Array.isArray(parent)) {
    parent.splice(last as number, 1);
  } else {
    if (current === undefined) throw new EditError(`${shown(path)} does not exist.`, path);
    delete parent[last as string];
  }
}

/**
 * The value after the edits, in order. The input is not changed. Throws an EditError when an
 * edit does not fit: a path through something that is not there, or a list index out of range.
 */
export function applyOps<T>(value: T, edits: readonly EditOp[]): T {
  const result = copy(value);
  for (const edit of edits) applyOne(result, edit);
  return result;
}

const EditPath = z
  .array(z.union([z.string().min(1).max(256), z.number().int().min(0)]))
  .min(1)
  .max(32);
const EditValue = z.unknown().refine((value) => value !== undefined, 'A value is needed.');

/** The body of an edit request, checked before anything is planned. */
export const EditRequestSchema = z.strictObject({
  /** The manifest version the edits were made against. */
  baseVersion: z.string().min(1).max(64),
  edits: z
    .array(
      z.discriminatedUnion('op', [
        z.strictObject({
          op: z.literal('set'),
          path: EditPath,
          value: EditValue,
          file: z.string().min(1).max(512).optional(),
        }),
        z.strictObject({ op: z.literal('append'), path: EditPath, value: EditValue }),
        z.strictObject({ op: z.literal('remove'), path: EditPath }),
      ]),
    )
    .min(1)
    .max(500),
});

/**
 * The edit that makes an addition on a manifest as it is now: an item appended to its list (made
 * when missing), or an entry set in its map. When the map itself is missing, such as the first
 * endpoint of a part, the map is set with the entry in it, so additions never replace each other.
 */
export function additionEdit(current: unknown, addition: Addition): EditOp {
  if (addition.append) return { op: 'append', path: addition.path, value: addition.value };
  const parent = addition.path.slice(0, -1);
  const key = addition.path.at(-1);
  let here: unknown = current;
  for (const step of parent) {
    here =
      here !== null && typeof here === 'object'
        ? (here as Record<string, unknown>)[step]
        : undefined;
  }
  if (here === undefined && typeof key === 'string') {
    return { op: 'set', path: parent, value: { [key]: addition.value } };
  }
  return { op: 'set', path: addition.path, value: addition.value };
}
