import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEMO_ENV_FILE, prepareDemo, resolveDemoManifest, tidyDemo } from '../src/cli/demo.ts';
import { createProgram } from '../src/cli.ts';
import { demoCredentials } from '../src/demo/mock-api.ts';
import { startDemoServices } from '../src/demo/services.ts';
import { probeRedis } from '../src/probes/redis.ts';
import { probeTcp } from '../src/probes/socket.ts';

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

describe('demo credentials', () => {
  it("writes the run's credentials where the manifest reads them, and tidies them away", async () => {
    const source = resolveDemoManifest({}) ?? '';
    const credentials = demoCredentials();
    const dir = await prepareDemo(source, scratch, credentials);
    const env = await readFile(join(dir, DEMO_ENV_FILE), 'utf8');
    expect(env).toContain(`DEMO_PASSWORD=${credentials.password}`);
    expect(env).toContain(`DEMO_ADMIN_TOKEN=${credentials.adminToken}`);
    expect(await readFile(source, 'utf8')).toContain(`dotenv: [${DEMO_ENV_FILE}]`);
    expect(await tidyDemo(dir, source)).toBe(true);
  });
});

describe('startDemoServices', () => {
  it('starts every stand-in and reports busy ports instead of failing', async () => {
    const first = await startDemoServices(demoCredentials(), {
      api: 0,
      search: 0,
      web: 0,
      admin: 0,
      cache: 0,
      db: 0,
    });
    try {
      expect(first.problems).toEqual([]);
      const api = first.ports.api ?? 0;
      expect((await fetch(`http://127.0.0.1:${api}/health`)).status).toBe(200);
      expect(await probeRedis(`redis://127.0.0.1:${first.ports.cache}`)).toMatchObject({
        ok: true,
        detail: 'PONG',
        version: 'demo stand-in',
      });
      expect((await probeTcp('127.0.0.1', first.ports.db ?? 0)).ok).toBe(true);
      const second = await startDemoServices(demoCredentials(), {
        api,
        search: 0,
        web: 0,
        admin: 0,
        cache: 0,
        db: 0,
      });
      expect(second.problems).toEqual([`Port ${api} is in use, so the demo API will not answer.`]);
      await second.close();
    } finally {
      await first.close();
    }
  });
});

describe('systemscope demo', () => {
  it('is listed in the help', () => {
    expect(createProgram().helpInformation()).toMatch(
      /demo \[options\]\s+open the map of a made-up system/,
    );
  });
});
