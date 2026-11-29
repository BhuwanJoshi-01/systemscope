import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Reach } from '../src/trust/reach.ts';
import { TrustStore } from '../src/trust/store.ts';

let base: string;
let manifest: string;

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'ss-trust-')));
  await mkdir(join(base, 'project'));
  manifest = join(base, 'project', 'systemscope.yaml');
  await writeFile(manifest, 'version: 1\n');
  await symlink(join(base, 'project'), join(base, 'link'));
});
afterAll(() => rm(base, { recursive: true, force: true }));

const reach = (overrides: Partial<Reach> = {}): Reach => ({
  projectRoot: '/work/project',
  hosts: ['127.0.0.1:4401'],
  hiddenAddresses: [],
  files: ['.env.local'],
  envVars: ['API_TOKEN'],
  ...overrides,
});

let n = 0;
const store = () =>
  new TrustStore(join(base, `config-${n++}`, 'trust.json'), () => new Date('2026-11-29T10:00:00Z'));

describe('TrustStore', () => {
  it('trusts nothing at first', async () => {
    expect(await store().isTrusted(manifest, reach())).toBe(false);
  });

  it('remembers a trusted manifest while its reach stays the same or shrinks', async () => {
    const trust = store();
    await trust.trust(manifest, reach());
    expect(await trust.isTrusted(manifest, reach())).toBe(true);
    expect(await trust.isTrusted(manifest, reach({ files: [] }))).toBe(true);
  });

  it('asks again when the reach grows', async () => {
    const trust = store();
    await trust.trust(manifest, reach());
    expect(
      await trust.isTrusted(manifest, reach({ hosts: ['127.0.0.1:4401', 'evil.example'] })),
    ).toBe(false);
    expect(await trust.isTrusted(manifest, reach({ envVars: ['AWS_SECRET_ACCESS_KEY'] }))).toBe(
      false,
    );
  });

  it('adds new reach to what was agreed before', async () => {
    const trust = store();
    await trust.trust(manifest, reach());
    const entry = await trust.trust(manifest, reach({ hosts: ['api.example.com'] }));
    expect(entry.reach.hosts).toEqual(['127.0.0.1:4401', 'api.example.com']);
    expect(await trust.isTrusted(manifest, reach())).toBe(true);
    expect(entry.trustedAt).toBe('2026-11-29T10:00:00.000Z');
  });

  it('keys manifests by real path', async () => {
    const trust = store();
    await trust.trust(join(base, 'link', 'systemscope.yaml'), reach());
    expect(await trust.isTrusted(manifest, reach())).toBe(true);
    expect((await trust.list()).map((e) => e.manifest)).toEqual([manifest]);
  });

  it('forgets a workspace on revoke', async () => {
    const trust = store();
    await trust.trust(manifest, reach());
    expect(await trust.revoke(manifest)).toBe(true);
    expect(await trust.revoke(manifest)).toBe(false);
    expect(await trust.isTrusted(manifest, reach())).toBe(false);
  });

  it('writes a private file atomically, leaving no temporary files', async () => {
    const trust = store();
    await trust.trust(manifest, reach());
    expect((await stat(trust.file)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(trust.file, '..'))).toEqual(['trust.json']);
    expect(JSON.parse(await readFile(trust.file, 'utf8'))).toMatchObject({
      version: 1,
      workspaces: [{ manifest }],
    });
  });

  it('treats a damaged file as trusting nothing', async () => {
    const trust = store();
    await mkdir(join(trust.file, '..'), { recursive: true });
    for (const content of [
      '{ broken',
      'null',
      '{"workspaces": "x"}',
      '{"workspaces": [{"manifest": 1}]}',
    ]) {
      await writeFile(trust.file, content);
      expect(await trust.list()).toEqual([]);
      expect(await trust.isTrusted(manifest, reach())).toBe(false);
    }
    // Trusting again replaces the damaged file.
    await trust.trust(manifest, reach());
    expect(await trust.isTrusted(manifest, reach())).toBe(true);
  });
});

describe('a project folder that moves', () => {
  it('asks again, and what was agreed before does not carry over', async () => {
    const store = new TrustStore(join(base, 'moved.json'));
    await store.trust(manifest, reach({ files: ['.npmrc'] }));
    const moved = reach({ projectRoot: '/work', files: ['.npmrc'] });
    expect(await store.isTrusted(manifest, moved)).toBe(false);
    const entry = await store.trust(manifest, reach({ projectRoot: '/work', files: ['.env'] }));
    expect(entry.reach.projectRoot).toBe('/work');
    expect(entry.reach.files).toEqual(['.env']);
  });
});
