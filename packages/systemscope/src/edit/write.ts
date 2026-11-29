import { randomBytes } from 'node:crypto';
import { open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { ownFolders, refuseLink } from '../files/own.ts';
import type { EditPlan } from './plan.ts';

/** A file changed on disk after the edits were planned: writing now would undo someone's work. */
export class ChangedOnDiskError extends Error {
  readonly files: string[];
  constructor(files: string[]) {
    super(`Changed on disk since the edit began: ${files.join(', ')}.`);
    this.name = 'ChangedOnDiskError';
    this.files = files;
  }
}

export interface WriteOptions {
  /** The root manifest: backups are named from its folder. */
  manifestPath: string;
  /** Where backups go: `.systemscope/backups` next to the manifest. */
  backupDir: string;
  /** How many backups to keep of each file. */
  keep?: number;
  now?: () => Date;
  /** Runs before each file is put in place. Tests use it to fail at the worst moment. */
  beforeRename?: (target: string) => void | Promise<void>;
}

/** Writes text to a new file next to the target and flushes it to disk. */
async function writeTemp(target: string, text: string, mode: number): Promise<string> {
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx', mode);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return temp;
}

/** Flushes a folder, so a rename in it survives a crash. Not every system can. */
async function syncFolder(folder: string): Promise<void> {
  try {
    const handle = await open(folder, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Windows cannot open a folder for this; the rename itself is still atomic.
  }
}

/** Keeps a copy of a file's text, and only the newest `keep` copies. */
async function backUp(
  options: WriteOptions,
  path: string,
  text: string,
  stamp: string,
): Promise<void> {
  // One real folder per manifest file, below the data folder: never a link a repository put in
  // their place, where clearing out old copies would delete its choice of files.
  const names = relative(dirname(options.manifestPath), path)
    .split(sep)
    .filter((name) => name !== '' && name !== '.')
    .map((name) => (name === '..' ? '_' : name));
  const folder = await ownFolders(
    dirname(options.backupDir),
    basename(options.backupDir),
    ...names,
  );
  for (let n = 0; ; n++) {
    try {
      const handle = await open(join(folder, `${stamp}${n ? `-${n}` : ''}.yaml`), 'wx');
      await handle.writeFile(text, 'utf8');
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const copies = (await readdir(folder)).filter((name) => name.endsWith('.yaml')).sort();
  for (const old of copies.slice(0, Math.max(0, copies.length - (options.keep ?? 20)))) {
    await rm(join(folder, old), { force: true });
  }
}

/**
 * Writes the files of a plan without ever leaving one half-written. Each file is checked to
 * still hold the text the plan started from, backed up, and written to a temporary file that is
 * flushed to disk. Only then are the files renamed into place, one by one. If a rename fails,
 * the files already replaced get their old text back.
 */
export async function writePlan(plan: EditPlan, options: WriteOptions): Promise<void> {
  const files = await Promise.all(
    plan.files.map(async (file) => {
      // A manifest kept behind a symlink stays one: the file it points at is written.
      const target = await realpath(file.path);
      return { ...file, target, mode: (await stat(target)).mode & 0o777 };
    }),
  );
  const changed: string[] = [];
  for (const file of files) {
    if ((await readFile(file.target, 'utf8')) !== file.before) changed.push(file.path);
  }
  if (changed.length > 0) throw new ChangedOnDiskError(changed);

  const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  for (const file of files) await backUp(options, file.path, file.before, stamp);

  const temps: string[] = [];
  try {
    for (const file of files) temps.push(await writeTemp(file.target, file.after, file.mode));
  } catch (error) {
    await Promise.all(temps.map((temp) => rm(temp, { force: true })));
    throw error;
  }

  const placed: (typeof files)[number][] = [];
  try {
    for (const [i, file] of files.entries()) {
      await options.beforeRename?.(file.target);
      await rename(temps[i] as string, file.target);
      placed.push(file);
      await syncFolder(dirname(file.target));
    }
  } catch (error) {
    await Promise.all(temps.slice(placed.length).map((temp) => rm(temp, { force: true })));
    for (const file of placed) {
      const temp = await writeTemp(file.target, file.before, file.mode);
      await rename(temp, file.target);
    }
    throw error;
  }
}

/**
 * Writes one file safely: a flushed temporary file renamed over it, keeping its permissions.
 * A manifest kept behind a link stays one, and the file it leads to is written. Files that are
 * SystemScope's own (`links: 'refuse'`) are never written through a link a repository put there.
 */
export async function writeFileAtomic(
  path: string,
  text: string,
  options: { links?: 'follow' | 'refuse' } = {},
): Promise<void> {
  if (options.links === 'refuse') await refuseLink(path);
  const target = options.links === 'refuse' ? path : await realpath(path).catch(() => path);
  const mode = await stat(target).then(
    (info) => info.mode & 0o777,
    () => 0o644,
  );
  const temp = await writeTemp(target, text, mode);
  try {
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  await syncFolder(dirname(target));
}
