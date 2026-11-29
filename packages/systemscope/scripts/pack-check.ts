/**
 * Packs the CLI as npm would publish it, installs the tarball in an empty folder outside the
 * repository and runs it there: what someone gets from `npm install systemscope`.
 *
 * Run it after `pnpm build`:  node packages/systemscope/scripts/pack-check.ts
 * Set KEEP=1 to keep the folder it works in.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8'));
const MAX_BYTES = 5 * 1024 * 1024;

/** Files the tarball must have: the CLI, what it looks for beside itself, and npm's own. */
const REQUIRED = [
  'package.json',
  'README.md',
  'LICENSE',
  'NOTICE',
  'dist/bin.js',
  'dist/index.js',
  'dist/load-worker.js',
  'dist/scan-worker.js',
  'dist/web/index.html',
  'dist/web/THIRD-PARTY-LICENSES.md',
  'dist/demo/systemscope.yaml',
  'dist/skill/SKILL.md',
];

const work = mkdtempSync(join(tmpdir(), 'systemscope-pack-'));
// SystemScope's own settings (trust) go here, never to the user's real settings folder.
const env = { ...process.env, SYSTEMSCOPE_CONFIG_DIR: join(work, 'config'), NO_COLOR: '1' };
let runner: ChildProcess | undefined;

function check(what: string, ok: boolean, detail = ''): void {
  if (!ok) throw new Error(`${what}${detail ? `: ${detail}` : ''}`);
  console.log(`✔ ${what}`);
}

