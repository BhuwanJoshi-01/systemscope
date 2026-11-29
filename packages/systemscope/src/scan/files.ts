import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { glob } from 'tinyglobby';

const run = promisify(execFile);

/** A file of the project, by its path relative to the project root, with forward slashes. */
export interface ListedFile {
  path: string;
  size: number;
  symlink: boolean;
}

/** Folders that hold dependencies or tools, never the project's own code. */
const VENDORED = new Set([
  'node_modules',
  'bower_components',
  'jspm_packages',
  'vendor',
  'third_party',
  'third-party',
  'Pods',
  'Carthage',
  '.venv',
  'venv',
  'site-packages',
  '.yarn',
  '.pnpm-store',
  '.git',
  '.systemscope',
]);

/** Folders that hold build output. */
const GENERATED_DIRS = new Set([
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  'coverage',
  '__generated__',
  '__pycache__',
  '.turbo',
  '.cache',
  '.parcel-cache',
]);

/** Folders that hold tests, whose fake servers and fixtures are not the project's routes. */
const TEST_DIRS = new Set([
  'test',
  'tests',
  '__tests__',
  '__mocks__',
  'spec',
  'specs',
  'e2e',
  'cypress',
]);

/** True for test files and anything in a test folder: `x.test.ts`, `x_test.go`, `conftest.py`, `tests/…`. */
export function isTestPath(path: string): boolean {
  const parts = path.split('/');
  if (parts.slice(0, -1).some((part) => TEST_DIRS.has(part))) return true;
  const name = parts.at(-1) ?? '';
  return /\.(test|spec)\.[\w]+$|_test\.(go|py)$|^test_[\w]+\.py$|^conftest\.py$|(Test|Tests|IT)\.(java|kt|cs)$/.test(
    name,
  );
}

/** Where a path sits: in a dependency folder, in build output, or in the project's own code. */
export function placeOf(path: string): 'vendored' | 'generated' | 'own' {
  const parts = path.split('/');
  const folders = parts.slice(0, -1);
  if (folders.some((part) => VENDORED.has(part))) return 'vendored';
  if (folders.some((part) => GENERATED_DIRS.has(part))) return 'generated';
  const name = parts.at(-1) ?? '';
  if (
    /\.min\.(js|css)$|\.(js|css)\.map$|\.pb\.go$|_pb2\.py$|\.g\.dart$|\.generated\.\w+$/.test(name)
  ) {
    return 'generated';
  }
  return 'own';
}

/**
 * Every file of the project. Inside a git repository the list comes from git, so .gitignore is
 * honoured and untracked files that are not ignored count too. Elsewhere the folder is walked,
 * leaving out dependency and build folders. Paths are sorted, so the order never changes.
 */
export async function listFiles(
  root: string,
): Promise<{ files: ListedFile[]; source: 'git' | 'walk' }> {
  const fromGit = await gitFiles(root);
  const paths =
    fromGit ??
    (await glob('**/*', {
      cwd: root,
      dot: true,
      onlyFiles: true,
      followSymbolicLinks: false,
      ignore: [...VENDORED, ...GENERATED_DIRS].map((dir) => `**/${dir}/**`),
    }));
  const unique = [...new Set(paths)].sort();
  const files: ListedFile[] = [];
  for (const path of unique) {
    // lstat, not stat: a link is reported as a link and never followed.
    const info = await lstat(join(root, path)).catch(() => undefined);
    if (!info || info.isDirectory()) continue;
    files.push({ path, size: info.size, symlink: info.isSymbolicLink() });
  }
  return { files, source: fromGit ? 'git' : 'walk' };
}

/** Tracked and untracked-but-not-ignored files, or undefined when this is not a git checkout. */
async function gitFiles(root: string): Promise<string[] | undefined> {
  try {
    const { stdout } = await run(
      'git',
      // A repository's own config could start a program to watch files; never let it.
      [
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
      ],
      {
        cwd: root,
        maxBuffer: 256 * 1024 * 1024,
        timeout: 60_000,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      },
    );
    return stdout.split('\0').filter(Boolean);
  } catch {
    return undefined;
  }
}
