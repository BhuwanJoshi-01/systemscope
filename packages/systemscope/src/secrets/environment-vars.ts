import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseDotenv } from './dotenv.ts';
import { isInside, MAX_SECRET_FILE_BYTES } from './resolve.ts';

export interface EnvironmentVariables {
  /** What `${env:NAME}` reads: dotenv files in order, then the shell's variables on top. */
  values: Record<string, string | undefined>;
  /** Real paths of the dotenv files that were read. */
  files: string[];
  /** Files or lines that were skipped, and why. Never contains a value. */
  problems: string[];
}

export interface EnvironmentVariablesInput {
  /** Dotenv files from the environment, as written: relative to the manifest's folder. */
  dotenv: readonly string[];
  manifestDir: string;
  /** Real path of the project folder: dotenv files must be inside it, like any secret file. */
  projectRoot: string;
  /** Real paths outside the project the user allowed in their own settings. */
  allowFiles: readonly string[];
  /** The shell's variables, which win over dotenv files as in most tools. */
  processEnv: NodeJS.ProcessEnv;
}

/**
 * The variables `${env:…}` reads in one environment. Call it only for trusted workspaces:
 * reading dotenv files means reading secrets.
 */
export async function loadEnvironmentVariables(
  input: EnvironmentVariablesInput,
): Promise<EnvironmentVariables> {
  const values: Record<string, string | undefined> = {};
  const files: string[] = [];
  const problems: string[] = [];

  for (const written of input.dotenv) {
    let real: string;
    try {
      real = await realpath(resolve(input.manifestDir, written));
    } catch {
      problems.push(`${written} does not exist, so it was skipped.`);
      continue;
    }
    const allowed =
      isInside(input.projectRoot, real) || input.allowFiles.some((entry) => isInside(entry, real));
    if (!allowed) {
      problems.push(
        `${written} is outside the project folder, so it was not read. To allow it, add it to "allowFiles" in ~/.config/systemscope/config.json.`,
      );
      continue;
    }
    if ((await stat(real)).size > MAX_SECRET_FILE_BYTES) {
      problems.push(`${written} is larger than 1 MB, so it was skipped.`);
      continue;
    }
    const parsed = parseDotenv(await readFile(real, 'utf8'));
    for (const problem of parsed.problems) {
      problems.push(`${written}:${problem.line}: ${problem.message}`);
    }
    for (const [key, value] of parsed.values) values[key] = value;
    files.push(real);
  }

  for (const [key, value] of Object.entries(input.processEnv)) {
    if (value !== undefined) values[key] = value;
  }
  return { values, files, problems };
}
