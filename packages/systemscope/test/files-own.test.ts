import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NotOwnError, ownFolders, refuseLink } from '../src/files/own.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), 'ss-own-'));
  made.push(dir);
  // Somewhere else, as a repository's link would lead: it must stay untouched.
  await mkdir(join(dir, 'elsewhere'));
  return dir;
}

describe('ownFolders', () => {
  it('makes the missing folders, readable by you alone, and returns the last', async () => {
    const dir = await folder();
    const last = await ownFolders(join(dir, '.systemscope'), 'runs', '2026-11-29');
    expect(last).toBe(join(dir, '.systemscope', 'runs', '2026-11-29'));
    expect((await stat(last)).mode & 0o777).toBe(0o700);
    // Folders that are there already are fine.
    expect(await ownFolders(join(dir, '.systemscope'), 'runs')).toBe(
      join(dir, '.systemscope', 'runs'),
    );
  });

  it('refuses a link in place of any folder, at the top or further down', async () => {
    const dir = await folder();
    await symlink(join(dir, 'elsewhere'), join(dir, '.systemscope'));
    await expect(ownFolders(join(dir, '.systemscope'))).rejects.toBeInstanceOf(NotOwnError);

    await rm(join(dir, '.systemscope'));
    await mkdir(join(dir, '.systemscope'));
    await symlink(join(dir, 'elsewhere'), join(dir, '.systemscope', 'events'));
    await expect(ownFolders(join(dir, '.systemscope'), 'events')).rejects.toThrow(
      'is a link or a file, not a folder',
    );
    expect(await readdir(join(dir, 'elsewhere'))).toEqual([]);
  });

  it('refuses a file where a folder should be, and names that are not one folder', async () => {
    const dir = await folder();
    await writeFile(join(dir, 'runs'), 'not a folder');
    await expect(ownFolders(dir, 'runs')).rejects.toBeInstanceOf(NotOwnError);
    for (const name of ['..', '.', '', 'a/b']) {
      await expect(ownFolders(dir, name)).rejects.toThrow('Not a folder name');
    }
  });
});

describe('refuseLink', () => {
  it('refuses a link where a file of its own goes, and allows a file or nothing', async () => {
    const dir = await folder();
    await writeFile(join(dir, 'elsewhere', 'precious'), 'keep me');
    await symlink(join(dir, 'elsewhere', 'precious'), join(dir, 'layout.json'));
    await expect(refuseLink(join(dir, 'layout.json'))).rejects.toThrow('is a link');
    await expect(refuseLink(join(dir, 'missing.json'))).resolves.toBeUndefined();
  });
});
