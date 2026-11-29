import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import {
  buildGraph,
  type Diagnostic,
  diagnostic,
  type Graph,
  hasErrors,
  Manifest,
  parseWithDiagnostics,
  sortDiagnostics,
  validateManifest,
} from '@systemscope/spec';
import { fileForPath, loadWithIncludes, type ReadText } from './includes.ts';
import { attachPosition, locate } from './yaml.ts';

export const MANIFEST_NAMES = ['systemscope.yaml', 'systemscope.yml'] as const;

export interface LoadedManifest {
  /** Absolute path of the root manifest. */
  path: string;
  /** Absolute path of the code the manifest describes (project.root). */
  projectRoot: string;
  /** Every file that was read, the root first. */
  files: string[];
  /** The manifest, when it has no errors (warnings are fine). */
  manifest?: Manifest;
  graph?: Graph;
  /** Every problem, sorted, with file positions. */
  diagnostics: Diagnostic[];
  /** A hash of every file's content: changes whenever any file changes. */
  version: string;
  /** Where a manifest path, such as `['tests', 'smoke']`, is written: its file and key position. */
  locate?: (
    path: (string | number)[],
  ) => { file: string; line: number; column: number } | undefined;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Finds the manifest to use: a file path as given, or systemscope.yaml in the
 * folder or the nearest parent folder.
 */
export async function findManifest(start: string): Promise<string | undefined> {
  const begin = resolve(start);
  if (await isFile(begin)) return begin;
  if (!(await isDirectory(begin))) return undefined;
  let dir = begin;
  while (true) {
    for (const name of MANIFEST_NAMES) {
      const candidate = join(dir, name);
      if (await isFile(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The version of a manifest: a hash of every file's name and content. */
export function hashFiles(root: string, files: { path: string; source: string }[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(relative(dirname(root), file.path));
    hash.update('\0');
    hash.update(file.source);
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * The project folder is the boundary for every file a manifest reads, and the folder `check`
 * scans. One that holds the whole disk, or your home folder, is no boundary at all: returns it
 * (as written, or as its symlinks lead) when it is one of those.
 */
export async function tooWideRoot(root: string, home: string): Promise<string | undefined> {
  const homes = new Set([home, await realpath(home).catch(() => home)]);
  for (const folder of new Set([root, await realpath(root).catch(() => root)])) {
    if (folder === parse(folder).root) return folder;
    for (const each of homes) {
      const down = relative(folder, each);
      if (down === '' || (!down.startsWith('..') && !isAbsolute(down))) return folder;
    }
  }
  return undefined;
}

/** Loads, merges and validates a manifest. Never throws for problems in the manifest. */
export async function loadManifest(
  pathOrDir: string,
  read: ReadText = (p) => readFile(p, 'utf8'),
  options: { homeDir?: string } = {},
): Promise<LoadedManifest> {
  const path = (await findManifest(pathOrDir)) ?? resolve(pathOrDir);
  const merged = await loadWithIncludes(path, read);
  const base = {
    path,
    projectRoot: dirname(path),
    files: merged.files.map((f) => f.path),
    version: hashFiles(path, merged.files),
    locate: (at: (string | number)[]) => {
      const file = fileForPath(merged, at);
      const position = file ? locate(file, at, { key: true }) : undefined;
      return file && position ? { file: file.path, ...position } : undefined;
    },
  };
  if (merged.files.length === 0) {
    return {
      ...base,
      diagnostics: [
        {
          ...diagnostic('SS110', [], `No manifest found at ${pathOrDir}.`, {
            hint: 'Run `systemscope init` to create systemscope.yaml.',
          }),
          file: path,
        },
      ],
    };
  }

  const diagnostics = [...merged.diagnostics];
  if (merged.diagnostics.some((d) => d.code === 'SS100' || d.code === 'SS105')) {
    return { ...base, diagnostics: sortDiagnostics(diagnostics) };
  }

  const position = (d: Diagnostic): Diagnostic => {
    const file = fileForPath(merged, d.path);
    return file ? attachPosition(d, file) : d;
  };

  const parsed = parseWithDiagnostics(Manifest, merged.value);
  diagnostics.push(...parsed.diagnostics.map(position));
  if (!parsed.data) return { ...base, diagnostics: sortDiagnostics(diagnostics) };

  const manifest = parsed.data;
  diagnostics.push(...validateManifest(manifest).map(position));
  const projectRoot = resolve(dirname(path), manifest.project?.root ?? '.');
  const wide = await tooWideRoot(projectRoot, options.homeDir ?? homedir());
  if (wide) {
    diagnostics.push(
      position(
        diagnostic(
          'SS114',
          ['project', 'root'],
          `project.root is ${wide}, which holds your home folder or the whole disk. Files are only read inside the project folder, so it must be the project itself.`,
          { hint: 'Set project.root to the folder with the code, such as . or ../my-project.' },
        ),
      ),
    );
  }
  const sorted = sortDiagnostics(diagnostics);
  if (hasErrors(sorted)) return { ...base, projectRoot, diagnostics: sorted };
  return { ...base, projectRoot, manifest, graph: buildGraph(manifest), diagnostics: sorted };
}
