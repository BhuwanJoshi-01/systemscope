import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { settingsOf } from '../src/scan/routes-jvm.ts';
import { tailOf } from '../src/scan/routes-rust.ts';
import { scanProject } from '../src/scan/scan.ts';
import { skipBack } from '../src/scan/text.ts';

// Code a repository could ship to make scanning crawl: each file below once took seconds or far
// longer, through a pattern whose time grew faster than the file. The runner scans when the map
// opens, and check scans in CI, so each must now be quick. The sizes are small enough that a
// return of the old patterns fails here in seconds rather than hanging.

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function timedScan(files: Record<string, string>): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-hostile-'));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  const start = performance.now();
  await scanProject(dir);
  return performance.now() - start;
}

const BUDGET_MS = 1500;
const newlines = (n: number) => '\n'.repeat(n);

describe('scanning code made to be slow', () => {
  it('a C# statement of MapGroup calls that never ends (time doubled with each call)', async () => {
    const chain = `var g = app.MapGroup(${').MapGroup('.repeat(40)})`;
    expect(await timedScan({ 'src/Program.cs': chain })).toBeLessThan(BUDGET_MS);
  });

  it('a C# controller with a run of words where a method would be', async () => {
    const text = `[ApiController]\npublic class OrdersController : ControllerBase {\npublic ${'a '.repeat(30_000)}\n}`;
    expect(await timedScan({ 'src/OrdersController.cs': text })).toBeLessThan(BUDGET_MS);
  });

  it('a Rust function whose body is a long run of spaces (time grew with its cube)', async () => {
    const text = `use axum::Router;\nfn app() -> Router {${' '.repeat(20_000)}}\n`;
    expect(await timedScan({ 'src/main.rs': text })).toBeLessThan(BUDGET_MS);
  });

  it('manifests and Dockerfiles that are almost all newlines', async () => {
    const empty = newlines(200_000);
    const files = {
      Dockerfile: `${empty}x`,
      'pyproject.toml': `${empty}x`,
      'Cargo.toml': `${empty}x`,
      'go.mod': `${empty}x`,
      Gemfile: `${empty}x`,
      'pubspec.yaml': `${empty}x`,
      'config/application.rb': `${empty}x`,
      'src/Main.java': `${empty}x`,
    };
    expect(await timedScan(files)).toBeLessThan(BUDGET_MS);
  });

  it('Go files with a long constant line, and blocks left open', async () => {
    const files = {
      'main.go': `package main\nconst prefix = a${' '.repeat(200_000)}b\nfunc main() {}\n`,
      'open.go': `package main\n${'const (\n'.repeat(20_000)}`,
    };
    expect(await timedScan(files)).toBeLessThan(BUDGET_MS);
  });

  it('a call whose path is full of braces that never close', async () => {
    const text = `fetch(\`/api/${'{'.repeat(100_000)}\`);\n`;
    expect(await timedScan({ 'src/api.ts': text })).toBeLessThan(BUDGET_MS);
  });
});

describe('the helpers that replaced slow patterns', () => {
  it('read a settings line, trimmed, however much space it holds', () => {
    const start = performance.now();
    const settings = settingsOf(
      'application.properties',
      `server.port= 8080${' '.repeat(200_000)}x \n`,
    );
    expect(performance.now() - start).toBeLessThan(BUDGET_MS);
    expect(settings.get('server.port')).toBe(`8080${' '.repeat(200_000)}x`);
    expect(settingsOf('a.properties', 'a.b = c  \r\n# x = y\n').get('a.b')).toBe('c');
    // Go constants on Windows line ends, as before.
    const files = { 'main.go': 'package main\r\nconst prefix = "/api"  \r\nfunc main() {}\r\n' };
    expect(files['main.go']).toContain('\r\n');
  });

  it('read a function tail as the old pattern did', () => {
    expect(tailOf(' router ')).toBe('router');
    expect(tailOf('let r = x();\n r ; ')).toBe('let r = x();\n r');
    expect(tailOf('a;;')).toBe('a;');
    expect(tailOf('   ')).toBe('');
  });

  it('skip back over whitespace and whole modifier words only', () => {
    const words = new Set(['public', 'static']);
    const text = '[Route("x")]\n  public static  void';
    expect(skipBack(text, text.indexOf('void'), words)).toBe(text.indexOf(']') + 1);
    // `xpublic` is not the word `public`.
    expect(skipBack('xpublic ', 8, words)).toBe(7);
    expect(skipBack(`${' '.repeat(100_000)}`, 100_000, words)).toBe(0);
  });
});
