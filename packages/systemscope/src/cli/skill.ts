import { existsSync } from 'node:fs';
import { cp, lstat, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExitCode } from '../exit-codes.ts';
import { displayPath, type Output, paint } from './output.ts';

export interface SkillInstallOptions {
  /** `project`: this project's `.claude/skills`; `user`: the user's own. */
  scope?: 'project' | 'user';
  /** Any other skills folder, for agents that read skills from elsewhere. */
  dir?: string;
  force?: boolean;
  cwd?: string;
  /** The user's home folder; replaceable in tests. */
  home?: string;
}

/**
 * The agent skill that ships with SystemScope. A published package carries it in `skill/` next
 * to the CLI; from a clone of the repository it is `skills/systemscope/`.
 */
export function resolveSkillDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates = [
    env.SYSTEMSCOPE_SKILL_DIR,
    fileURLToPath(new URL('./skill/', import.meta.url)),
    fileURLToPath(new URL('../../../../skills/systemscope/', import.meta.url)),
  ].filter((dir): dir is string => Boolean(dir));
  return candidates.find((dir) => existsSync(join(dir, 'SKILL.md')));
}

/**
 * `systemscope skill install`: copies the agent skill where agents look for skills, so an agent
 * can map a repository on its own. `.claude/skills` in the project by default.
 */
export async function skillInstallCommand(
  options: SkillInstallOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const source = resolveSkillDir();
  if (!source) {
    out.write(
      `${paint(out, 'red', '✖')} The skill is missing from this installation. Reinstall SystemScope.\n`,
    );
    return ExitCode.Internal;
  }
  const parent = options.dir
    ? resolve(cwd, options.dir)
    : options.scope === 'user'
      ? join(options.home ?? homedir(), '.claude', 'skills')
      : join(cwd, '.claude', 'skills');
  const target = join(parent, 'systemscope');
  const shown = displayPath(cwd, target);
  // In a project, .claude/skills came with the repository. A link anywhere along the way would
  // have --force delete, and the copy write, wherever the repository chose. Your own folders,
  // with --scope user or --dir, may be links you made.
  if (!options.dir && options.scope !== 'user') {
    for (const path of [join(cwd, '.claude'), parent, target]) {
      if ((await lstat(path).catch(() => undefined))?.isSymbolicLink()) {
        out.write(
          `${paint(out, 'red', '✖')} ${displayPath(cwd, path)} is a link. The skill is installed only into the project's own folders, so a repository cannot send it, or --force, somewhere else. Remove the link first.\n`,
        );
        return ExitCode.Usage;
      }
    }
  }
  if (existsSync(target)) {
    if (!options.force) {
      out.write(
        `${paint(out, 'red', '✖')} ${shown} already exists. Use --force to replace it with this version.\n`,
      );
      return ExitCode.Usage;
    }
    await rm(target, { recursive: true, force: true });
  }
  await cp(source, target, { recursive: true });
  out.write(`${paint(out, 'green', '✔')} Installed the SystemScope skill in ${shown}.\n`);
  out.write('  Ask your agent to "map this repository with SystemScope".\n');
  return ExitCode.Ok;
}
