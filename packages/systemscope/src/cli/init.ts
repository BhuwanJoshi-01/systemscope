import { existsSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { MANIFEST_FILE, SCHEMA_URL } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { type Output, paint } from './output.ts';

export interface InitOptions {
  force?: boolean;
  name?: string;
  /** Path or URL for the schema modeline (default: the published schema). */
  schema?: string;
  cwd?: string;
}

/** A project name from package.json, or from the folder name. */
async function guessName(dir: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { name?: unknown };
    if (typeof pkg.name === 'string' && pkg.name.trim()) return pkg.name.replace(/^@[^/]+\//, '');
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
export function starterManifest(name: string, schema: string = SCHEMA_URL): string {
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

/** Adds `.systemscope/` to .gitignore once. Returns true when the file changed. */
export async function ensureGitignore(dir: string): Promise<boolean> {
  const path = join(dir, '.gitignore');
  let current = '';
  try {
    current = await readFile(path, 'utf8');
  } catch {
    // no .gitignore yet
  }
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(GITIGNORE_ENTRY) || lines.includes('.systemscope')) return false;
  const prefix = current && !current.endsWith('\n') ? '\n' : '';
  await appendFile(path, `${prefix}# SystemScope results and backups\n${GITIGNORE_ENTRY}\n`);
  return true;
}

/** `systemscope init [dir]`: writes a starter systemscope.yaml. */
export async function initCommand(
  dir: string | undefined,
  options: InitOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const target = resolve(cwd, dir ?? '.');
  const path = join(target, MANIFEST_FILE);
  const shown = relative(cwd, path) || path;
  if (existsSync(path) && !options.force) {
    out.write(`${paint(out, 'red', '✖')} ${shown} already exists. Use --force to overwrite it.\n`);
    return ExitCode.Usage;
  }
  const name = options.name ?? (await guessName(target));
  await writeFile(path, starterManifest(name, options.schema));
  const ignored = await ensureGitignore(target);
  out.write(`${paint(out, 'green', '✔')} Created ${shown} for "${name}".\n`);
  if (ignored)
    out.write(`  Added ${GITIGNORE_ENTRY} to .gitignore (results and backups stay local).\n`);
  out.write('\nNext steps:\n');
  out.write(`  1. Describe your services, datastores and their connections in ${shown}.\n`);
  out.write('  2. Run `systemscope validate` to check it.\n');
  out.write('  3. Or let an AI agent fill it in with the SystemScope skill.\n');
  return ExitCode.Ok;
}
