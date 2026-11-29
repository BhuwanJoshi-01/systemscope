import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOp } from '@systemscope/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { planEdits } from '../src/edit/plan.ts';
import { ChangedOnDiskError, writePlan } from '../src/edit/write.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const ROOT =
  'version: 1\nname: Shop\ninclude: [parts/workers.yaml]\nnodes:\n  api:\n    kind: service\n    label: API\n';
const WORKERS = 'nodes:\n  worker:\n    kind: worker\n    label: Order worker\n';

async function shop() {
  const dir = await mkdtemp(join(tmpdir(), 'ss-write-'));
  made.push(dir);
  await mkdir(join(dir, 'parts'));
  await writeFile(join(dir, 'systemscope.yaml'), ROOT);
  await writeFile(join(dir, 'parts/workers.yaml'), WORKERS);
  const manifestPath = join(dir, 'systemscope.yaml');
  return {
    dir,
    manifestPath,
    root: manifestPath,
    workers: join(dir, 'parts/workers.yaml'),
    backupDir: join(dir, '.systemscope/backups'),
  };
}

const BOTH: EditOp[] = [
  { op: 'set', path: ['nodes', 'api', 'label'], value: 'Shop API' },
  { op: 'set', path: ['nodes', 'worker', 'label'], value: 'Jobs' },
];

/** Temporary files the writer left behind, anywhere under a folder. */
async function leftovers(dir: string): Promise<string[]> {
  const names = await readdir(dir, { recursive: true });
  return names.filter((name) => name.endsWith('.tmp'));
}

describe('writing a plan', () => {
  it('puts each file in place, keeps its permissions, and leaves no temporary files', async () => {
    const s = await shop();
    await chmod(s.root, 0o640);
    const plan = await planEdits(s.manifestPath, BOTH);
    await writePlan(plan, s);
    expect(await readFile(s.root, 'utf8')).toBe(ROOT.replace('label: API', 'label: Shop API'));
    expect(await readFile(s.workers, 'utf8')).toBe(WORKERS.replace('Order worker', 'Jobs'));
    expect((await stat(s.root)).mode & 0o777).toBe(0o640);
    expect(await leftovers(s.dir)).toEqual([]);
  });

  it('keeps a copy of what each file held, and only the newest few', async () => {
    const s = await shop();
    let tick = Date.UTC(2026, 10, 29, 10, 0, 0);
    const now = () => {
      tick += 1000;
      return new Date(tick);
    };
    const options = { ...s, keep: 2, now };
    for (const label of ['One', 'Two', 'Three']) {
      const plan = await planEdits(s.manifestPath, [
        { op: 'set', path: ['nodes', 'api', 'label'], value: label },
      ]);
      await writePlan(plan, options);
    }
    const folder = join(s.backupDir, 'systemscope.yaml');
    const copies = (await readdir(folder)).sort();
    expect(copies).toEqual(['2026-11-29T10-00-02-000Z.yaml', '2026-11-29T10-00-03-000Z.yaml']);
    expect(await readFile(join(folder, copies[1] as string), 'utf8')).toContain('label: Two');
  });

  it('leaves a file as it was when the write fails before it is put in place', async () => {
    const s = await shop();
    const plan = await planEdits(s.manifestPath, BOTH);
    const crash = () => {
      throw new Error('power cut');
    };
    await expect(writePlan(plan, { ...s, beforeRename: crash })).rejects.toThrow('power cut');
    expect(await readFile(s.root, 'utf8')).toBe(ROOT);
    expect(await readFile(s.workers, 'utf8')).toBe(WORKERS);
    expect(await leftovers(s.dir)).toEqual([]);
    expect(await readdir(join(s.backupDir, 'systemscope.yaml'))).toHaveLength(1);
  });

  it('puts back the files already written when a later one fails', async () => {
    const s = await shop();
    const plan = await planEdits(s.manifestPath, BOTH);
    const second = (target: string) => {
      if (target.endsWith('workers.yaml')) throw new Error('disk full');
    };
    await expect(writePlan(plan, { ...s, beforeRename: second })).rejects.toThrow('disk full');
    expect(await readFile(s.root, 'utf8')).toBe(ROOT);
    expect(await readFile(s.workers, 'utf8')).toBe(WORKERS);
    expect(await leftovers(s.dir)).toEqual([]);
  });

  it('refuses to overwrite a file that changed after the edit began', async () => {
    const s = await shop();
    const plan = await planEdits(s.manifestPath, BOTH);
    const theirs = ROOT.replace('label: API', 'label: Their API');
    await writeFile(s.root, theirs);
    const write = writePlan(plan, s);
    await expect(write).rejects.toThrow(ChangedOnDiskError);
    await expect(writePlan(plan, s)).rejects.toThrow(
      `Changed on disk since the edit began: ${s.root}.`,
    );
    expect(await readFile(s.root, 'utf8')).toBe(theirs);
    expect(await readFile(s.workers, 'utf8')).toBe(WORKERS);
  });

  it('writes through a symlink to the file it points at', async () => {
    const s = await shop();
    const real = join(s.dir, 'real.yaml');
    await rename(s.root, real);
    await symlink(real, s.root);
    const plan = await planEdits(s.manifestPath, [BOTH[0] as EditOp]);
    await writePlan(plan, s);
    expect((await lstat(s.root)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, 'utf8')).toContain('label: Shop API');
  });
});

describe('backups', () => {
  it('are never written, or cleared out, through a link a repository put there', async () => {
    const s = await shop();
    // A folder of the repository's choosing, full of YAML that keeping 20 copies would clear.
    const theirs = join(s.dir, 'theirs');
    await mkdir(theirs);
    for (let n = 0; n < 25; n++)
      await writeFile(join(theirs, `${String(n).padStart(2, '0')}.yaml`), 'keep: me\n');
    await mkdir(join(s.dir, '.systemscope'));
    await symlink(theirs, join(s.dir, '.systemscope', 'backups'));
    const plan = await planEdits(s.manifestPath, BOTH);
    await expect(writePlan(plan, s)).rejects.toThrow('not a folder');
    expect(await readdir(theirs)).toHaveLength(25);
    // Nothing was changed either.
    expect(await readFile(s.root, 'utf8')).toBe(ROOT);
  });
});