/** Runs the installed CLI; a non-zero exit throws with everything it printed. */
function systemscope(args: string[], cwd: string): string {
  try {
    return execFileSync(join(work, 'app', 'node_modules', '.bin', 'systemscope'), args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const { status, stdout, stderr } = error as { status: number; stdout: string; stderr: string };
    throw new Error(`systemscope ${args.join(' ')} exited with ${status}\n${stdout}${stderr}`);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

/**
 * Starts the installed CLI's `demo` or `serve` and resolves once it answers, with its address
 * and everything it printed so far.
 */
async function startRunner(
  command: 'demo' | 'serve',
  cwd: string,
  ready: (output: string) => boolean,
): Promise<{ base: string; output: string }> {
  const port = await freePort();
  const child = spawn(
    join(work, 'app', 'node_modules', '.bin', 'systemscope'),
    [command, '--no-open', '--port', String(port)],
    { cwd, env: { ...env, SYSTEMSCOPE_TOKEN: 'pack-check' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  runner = child;
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr?.on('data', (chunk) => {
    output += chunk;
  });
  const base = `http://127.0.0.1:${port}`;
  for (let tries = 0; tries < 60; tries += 1) {
    if (child.exitCode !== null) throw new Error(`systemscope ${command} exited early\n${output}`);
    const up = await fetch(`${base}/api/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (up && ready(output)) return { base, output };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`systemscope ${command} did not answer in 30 seconds\n${output}`);
}

/** Stops the runner as Ctrl+C would, and resolves with its exit code. */
function stopRunner(): Promise<number | null> {
  const child = runner;
  runner = undefined;
  if (!child || child.exitCode !== null) return Promise.resolve(child?.exitCode ?? null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.kill('SIGINT');
  });
}

async function main(): Promise<void> {
  check(
    'the package is built',
    existsSync(join(PACKAGE, 'dist', 'bin.js')),
    'run pnpm build first',
  );

  // Packed as npm would publish it.
  execFileSync('pnpm', ['pack', '--pack-destination', work], { cwd: PACKAGE, stdio: 'ignore' });
  const tarball = readdirSync(work).find((file) => file.endsWith('.tgz'));
  if (!tarball) throw new Error('pnpm pack wrote no tarball');
  const tgz = join(work, tarball);
  const bytes = statSync(tgz).size;
  check(`the tarball is ${(bytes / 1024 / 1024).toFixed(2)} MB, under 5 MB`, bytes < MAX_BYTES);
  const files = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map((file) => file.replace(/^package\//, ''));
  const missing = REQUIRED.filter((file) => !files.includes(file));
  check(
    'it has the CLI, its web UI, demo, skill and licenses',
    missing.length === 0,
    missing.join(', '),
  );
  const stray = files.filter(
    (file) => !(file.startsWith('dist/') || REQUIRED.includes(file)) || /\.(ts|map)$/.test(file),
  );
  check('and nothing else: no sources, tests or source maps', stray.length === 0, stray.join(', '));

  // Installed in an empty folder, away from the repository and its fallbacks.
  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{ "name": "pack-check", "private": true }\n');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', tgz], {
    cwd: app,
    stdio: 'inherit',
  });
  check(
    `npm installs it, and --version says ${version}`,
    systemscope(['--version'], app).trim() === version,
  );

  const empty = join(work, 'empty');
  mkdirSync(empty);
  systemscope(['init'], empty);
  systemscope(['validate'], empty);
  check('init writes a valid starter manifest', existsSync(join(empty, 'systemscope.yaml')));

  // A small Express project: the scanner and its parser come with the package.
  const shop = join(work, 'shop');
  mkdirSync(join(shop, 'src'), { recursive: true });
  writeFileSync(
    join(shop, 'package.json'),
    '{ "name": "shop", "dependencies": { "express": "5.1.0" } }\n',
  );
  writeFileSync(
    join(shop, 'src', 'server.js'),
    [
      "import express from 'express';",
      'const app = express();',
      "app.get('/health', (req, res) => res.send('ok'));",
      "app.get('/users/:id', (req, res) => res.json({}));",
      "app.post('/orders', (req, res) => res.status(201).json({}));",
      'app.listen(3000);',
      '',
    ].join('\n'),
  );
  const scan = JSON.parse(systemscope(['scan', '.', '--json'], shop));
  check('scan finds the 3 routes', scan.routes.length === 3, JSON.stringify(scan.routes));
  systemscope(['init', '--scan'], shop);
  systemscope(['validate'], shop);
  systemscope(['check'], shop);
  check('init --scan maps it, and validate and check pass', true);
  systemscope(['skill', 'install'], shop);
  check(
    'skill install copies the skill from the package',
    existsSync(join(shop, '.claude', 'skills', 'systemscope', 'SKILL.md')),
  );
  systemscope(['export', 'static', '--out', 'site'], shop);
  const exported = readFileSync(join(shop, 'site', 'index.html'), 'utf8');
  const script = /src="\.\/(assets\/[^"]+\.js)"/.exec(exported)?.[1];
  check(
    'export static writes the map with the packaged web UI',
    exported.includes('id="systemscope-snapshot"') &&
      script !== undefined &&
      existsSync(join(shop, 'site', script)),
    script,
  );

  // The shop's map, served from the package: its code is compared in the packaged scan worker.
  const served = await startRunner('serve', shop, () => true);
  const login = await fetch(`${served.base}/?token=pack-check`, { redirect: 'manual' });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const drift = (await (
    await fetch(`${served.base}/api/drift`, { headers: { cookie } })
  ).json()) as {
    compared?: { routes?: number };
  };
  check(
    'serve compares the map with the code, in the packaged scan worker',
    drift.compared?.routes === 3,
    JSON.stringify(drift),
  );
  await stopRunner();

  const started = await startRunner('demo', app, (output) =>
    /A fresh copy of the demo is in \S+/.test(output),
  );
  const base = started.base;
  const copy = /A fresh copy of the demo is in (\S+)/.exec(started.output)?.[1] ?? '';
  const page = await (await fetch(`${base}/`)).text();
  check(
    'demo serves the web UI from the package',
    page.includes('type="module"') && !page.includes('is not built'),
    page.slice(0, 200),
  );
  systemscope(['test', '-m', copy, '--trust', '--smoke'], app);
  check('the smoke tests pass against the demo', true);
  systemscope(['test', '-m', copy, '--trust', 'catalogue-load'], app);
  check('a load test runs in the packaged worker', true);
  check('the demo stops on Ctrl+C', (await stopRunner()) === 0);
  check('and removes its copy', !existsSync(copy), copy);
}

try {
  await main();
  console.log('\nThe packed package installs and works.');
} catch (error) {
  console.error(`\n✖ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await stopRunner();
  if (process.env.KEEP) console.log(`Kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
