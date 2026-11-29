import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { SNAPSHOT_ELEMENT_ID, type Snapshot } from '@systemscope/spec';
import { NotOwnError, READ_OWN } from '../files/own.ts';

/** Text made safe for an HTML element's content. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * The UI's page with a map in it: the snapshot as JSON in a script element the browser never
 * runs, with every "<" written as < so no text in the map can end the element early, and
 * the map's name as the page's title.
 */
export function pageWithSnapshot(html: string, snapshot: Snapshot): string {
  if (!html.includes('</head>')) {
    throw new Error('The web UI page has no </head> to put the map before.');
  }
  const json = JSON.stringify(snapshot).replaceAll('<', '\\u003c');
  const element = `<script type="application/json" id="${SNAPSHOT_ELEMENT_ID}">${json}</script>`;
  // Replacer functions, so a "$&" in the map's text is never read as a replacement pattern.
  return html
    .replace(
      /<title>[^<]*<\/title>/,
      () => `<title>${escapeHtml(snapshot.manifest.name)} - SystemScope</title>`,
    )
    .replace('</head>', () => `  ${element}\n  </head>`);
}

/** The folder chosen for an export holds something else. */
export class ExportFolderError extends Error {
  constructor(folder: string) {
    super(
      `${folder} is not empty, and holds no map that SystemScope exported. Choose an empty or new folder.`,
    );
    this.name = 'ExportFolderError';
  }
}

/** True when a folder holds a page that `export static` wrote. */
async function holdsExport(folder: string): Promise<boolean> {
  const page = await readFile(join(folder, 'index.html'), {
    encoding: 'utf8',
    flag: READ_OWN,
  }).catch(() => '');
  return page.includes(`id="${SNAPSHOT_ELEMENT_ID}"`);
}

/**
 * Makes a folder ready for an export: missing, empty, or holding an earlier export, whose
 * assets go so none are left behind. Anything else is refused, and so is a link in its place.
 */
async function prepareFolder(folder: string): Promise<void> {
  const info = await lstat(folder).catch(() => undefined);
  if (!info) {
    await mkdir(folder, { recursive: true });
    return;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new NotOwnError(folder, 'folder');
  if ((await readdir(folder)).length === 0) return;
  if (!(await holdsExport(folder))) throw new ExportFolderError(folder);
  // A link named assets goes too, without anything it leads to.
  await rm(join(folder, 'assets'), { recursive: true, force: true });
}

/** Makes a folder inside the export, refusing a link in its place. */
async function ownFolder(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new NotOwnError(path, 'folder');
}

/** What an export wrote. */
export interface StaticExport {
  files: number;
  bytes: number;
}

/**
 * Writes the map as a folder any web host can serve: a copy of the built UI whose page holds
 * the snapshot. Files already in the folder are replaced, never written through: a link in the
 * way is removed, not followed. Links in the UI's own folder are not copied.
 */
export async function writeStaticExport(
  uiDir: string,
  folder: string,
  snapshot: Snapshot,
): Promise<StaticExport> {
  await prepareFolder(folder);
  let files = 0;
  let bytes = 0;
  const entries = await readdir(uiDir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const from = join(entry.parentPath, entry.name);
    const path = relative(uiDir, from);
    if (path.startsWith('..') || path.split(sep).includes('..')) continue;
    const to = join(folder, path);
    let parent = dirname(to);
    const parents: string[] = [];
    while (parent !== folder && parent.startsWith(folder + sep)) {
      parents.unshift(parent);
      parent = dirname(parent);
    }
    for (const dir of parents) await ownFolder(dir);
    await unlink(to).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (path === 'index.html') {
      const page = pageWithSnapshot(await readFile(from, 'utf8'), snapshot);
      await writeFile(to, page, { flag: 'wx' });
      bytes += Buffer.byteLength(page);
    } else {
      await copyFile(from, to, constants.COPYFILE_EXCL);
      bytes += (await lstat(to)).size;
    }
    files += 1;
  }
  return { files, bytes };
}
