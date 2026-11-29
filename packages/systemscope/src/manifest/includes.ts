import { open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { type Diagnostic, diagnostic, suggestKey } from '@systemscope/spec';
import { glob, isDynamicPattern } from 'tinyglobby';
import { isInside } from '../secrets/resolve.ts';
import { attachPosition, locate, parseYaml, type YamlFile } from './yaml.ts';

/** Far bigger than any manifest: a file larger than this is not one. */
export const MAX_MANIFEST_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Reads a manifest file: only a regular file, and only up to 4 MB. A manifest could name a
 * device such as `/dev/zero`, which never ends, or a file far too big to be a manifest.
 */
export async function readManifestFile(path: string): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('it is not a regular file');
    if (info.size > MAX_MANIFEST_FILE_BYTES) throw new Error('it is larger than 4 MB');
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

/** Sections merged across files by key. */
export const MERGED_SECTIONS = [
  'vars',
  'groups',
  'nodes',
  'environments',
  'auth',
  'flows',
  'tests',
  'issues',
] as const;

/** Sections only the root manifest may set. */
export const ROOT_ONLY_SECTIONS = [
  '$schema',
  'version',
  'name',
  'description',
  'project',
  'drift',
  'redact',
  'live',
] as const;

const ALL_SECTIONS = [...MERGED_SECTIONS, ...ROOT_ONLY_SECTIONS, 'include'];
const MERGED = new Set<string>(MERGED_SECTIONS);
const ROOT_ONLY = new Set<string>(ROOT_ONLY_SECTIONS);

export type ReadText = (path: string) => Promise<string>;

export interface IncludeResult {
  /** The merged manifest value, before schema validation. */
  value: Record<string, unknown>;
  /** Every file that was read, the root first. */
  files: YamlFile[];
  /** Which file defines each merged entry, keyed "section/key". */
  provenance: Map<string, YamlFile>;
  /** Problems found while reading and merging, with positions. */
  diagnostics: Diagnostic[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function where(file: YamlFile, root: string, path: (string | number)[]): string {
  const position = locate(file, path, { key: true });
  const name = relative(dirname(root), file.path) || file.path;
  return position ? `${name}:${position.line}` : name;
}

/**
 * Reads a manifest and every file it includes (globs allowed, nested
 * includes allowed), and merges the sections by key.
 */
export async function loadWithIncludes(
  rootPath: string,
  read: ReadText = readManifestFile,
): Promise<IncludeResult> {
  const root = resolve(rootPath);
  // Included files stay in the root manifest's folder, as it really is: like secret files, a
  // manifest may not reach out of its own folder, through `..`, an absolute path or a link.
  const folder = await realpath(dirname(root)).catch(() => dirname(root));
  const result: IncludeResult = { value: {}, files: [], provenance: new Map(), diagnostics: [] };
  const loaded = new Set<string>();
  const stack: string[] = [];

  async function visit(path: string, isRoot: boolean): Promise<void> {
    let text: string;
    try {
      text = await read(path);
    } catch (error) {
      if (isRoot) {
        result.diagnostics.push({
          ...diagnostic('SS110', [], `Cannot read ${path}: ${(error as Error).message}`),
          file: path,
        });
      }
      return;
    }
    loaded.add(path);
    stack.push(path);
    const file = parseYaml(path, text);
    result.files.push(file);
    result.diagnostics.push(...file.diagnostics);
    if (file.value === undefined) {
      stack.pop();
      return;
    }
    if (!isRecord(file.value)) {
      result.diagnostics.push(
        attachPosition(
          diagnostic('SS104', [], 'A manifest must be a map of sections (nodes:, flows:, …).'),
          file,
        ),
      );
      stack.pop();
      return;
    }

    for (const [section, content] of Object.entries(file.value)) {
      if (isRoot) {
        if (section === 'include' || ROOT_ONLY.has(section) || !MERGED.has(section)) {
          // Root-only sections, include and unknown keys go to the schema as they are.
          result.value[section] = content;
          continue;
        }
      } else if (ROOT_ONLY.has(section)) {
        result.diagnostics.push(
          attachPosition(
            diagnostic('SS113', [section], `"${section}" is ignored in an included file.`, {
              hint: 'Set it in the root manifest instead.',
            }),
            file,
          ),
        );
        continue;
      } else if (section !== 'include' && !MERGED.has(section)) {
        const suggestion = suggestKey(section, ALL_SECTIONS);
        result.diagnostics.push(
          attachPosition(
            diagnostic('SS101', [section], `Unknown section "${section}".`, {
              hint: suggestion
                ? `Did you mean "${suggestion}"?`
                : 'Check the spelling, or remove it.',
            }),
            file,
          ),
        );
        continue;
      }
      if (!MERGED.has(section)) continue;
      if (!isRecord(content)) {
        // Let the schema report the wrong type, in this file.
        if (isRoot) result.value[section] = content;
        else {
          result.diagnostics.push(
            attachPosition(
              diagnostic('SS104', [section], `"${section}" must be a map of entries by id.`),
              file,
            ),
          );
        }
        continue;
      }
      if (!isRecord(result.value[section])) result.value[section] = {};
      const target = result.value[section] as Record<string, unknown>;
      for (const [key, entry] of Object.entries(content)) {
        const owner = result.provenance.get(`${section}/${key}`);
        if (owner) {
          result.diagnostics.push(
            attachPosition(
              diagnostic(
                'SS112',
                [section, key],
                `"${section}.${key}" is already defined in ${where(owner, root, [section, key])}.`,
                {
                  hint: 'Define each entry in exactly one file.',
                },
              ),
              file,
            ),
          );
          continue;
        }
        target[key] = entry;
        result.provenance.set(`${section}/${key}`, file);
      }
    }

    const includes = file.value.include;
    if (Array.isArray(includes)) {
      for (const [i, pattern] of includes.entries()) {
        if (typeof pattern !== 'string') continue; // the schema reports the type
        const base = dirname(path);
        const targets = isDynamicPattern(pattern)
          ? (
              await glob(pattern, {
                cwd: base,
                absolute: true,
                onlyFiles: true,
                // A link inside the folder could lead the search anywhere on the disk.
                followSymbolicLinks: false,
              })
            ).sort()
          : [isAbsolute(pattern) ? pattern : resolve(base, pattern)];
        if (targets.length === 0) {
          result.diagnostics.push(
            attachPosition(
              diagnostic('SS110', ['include', i], `"${pattern}" matches no files.`, {
                severity: 'warning',
              }),
              file,
            ),
          );
        }
        for (const target of targets) {
          if (stack.includes(target)) {
            result.diagnostics.push(
              attachPosition(
                diagnostic(
                  'SS111',
                  ['include', i],
                  `Including "${pattern}" would loop back to a file that includes it.`,
                  {
                    hint: 'Remove one of the includes so files form a tree.',
                  },
                ),
                file,
              ),
            );
            continue;
          }
          if (loaded.has(target)) continue; // already merged through another include
          const real = await realpath(target).catch(() => undefined);
          if (real !== undefined && !isInside(folder, real)) {
            result.diagnostics.push(
              attachPosition(
                diagnostic(
                  'SS116',
                  ['include', i],
                  `"${pattern}" leads out of the manifest's folder, so it is not read.`,
                  { hint: "Keep included files in the manifest's folder or below it." },
                ),
                file,
              ),
            );
            continue;
          }
          try {
            await read(target);
          } catch (error) {
            const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
            const why = missing
              ? 'was not found'
              : `could not be read: ${(error as Error).message}`;
            result.diagnostics.push(
              attachPosition(
                diagnostic('SS110', ['include', i], `Included file "${pattern}" ${why}.`),
                file,
              ),
            );
            continue;
          }
          await visit(target, false);
        }
      }
    }
    stack.pop();
  }

  await visit(root, true);
  return result;
}

/** The file that defines a manifest path, from the merge provenance. */
export function fileForPath(
  result: Pick<IncludeResult, 'files' | 'provenance'>,
  path: (string | number)[],
): YamlFile | undefined {
  const [section, key] = path;
  if (typeof section === 'string' && MERGED.has(section) && key !== undefined) {
    return result.provenance.get(`${section}/${String(key)}`) ?? result.files[0];
  }
  return result.files[0];
}
