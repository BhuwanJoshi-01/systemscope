import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { applyOps, type Diagnostic, EditError, type EditOp } from '@systemscope/spec';
import { parse } from 'yaml';
import { loadWithIncludes, MERGED_SECTIONS, type ReadText } from '../manifest/includes.ts';
import { hashFiles, type LoadedManifest, loadManifest } from '../manifest/load.ts';
import { editYaml, sameValue } from './yaml-edit.ts';

/** What a set of edits will do to a manifest's files, worked out before anything is written. */
export interface EditPlan {
  /** The version of the manifest the edits were planned against. */
  base: string;
  /** The files that change, with their text before and after. */
  files: { path: string; before: string; after: string }[];
  /** The manifest as it will read once the files are written. */
  next: LoadedManifest;
  /** Errors the edited manifest would have. A plan with any is not written. */
  problems: Diagnostic[];
}

const MERGED = new Set<string>(MERGED_SECTIONS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Works out what a set of edits does to a manifest and the files it includes. Each edit goes to
 * the file that defines what it changes: a node's label to the file with that node. A new entry
 * of a shared section goes to the file the edit names, the root manifest by default, and later
 * edits to it follow it there. The files are then read back together: they must hold exactly
 * what the edits describe, or this throws and nothing is planned. Errors the edits would cause
 * come back as `problems`.
 */
export async function planEdits(
  manifestPath: string,
  edits: readonly EditOp[],
  read: ReadText = (path) => readFile(path, 'utf8'),
): Promise<EditPlan> {
  const before = await loadWithIncludes(manifestPath, read);
  const root = before.files[0];
  if (!root || before.diagnostics.some((d) => d.code === 'SS100' || d.code === 'SS105')) {
    throw new Error('The manifest cannot be read. Fix its problems before editing it.');
  }
  // A shared section that is not there yet, such as the first test, starts out empty.
  const start: Record<string, unknown> = { ...before.value };
  for (const { path } of edits) {
    const [section] = path;
    if (typeof section === 'string' && MERGED.has(section) && path.length > 1) {
      start[section] ??= {};
    }
  }
  const expected = applyOps(start, edits);
  const sources = new Map(before.files.map((file) => [file.path, file.source]));
  const owners = new Map(
    [...before.provenance].map(([entry, file]) => [entry, file.path] as const),
  );

  const fileFor = (edit: EditOp): string => {
    const [section, key] = edit.path;
    if (typeof section !== 'string' || !MERGED.has(section)) return root.path;
    if (key === undefined) {
      const elsewhere = [...owners].some(
        ([entry, path]) => entry.startsWith(`${section}/`) && path !== root.path,
      );
      if (elsewhere) {
        throw new EditError(
          `${section} is shared by several files: change its entries one by one.`,
          edit.path,
        );
      }
      return root.path;
    }
    const entry = `${section}/${String(key)}`;
    const owner = owners.get(entry);
    if (owner) return owner;
    let file = root.path;
    if (edit.op === 'set' && edit.file) {
      file = resolve(dirname(root.path), edit.file);
      if (!sources.has(file)) {
        throw new EditError(`${edit.file} is not one of this manifest's files.`, edit.path);
      }
    }
    owners.set(entry, file);
    return file;
  };

  for (const edit of edits) {
    const file = fileFor(edit);
    const source = sources.get(file) ?? '';
    const [section, key] = edit.path;
    const value: unknown = parse(source);
    // A file without the section gets it, holding the new entry.
    const missing =
      edit.op === 'set' &&
      edit.path.length === 2 &&
      typeof section === 'string' &&
      typeof key === 'string' &&
      !(isRecord(value) && section in value);
    const own: EditOp = missing
      ? { op: 'set', path: [section as string], value: { [key as string]: edit.value } }
      : edit;
    sources.set(file, editYaml(source, own));
  }

  const reader: ReadText = (path) => {
    const text = sources.get(path);
    return text === undefined ? read(path) : Promise.resolve(text);
  };
  const after = await loadWithIncludes(manifestPath, reader);
  if (!sameValue(after.value, expected)) {
    throw new Error('The edits could not be written without changing something else.');
  }
  const next = await loadManifest(manifestPath, reader);
  const original = new Map(before.files.map((file) => [file.path, file.source]));
  return {
    base: hashFiles(root.path, before.files),
    files: [...sources]
      .filter(([path, text]) => original.get(path) !== text)
      .map(([path, text]) => ({ path, before: original.get(path) ?? '', after: text })),
    next,
    problems: next.diagnostics.filter((d) => d.severity === 'error'),
  };
}
