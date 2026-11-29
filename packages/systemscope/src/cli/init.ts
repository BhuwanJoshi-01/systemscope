import { appendFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';
import { MANIFEST_FILE, SCHEMA_URL } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { APPEND_OWN, WRITE_OWN } from '../files/own.ts';
import { scanProject } from '../scan/scan.ts';
import { projectLines, starterFromScan } from '../scan/starter.ts';
import { displayPath, type Output, paint } from './output.ts';

export interface InitOptions {
  force?: boolean;
  name?: string;
  /** Path or URL for the schema modeline (default: the published schema). */
  schema?: string;
  /** Write the starter from a scan of the code, not from the template. */
  scan?: boolean;
  /**
   * Where to write the manifest, a file or a folder, when it should not sit with the code (a
   * private map of someone else's repository). Its `project.root` then points back at the code.
   */
  out?: string;
  cwd?: string;
}

/** npm's rule for package names, roughly: anything else is not a name to write into a file. */
const PACKAGE_NAME = /^(?:@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/i;

/** A project name from package.json, when it is a real package name, or from the folder name. */
async function guessName(dir: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { name?: unknown };
    if (typeof pkg.name === 'string' && pkg.name.length <= 214 && PACKAGE_NAME.test(pkg.name)) {
      return pkg.name.replace(/^@[^/]+\//, '');
    }
  } catch {
    // no package.json: fall through
  }
  return basename(resolve(dir));
}

function yamlString(text: string): string {
  return /^[\w .-]+$/.test(text) && !/^(true|false|null|yes|no|on|off|\d)/i.test(text)
    ? text
    : JSON.stringify(text);
}

/** The starter manifest: valid as written, with comments that explain each section. */
export function starterManifest(name: string, schema: string = SCHEMA_URL, root?: string): string {
  return [
    `# yaml-language-server: $schema=${schema}`,
    '#',
    '# Your architecture, as data. Edit this file, then run:',
    '#   systemscope validate     check it',
    '#   systemscope serve        open the live map',
    '# Inside { … }, quote values that contain , : { } or #.',
    '',
    'version: 1',
    `name: ${yamlString(name)}`,
    ...projectLines(root),
    '',
    '# Frames drawn around related nodes on the map.',
    'groups:',
    '  core: { label: Core services }',
    '',
    '# Every part of your system: apps, services, workers, datastores, outside APIs.',
    'nodes:',
    '  app:',
    '    kind: service            # frontend, service, worker, database, cache, queue, external, …',
    '    label: My app',
    '    group: core',
    '    tech: []                 # for example [typescript, express]',
    '    health: { path: /health }',
    '    endpoints:',
    '      health: { method: GET, path: /health, auth: none }',
    '    # uses:                  # arrows to the nodes this one calls',
    '    #   - { to: db, protocol: sql }',
    '',
    '# Where the system runs. Secrets are written as placeholders, never as values:',
    '#   connections: { db: "${env:DATABASE_URL}" }',
    'environments:',
    '  local:',
    '    kind: local',
    '    default: true',
    '    urls:',
    '      app: http://127.0.0.1:3000',
    '',
    '# Checks you can run from the map or with `systemscope test`.',
    'tests:',
    '  up: { type: health }',
    '',
  ].join('\n');
}

const GITIGNORE_ENTRY = '.systemscope/';

/** The first folder of an absolute path, with its root: `/home`, `C:\\Users`. */
function topFolder(path: string): string {
  const { root } = parse(path);
  return root + (path.slice(root.length).split(sep)[0] ?? '');
}

/**
 * `project.root` for a manifest in `home` that describes the code in `code`: none when they are
 * the same folder, relative when they share more than the root of the file system, and absolute
 * when they do not, so it reads `/srv/code` rather than `../../../../srv/code`.
 */
export function projectRootFrom(home: string, code: string): string | undefined {
  if (home === code) return undefined;
  const path = topFolder(home) === topFolder(code) ? relative(home, code) : code;
  return path.split(sep).join('/');
}

/** A manifest file from `--out`: a .yaml file as given, or systemscope.yaml in a folder. */
function manifestPathOf(out: string): string {
  return /\.ya?ml$/i.test(out) ? out : join(out, MANIFEST_FILE);
}

/**
 * Adds `.systemscope/` to .gitignore once: 'added', or 'there' when it was already. A .gitignore
 * that is a link is left alone ('link'), so a repository cannot have init add to another file.
 */
export async function ensureGitignore(dir: string): Promise<'added' | 'there' | 'link'> {
  const path = join(dir, '.gitignore');
  let current = '';
  try {
    current = await readFile(path, 'utf8');
  } catch {
    // no .gitignore yet
  }
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(GITIGNORE_ENTRY) || lines.includes('.systemscope')) return 'there';
  const prefix = current && !current.endsWith('\n') ? '\n' : '';
  try {
    await appendFile(path, `${prefix}# SystemScope results and backups\n${GITIGNORE_ENTRY}\n`, {
      flag: APPEND_OWN,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') return 'link';
    throw error;
  }
  return 'added';
}

/** `systemscope init [dir]`: writes a starter systemscope.yaml. */
export async function initCommand(
  dir: string | undefined,
  options: InitOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const target = resolve(cwd, dir ?? '.');
  const path = options.out
    ? manifestPathOf(resolve(cwd, options.out))
    : join(target, MANIFEST_FILE);
  // Results and backups go next to the manifest; the code's folder is left alone.
  const home = dirname(path);
  const root = projectRootFrom(home, target);
  const shown = displayPath(cwd, path);
  const existing = await lstat(path).catch(() => undefined);
  // A link where the manifest goes, even one that leads nowhere yet, could send it into any
  // file of yours, such as one your shell reads. init writes only where there is no link.
  if (existing?.isSymbolicLink()) {
    out.write(
      `${paint(out, 'red', '✖')} ${shown} is a link. init writes the manifest only where there is no link, so a repository cannot have it write somewhere else. Remove the link first.\n`,
    );
    return ExitCode.Usage;
  }
  if (existing && !options.force) {
    out.write(`${paint(out, 'red', '✖')} ${shown} already exists. Use --force to overwrite it.\n`);
    return ExitCode.Usage;
  }
  const name = options.name ?? (await guessName(target));
  const starter = options.scan
    ? starterFromScan(await scanProject(target), name, options.schema, root)
    : undefined;
  const found = starter && starter.parts + starter.stores > 0;
  await mkdir(home, { recursive: true });
  // A new file only (or, with --force, the file itself), never through a link put there since.
  await writeFile(path, found ? starter.yaml : starterManifest(name, options.schema, root), {
    flag: options.force ? WRITE_OWN : 'wx',
  });
  const ignored = await ensureGitignore(home);
  if (starter && found) {
    const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    out.write(
      `${paint(out, 'green', '✔')} Created ${shown} for "${name}" from the code: ${count(starter.parts, 'service or app')}, ${count(starter.endpoints, 'endpoint')}, ${count(starter.stores, 'datastore or outside service')}.\n`,
    );
  } else {
    out.write(`${paint(out, 'green', '✔')} Created ${shown} for "${name}".\n`);
    if (starter)
      out.write('  The scan found no services or datastores, so this is the template.\n');
  }
  if (root) out.write(`  Its project.root points at the code in ${displayPath(cwd, target)}.\n`);
  if (ignored === 'added')
    out.write(`  Added ${GITIGNORE_ENTRY} to .gitignore (results and backups stay local).\n`);
  if (ignored === 'link')
    out.write(
      `  ${paint(out, 'yellow', '!')} .gitignore is a link, so it was left alone: add ${GITIGNORE_ENTRY} to it yourself.\n`,
    );
  out.write('\nNext steps:\n');
  if (found) {
    out.write(`  1. Check every \`confidence: inferred\` in ${shown}: the scan guessed those.\n`);
    out.write('  2. Add where each service answers under environments.local.urls.\n');
    const folder = home === cwd ? '' : ` ${displayPath(cwd, home)}`;
    out.write(`  3. Run \`systemscope check${folder}\` to see what still differs from the code.\n`);
  } else {
    out.write(`  1. Describe your services, datastores and their connections in ${shown}.\n`);
    out.write('  2. Run `systemscope validate` to check it.\n');
    out.write('  3. Or let an AI agent fill it in with the SystemScope skill.\n');
  }
  return ExitCode.Ok;
}
