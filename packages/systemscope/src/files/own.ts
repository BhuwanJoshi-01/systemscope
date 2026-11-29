import { constants } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A repository can ship a link where SystemScope keeps its own files: `.systemscope -> ../..`,
 * a layout file that leads to `~/.bashrc`, or an event log named for today. Written through,
 * such a link would let the repository choose which of your files SystemScope replaces, adds to
 * or clears out. So SystemScope writes its own files only into real folders, and opens the ones
 * with names a repository could guess without following links.
 */

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/** Writes a whole file, making it when missing. A link in its place is refused (ELOOP). */
export const WRITE_OWN = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NO_FOLLOW;

/** Adds to the end of a file, making it when missing. A link in its place is refused (ELOOP). */
export const APPEND_OWN = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | NO_FOLLOW;

/** Reads a file, refusing a link in its place (ELOOP). */
export const READ_OWN = constants.O_RDONLY | NO_FOLLOW;

/** A file or folder SystemScope would write that is a link, or not what it should be. */
export class NotOwnError extends Error {
  readonly path: string;
  constructor(path: string, what: 'folder' | 'file') {
    super(
      what === 'folder'
        ? `${path} is a link or a file, not a folder. SystemScope writes its own files only into real folders, so a repository cannot send them somewhere else. Remove it, and SystemScope makes the folder again.`
        : `${path} is a link. SystemScope does not write through links it did not make, so a repository cannot have it replace another file. Remove the link, and SystemScope writes the file again.`,
    );
    this.name = 'NotOwnError';
    this.path = path;
  }
}

/**
 * Makes `first`, then each folder below it in turn, as real folders, and returns the last one.
 * Missing folders are made (readable by you alone), and each one already there must be a folder,
 * never a link. Each name below must be a single folder name.
 */
export async function ownFolders(first: string, ...below: string[]): Promise<string> {
  let path = first;
  for (const name of [undefined, ...below]) {
    if (name !== undefined) {
      if (name === '' || name === '.' || name === '..' || /[\\/]/.test(name)) {
        throw new Error(`Not a folder name: ${name}`);
      }
      path = join(path, name);
    }
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new NotOwnError(path, 'folder');
  }
  return path;
}

/** True for a real folder; false for a link, a file, or nothing at all. For reading. */
export async function isOwnFolder(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => undefined);
  return info !== undefined && !info.isSymbolicLink() && info.isDirectory();
}

/** Refuses a link where SystemScope is about to write a file of its own. */
export async function refuseLink(path: string): Promise<void> {
  const info = await lstat(path).catch(() => undefined);
  if (info?.isSymbolicLink()) throw new NotOwnError(path, 'file');
}
