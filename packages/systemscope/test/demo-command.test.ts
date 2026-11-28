import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { prepareDemo, resolveDemoManifest, tidyDemo } from '../src/cli/demo.ts';
import { createProgram } from '../src/cli.ts';

const scratch = await mkdtemp(join(tmpdir(), 'ss-demo-test-'));
afterAll(() => rm(scratch, { recursive: true, force: true }));

describe('resolveDemoManifest', () => {
  it('finds the demo shop in a clone of the repository', () => {
    expect(resolveDemoManifest({})).toMatch(/examples[/\\]demo-shop[/\\]systemscope\.yaml$/);
  });

  it('prefers SYSTEMSCOPE_DEMO_MANIFEST when it exists, and ignores it when it does not', () => {
    const own = resolveDemoManifest({});
    expect(resolveDemoManifest({ SYSTEMSCOPE_DEMO_MANIFEST: own })).toBe(own);
    expect(resolveDemoManifest({ SYSTEMSCOPE_DEMO_MANIFEST: join(scratch, 'nope.yaml') })).toBe(
      own,
    );
  });
});

describe('prepareDemo', () => {
  it('copies the demo into a new folder of its own every time', async () => {
    const source = resolveDemoManifest({});
    if (!source) throw new Error('demo manifest not found');
    const first = await prepareDemo(source, scratch);
    const second = await prepareDemo(source, scratch);
    expect(first).not.toBe(second);
    expect(await readdir(first)).toEqual(['systemscope.yaml']);
    expect(await readFile(join(first, 'systemscope.yaml'), 'utf8')).toBe(
      await readFile(source, 'utf8'),
    );
  });
});

describe('tidyDemo', () => {
  const source = resolveDemoManifest({}) ?? '';
  const exists = async (dir: string) =>
    readdir(dir).then(
      () => true,
      () => false,
    );

  it('removes a copy that was only looked at, runtime data included', async () => {
    const dir = await prepareDemo(source, scratch);
    await mkdir(join(dir, '.systemscope'));
    expect(await tidyDemo(dir, source)).toBe(true);
    expect(await exists(dir)).toBe(false);
  });

  it('keeps a copy whose manifest was edited', async () => {
    const dir = await prepareDemo(source, scratch);
    await writeFile(join(dir, 'systemscope.yaml'), 'version: 1\nname: mine\n');
    expect(await tidyDemo(dir, source)).toBe(false);
    expect(await exists(dir)).toBe(true);
  });

  it('keeps a copy that gained other files', async () => {
    const dir = await prepareDemo(source, scratch);
    await writeFile(join(dir, 'notes.md'), 'mine');
    expect(await tidyDemo(dir, source)).toBe(false);
  });
});

describe('systemscope demo', () => {
  it('is listed in the help', () => {
    expect(createProgram().helpInformation()).toMatch(
      /demo \[options\]\s+open the map of a made-up system/,
    );
  });
});
