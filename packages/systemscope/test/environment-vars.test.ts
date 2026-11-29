import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnvironmentVariables } from '../src/secrets/environment-vars.ts';

let base: string;
let project: string;
let outside: string;

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'ss-envvars-')));
  project = join(base, 'project');
  outside = join(base, 'outside');
  await mkdir(join(project, 'deploy'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(project, '.env'), 'API_URL=http://127.0.0.1:4401\nSHARED=from-env\n');
  await writeFile(join(project, '.env.local'), 'SHARED=from-local\nLOCAL_ONLY=yes\nnot a line\n');
  await writeFile(join(outside, 'other.env'), 'LEAK=nope\n');
  await symlink(join(outside, 'other.env'), join(project, 'linked.env'));
});
afterAll(() => rm(base, { recursive: true, force: true }));

const load = (
  dotenv: string[],
  overrides: Partial<Parameters<typeof loadEnvironmentVariables>[0]> = {},
) =>
  loadEnvironmentVariables({
    dotenv,
    manifestDir: project,
    fileRoot: project,
    allowFiles: [],
    processEnv: {},
    ...overrides,
  });

describe('loadEnvironmentVariables', () => {
  it('reads dotenv files in order, the later one winning', async () => {
    const { values, files, problems } = await load(['.env', '.env.local']);
    expect(values).toMatchObject({
      API_URL: 'http://127.0.0.1:4401',
      SHARED: 'from-local',
      LOCAL_ONLY: 'yes',
    });
    expect(files).toEqual([join(project, '.env'), join(project, '.env.local')]);
    expect(problems).toEqual(['.env.local:3: Expected KEY=value.']);
  });

  it("lets the shell's variables win, as most tools do", async () => {
    const { values } = await load(['.env'], {
      processEnv: { SHARED: 'from-shell', UNSET: undefined },
    });
    expect(values.SHARED).toBe('from-shell');
    expect('UNSET' in values).toBe(false);
  });

  it('reads paths relative to the manifest folder', async () => {
    const { values } = await load(['../.env'], { manifestDir: join(project, 'deploy') });
    expect(values.API_URL).toBe('http://127.0.0.1:4401');
  });

  it('skips missing files and files outside the project, saying why', async () => {
    const { values, problems } = await load(['.env.missing', '../outside/other.env', 'linked.env']);
    expect(values).toEqual({});
    expect(problems).toEqual([
      '.env.missing does not exist, so it was skipped.',
      expect.stringMatching(/^\.\.\/outside\/other\.env is outside the manifest's folder/),
      expect.stringMatching(/^linked\.env is outside the manifest's folder/),
    ]);
  });

  it('reads an outside file the user allowed', async () => {
    const { values } = await load(['linked.env'], { allowFiles: [outside] });
    expect(values.LEAK).toBe('nope');
  });
});
