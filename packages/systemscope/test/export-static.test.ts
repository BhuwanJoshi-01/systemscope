import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SNAPSHOT_ELEMENT_ID, type Snapshot, SnapshotSchema } from '@systemscope/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { ExportFolderError, pageWithSnapshot, writeStaticExport } from '../src/export/static.ts';
import { NotOwnError } from '../src/files/own.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function temp(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `ss-${name}-`));
  made.push(dir);
  return dir;
}

const PAGE =
  '<!doctype html><html><head><title>SystemScope</title>' +
  '<script type="module" src="./assets/app-1.js"></script></head><body></body></html>';

/** A built UI, as small as can be, with a link in it that must not be copied. */
async function fakeUi(): Promise<string> {
  const ui = await temp('ui');
  await mkdir(join(ui, 'assets'));
  await writeFile(join(ui, 'index.html'), PAGE);
  await writeFile(join(ui, 'theme.js'), '/* theme */');
  await writeFile(join(ui, 'assets', 'app-1.js'), 'console.log(1)');
  await symlink('/etc/hostname', join(ui, 'assets', 'linked.js'));
  return ui;
}

const snapshot = (extra: Partial<Snapshot['manifest']> = {}): Snapshot => ({
  format: 1,
  files: ['systemscope.yaml'],
  version: 'v1',
  manifest: { version: 1, name: 'Shop', nodes: { api: { kind: 'service' } }, ...extra },
  omitted: ['addresses', 'issues'],
});

/** The snapshot a written page holds, read back as the browser would. */
function held(page: string): Snapshot {
  const match = new RegExp(
    `<script type="application/json" id="${SNAPSHOT_ELEMENT_ID}">([^<]*)</script>`,
  ).exec(page);
  if (!match?.[1]) throw new Error('no snapshot in the page');
  return SnapshotSchema.parse(JSON.parse(match[1]));
}

describe('pageWithSnapshot', () => {
  it('puts the map in the page as data no text in it can break out of', () => {
    const hostile = 'Ends </script><img src=x onerror=alert(1)> <!-- and $& and $1';
    const page = pageWithSnapshot(PAGE, snapshot({ name: 'A & B <x>', description: hostile }));
    // One script element of data, before the end of the head, with no "<" inside it.
    expect(page.match(/<script type="application\/json"/g)).toHaveLength(1);
    expect(page.indexOf(SNAPSHOT_ELEMENT_ID)).toBeLessThan(page.indexOf('</head>'));
    expect(page).not.toContain('<img');
    expect(held(page).manifest.description).toBe(hostile);
    expect(page).toContain('<title>A &#38; B &#60;x&#62; - SystemScope</title>');
  });

  it('refuses a page it cannot put the map into', () => {
    expect(() => pageWithSnapshot('<p>no head</p>', snapshot())).toThrow(/no <\/head>/);
  });
});

describe('writeStaticExport', () => {
  it('copies the UI into a new folder, its page holding the map', async () => {
    const folder = join(await temp('out'), 'site');
    const written = await writeStaticExport(await fakeUi(), folder, snapshot());
    expect(written.files).toBe(3);
    expect((await readdir(folder)).sort()).toEqual(['assets', 'index.html', 'theme.js']);
    // The link in the UI's folder is not copied, nor what it leads to.
    expect(await readdir(join(folder, 'assets'))).toEqual(['app-1.js']);
    expect(held(await readFile(join(folder, 'index.html'), 'utf8')).manifest.name).toBe('Shop');
  });

  it('replaces an earlier export, keeping files of your own and writing through no link', async () => {
    const ui = await fakeUi();
    const folder = await temp('out');
    await writeStaticExport(ui, folder, snapshot());
    await writeFile(join(folder, 'assets', 'app-0-old.js'), 'old');
    await writeFile(join(folder, 'CNAME'), 'maps.example.com');
    const outside = join(await temp('outside'), 'keep.txt');
    await writeFile(outside, 'mine');
    await rm(join(folder, 'theme.js'));
    await symlink(outside, join(folder, 'theme.js'));
    await writeStaticExport(ui, folder, snapshot({ name: 'Shop 2' }));
    expect(await readdir(join(folder, 'assets'))).toEqual(['app-1.js']);
    expect(await readFile(join(folder, 'CNAME'), 'utf8')).toBe('maps.example.com');
    expect(await readFile(outside, 'utf8')).toBe('mine');
    expect(await readFile(join(folder, 'theme.js'), 'utf8')).toBe('/* theme */');
    expect(held(await readFile(join(folder, 'index.html'), 'utf8')).manifest.name).toBe('Shop 2');
  });

  it('refuses a folder that holds something else, or is a link', async () => {
    const ui = await fakeUi();
    const busy = await temp('busy');
    await writeFile(join(busy, 'notes.txt'), 'mine');
    await expect(writeStaticExport(ui, busy, snapshot())).rejects.toBeInstanceOf(ExportFolderError);
    expect(await readdir(busy)).toEqual(['notes.txt']);
    const link = join(await temp('links'), 'site');
    await symlink(await temp('target'), link);
    await expect(writeStaticExport(ui, link, snapshot())).rejects.toBeInstanceOf(NotOwnError);
  });
});
