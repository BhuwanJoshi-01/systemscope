import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ExportK6Options,
  type ExportMermaidOptions,
  exportK6Command,
  exportMermaidCommand,
  shownPath,
} from '../src/cli/export.ts';
import { ExitCode } from '../src/exit-codes.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const MANIFEST = [
  'version: 1',
  'name: Shop',
  'nodes:',
  '  api:',
  '    kind: service',
  '    endpoints:',
  '      list: { method: GET, path: /products, limits: { requests: 60, window: 60s } }',
  '      search: { method: GET, path: /search, auth: partner }',
  'environments:',
  '  local: { kind: local, default: true, urls: { api: "http://127.0.0.1:4001" } }',
  '  prod: { kind: production, urls: { api: "https://api.example.com" } }',
  'auth:',
  '  partner: { type: bearer, token: "${env:PARTNER_TOKEN}" }',
  'tests:',
  '  up: { type: health, target: api }',
  '  busy: { type: load, target: api.list, profile: { rps: 5, duration: 10s } }',
  '  finding: { type: load, target: api.search, profile: { vus: 2, duration: 10s } }',
].join('\n');

async function run(ids: string[], options: ExportK6Options = {}, manifest = MANIFEST) {
  const dir = await mkdtemp(join(tmpdir(), 'ss-export-'));
  made.push(dir);
  await writeFile(join(dir, 'systemscope.yaml'), manifest);
  let text = '';
  const out = {
    write: (t: string) => {
      text += t;
    },
    color: false,
  };
  const code = await exportK6Command(ids, { cwd: dir, ...options }, out);
  return { code, text, dir };
}

describe('systemscope export k6', () => {
  it('prints a script for every load test in the default environment', async () => {
    const { code, text } = await run([]);
    expect(code).toBe(ExitCode.Ok);
    expect(text).toMatch(/^\/\/ k6 script exported by SystemScope from Shop, for the local/);
    expect(text).toContain('export function run_busy(session)');
    expect(text).toContain('export function run_finding(session)');
    expect(text).toContain('`http://127.0.0.1:4001/products`');
  });

  it('exports for production too, since k6 is how a load runs there', async () => {
    const { code, text } = await run(['busy'], { env: 'prod' });
    expect(code).toBe(ExitCode.Ok);
    expect(text).toContain('`https://api.example.com/products`');
    expect(text).not.toContain('run_finding');
  });

  it('writes a file, then says what it left out and how to run it', async () => {
    const { code, text, dir } = await run([], { out: 'load.js' });
    expect(code).toBe(ExitCode.Ok);
    expect(text).toBe(
      [
        '✔ Wrote load.js: 2 load tests for local.',
        '  ! GET /products allows 60 requests per 60s: 5 per second is over it, so most calls will be refused.',
        '  Run it with: k6 run -e PARTNER_TOKEN=… load.js',
        '',
      ].join('\n'),
    );
    const script = await readFile(join(dir, 'load.js'), 'utf8');
    expect(script).toContain('`Bearer ${__ENV.PARTNER_TOKEN}`');
  });

  it('refuses tests that are not there or are not load tests, and says which', async () => {
    expect(await run(['nope'])).toMatchObject({
      code: ExitCode.Usage,
      text: 'There is no test nope.\n',
    });
    expect(await run(['up'])).toMatchObject({
      code: ExitCode.Usage,
      text: 'up is a health test, not a load test.\n',
    });
    expect(await run([], { env: 'staging' })).toMatchObject({
      code: ExitCode.Usage,
      text: 'There is no environment staging. Choose one of: local, prod.\n',
    });
  });

  it('says when there is nothing to export, or the manifest has problems', async () => {
    const none = MANIFEST.split('\n')
      .filter((line) => !line.includes('type: load'))
      .join('\n');
    expect(await run([], {}, none)).toMatchObject({
      code: ExitCode.Usage,
      text: 'The manifest has no load tests. Add one under tests: with type: load.\n',
    });
    const broken = await run([], {}, `${MANIFEST}\n  bad: { type: load, target: api.nowhere }`);
    expect(broken.code).toBe(ExitCode.Usage);
    expect(broken.text).toContain('Fix the problems in the manifest before exporting.');
  });
});

describe('systemscope export mermaid', () => {
  async function chart(options: ExportMermaidOptions = {}, manifest = MANIFEST) {
    const dir = await mkdtemp(join(tmpdir(), 'ss-mermaid-'));
    made.push(dir);
    await writeFile(join(dir, 'systemscope.yaml'), manifest);
    let text = '';
    const out = {
      write: (t: string) => {
        text += t;
      },
      color: false,
    };
    const code = await exportMermaidCommand({ cwd: dir, ...options }, out);
    return { code, text, dir };
  }

  it('prints the map as a flowchart, titled with the system name', async () => {
    const { code, text } = await chart();
    expect(code).toBe(ExitCode.Ok);
    expect(text).toBe('---\ntitle: "Shop"\n---\nflowchart LR\n  n_api["api"]\n');
  });

  it('wraps it for Markdown, or writes it to a file', async () => {
    const fenced = await chart({ markdown: true, direction: 'TB' });
    expect(fenced.text.startsWith('```mermaid\n---\n')).toBe(true);
    expect(fenced.text).toContain('flowchart TB\n');
    expect(fenced.text.endsWith('```\n')).toBe(true);

    const written = await chart({ out: 'map.mmd' });
    expect(written.text).toBe('✔ Wrote map.mmd: 1 part.\n');
    expect(await readFile(join(written.dir, 'map.mmd'), 'utf8')).toContain('flowchart LR');
  });

  it('says when the manifest has problems', async () => {
    const broken = await chart({}, `${MANIFEST}\n  bad: { type: load, target: api.nowhere }`);
    expect(broken.code).toBe(ExitCode.Usage);
    expect(broken.text).toContain('Fix the problems in the manifest before exporting.');
  });
});

describe('paths in what the exports say', () => {
  it('are short inside the current folder, and whole anywhere else', () => {
    expect(shownPath('/work/shop', '/work/shop/k6.js')).toBe('k6.js');
    expect(shownPath('/work/shop', '/work/shop')).toBe('.');
    expect(shownPath('/work/shop', '/tmp/out/k6.js')).toBe('/tmp/out/k6.js');
    expect(shownPath('/work/shop', '/work/shopping/k6.js')).toBe('/work/shopping/k6.js');
  });
});
