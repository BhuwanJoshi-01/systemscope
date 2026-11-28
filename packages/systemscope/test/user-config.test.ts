import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configDir, loadUserConfig } from '../src/config/user-config.ts';

let home: string;
let dir: string;

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'ss-config-')));
  dir = join(home, '.config', 'systemscope');
  await mkdir(dir, { recursive: true });
  await mkdir(join(home, 'secrets'));
  await writeFile(join(home, 'secrets', 'admin.json'), '{}');
  await symlink(join(home, 'secrets'), join(home, 'linked'));
});
afterAll(() => rm(home, { recursive: true, force: true }));

const write = (content: string) => writeFile(join(dir, 'config.json'), content);

describe('configDir', () => {
  it('follows SYSTEMSCOPE_CONFIG_DIR, then XDG_CONFIG_HOME, then ~/.config', () => {
    expect(configDir({ SYSTEMSCOPE_CONFIG_DIR: '/x' }, 'linux', '/home/a')).toBe('/x');
    expect(configDir({ XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/a')).toBe('/xdg/systemscope');
    expect(configDir({}, 'darwin', '/Users/a')).toBe('/Users/a/.config/systemscope');
  });

  it('uses APPDATA on Windows', () => {
    expect(configDir({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32', 'C:\\Users\\a')).toBe(
      join('C:\\Users\\a\\AppData\\Roaming', 'systemscope'),
    );
  });
});

describe('loadUserConfig', () => {
  it('uses the defaults when there is no file', async () => {
    const empty = await realpath(await mkdtemp(join(tmpdir(), 'ss-config-empty-')));
    expect(await loadUserConfig(empty, home)).toMatchObject({
      config: { allowFiles: [] },
      problems: [],
    });
    await rm(empty, { recursive: true });
  });

  it('turns allowed paths into real paths, with ~ meaning home', async () => {
    await write(JSON.stringify({ allowFiles: ['~/secrets/admin.json', `${home}/linked`] }));
    const { config, problems } = await loadUserConfig(dir, home);
    expect(problems).toEqual([]);
    expect(config.allowFiles).toEqual([
      join(home, 'secrets', 'admin.json'),
      // The symlink is resolved, so the boundary check compares real paths.
      join(home, 'secrets'),
    ]);
  });

  it('ignores bad entries and says why', async () => {
    await write(
      JSON.stringify({ allowFiles: ['relative/path', '~/nope.json', 42, ''], colour: 'blue' }),
    );
    const { config, problems } = await loadUserConfig(dir, home);
    expect(config.allowFiles).toEqual([]);
    expect(problems).toEqual([
      expect.stringContaining('Unknown setting "colour"'),
      '"relative/path" in "allowFiles" must start with / or ~/, so it was ignored.',
      '"~/nope.json" in "allowFiles" does not exist, so it was ignored.',
      'Every entry in "allowFiles" must be a path.',
      'Every entry in "allowFiles" must be a path.',
    ]);
  });

  it('survives a broken or odd file', async () => {
    await write('{ not json');
    expect((await loadUserConfig(dir, home)).problems).toEqual([
      expect.stringContaining('is not valid JSON'),
    ]);
    await write('["a"]');
    expect((await loadUserConfig(dir, home)).problems).toEqual([
      expect.stringContaining('must hold a JSON object'),
    ]);
    await write('{"allowFiles": "~/secrets"}');
    expect((await loadUserConfig(dir, home)).problems).toEqual([
      '"allowFiles" must be a list of paths.',
    ]);
  });
});
