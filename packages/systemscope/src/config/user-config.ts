import { readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/**
 * Settings that belong to the person running SystemScope, not to any project. A manifest can
 * never change them, which is why permissions such as `allowFiles` live here.
 */
export interface UserConfig {
  /** Real paths of files, or folders, outside a project that `${file:}` placeholders may read. */
  allowFiles: string[];
}

export interface LoadedUserConfig {
  config: UserConfig;
  /** Where the settings were read from (the file may not exist). */
  path: string;
  /** Settings that were ignored, and why. Never fatal. */
  problems: string[];
}

/**
 * The folder for SystemScope's own settings: `SYSTEMSCOPE_CONFIG_DIR` when set, otherwise
 * `%APPDATA%\systemscope` on Windows and `$XDG_CONFIG_HOME/systemscope` (by default
 * `~/.config/systemscope`) everywhere else.
 */
export function configDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (env.SYSTEMSCOPE_CONFIG_DIR) return env.SYSTEMSCOPE_CONFIG_DIR;
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'systemscope');
  }
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'systemscope');
}

const KNOWN = new Set(['$schema', 'allowFiles']);

/** Reads `config.json` from the config folder. A missing file means the defaults. */
export async function loadUserConfig(
  dir: string = configDir(),
  home: string = homedir(),
): Promise<LoadedUserConfig> {
  const path = join(dir, 'config.json');
  const config: UserConfig = { allowFiles: [] };
  const problems: string[] = [];

  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return { config, path, problems };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    problems.push(`${path} is not valid JSON, so its settings were ignored.`);
    return { config, path, problems };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    problems.push(`${path} must hold a JSON object.`);
    return { config, path, problems };
  }

  const settings = raw as Record<string, unknown>;
  for (const key of Object.keys(settings)) {
    if (!KNOWN.has(key)) problems.push(`Unknown setting "${key}" in ${path} was ignored.`);
  }

  const allow = settings.allowFiles;
  if (allow !== undefined && !Array.isArray(allow)) {
    problems.push('"allowFiles" must be a list of paths.');
  } else {
    for (const entry of allow ?? []) {
      if (typeof entry !== 'string' || entry === '') {
        problems.push('Every entry in "allowFiles" must be a path.');
        continue;
      }
      const expanded = entry === '~' || entry.startsWith('~/') ? home + entry.slice(1) : entry;
      if (!isAbsolute(expanded)) {
        problems.push(`"${entry}" in "allowFiles" must start with / or ~/, so it was ignored.`);
        continue;
      }
      try {
        config.allowFiles.push(await realpath(expanded));
      } catch {
        problems.push(`"${entry}" in "allowFiles" does not exist, so it was ignored.`);
      }
    }
  }
  return { config, path, problems };
}
