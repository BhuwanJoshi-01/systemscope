import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SNAPSHOT_ELEMENT_ID, type Snapshot, SnapshotSchema } from '@systemscope/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { exportStaticCommand } from '../src/cli/export.ts';
import { ExitCode } from '../src/exit-codes.ts';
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

describe('systemscope export static', () => {
  const MANIFEST = [
    'version: 1',
    'name: Shop',
    'project: { root: . }',
    'nodes:',
    '  api: { kind: service, endpoints: { list: { method: GET, path: /products } } }',
    '  db: { kind: database }',
    'environments:',
    '  local: { kind: local, default: true, urls: { api: "http://127.0.0.1:4001" } }',
    'issues:',
    '  slow: { title: Slow list, severity: medium, nodes: [api] }',
  ].join('\n');

  async function exported(
    options: { withAddresses?: boolean; withIssues?: boolean } = {},
    manifest = MANIFEST,
  ) {
    const dir = await temp('project');
    await writeFile(join(dir, 'systemscope.yaml'), manifest);
    await writeFile(
      join(dir, 'systemscope.layout.json'),
      JSON.stringify({ version: 1, nodes: { api: { x: 10, y: 20 }, gone: { x: 0, y: 0 } } }),
    );
    let text = '';
    const out = {
      write: (t: string) => {
        text += t;
      },
      color: false,
    };
    const code = await exportStaticCommand(
      { cwd: dir, out: 'site', uiDir: await fakeUi(), ...options },
      out,
    );
    const page = await readFile(join(dir, 'site', 'index.html'), 'utf8').catch(() => undefined);
    return { code, text, dir, page };
  }

  it('writes the map, its layout, and nothing about this machine', async () => {
    const { code, text, dir, page } = await exported();
    expect(code).toBe(ExitCode.Ok);
    expect(text).toContain('Wrote the Shop map to site: 2 parts, 3 files');
    expect(text).toContain(
      'Left out: environment addresses (--with-addresses keeps them), issues (--with-issues keeps them).',
    );
    const map = held(page ?? '');
    expect(map.files).toEqual(['systemscope.yaml']);
    expect(map.layout).toEqual({ api: { x: 10, y: 20 } });
    expect(map.manifest.environments?.local).toEqual({ kind: 'local', default: true });
    expect(map.manifest.issues).toBeUndefined();
    expect(page).not.toContain(dir);
    expect(page).not.toContain('127.0.0.1');
  });

  it('keeps addresses and issues when asked', async () => {
    const { code, text, page } = await exported({ withAddresses: true, withIssues: true });
    expect(code).toBe(ExitCode.Ok);
    expect(text).not.toContain('Left out');
    const map = held(page ?? '');
    expect(map.manifest.environments?.local?.urls).toEqual({ api: 'http://127.0.0.1:4001' });
    expect(map.manifest.issues?.slow?.title).toBe('Slow list');
    expect(map.omitted).toEqual([]);
  });

  it('refuses a broken manifest, writing nothing', async () => {
    const { code, text, page } = await exported({}, 'version: 1\nname: Shop\nnodes: {}\nflows: 3');
    expect(code).toBe(ExitCode.Usage);
    expect(text).toContain('Fix the problems in the manifest before exporting.');
    expect(page).toBeUndefined();
  });
});
