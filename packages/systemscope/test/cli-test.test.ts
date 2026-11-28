import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Manifest } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pickEnvironment, type TestOptions, testCommand } from '../src/cli/test.ts';
import { trustCommand } from '../src/cli/trust.ts';
import { run } from '../src/cli.ts';
import { ExitCode } from '../src/exit-codes.ts';

let api: Server;
let base = '';
let project = '';
let broken = '';
let config = '';
let manifestText = '';

beforeAll(async () => {
  api = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/products') return json(200, { items: [{ id: 1 }] });
      if (req.url === '/broken') return json(500, { error: 'boom' });
      if (req.url === '/orders') return json(201, { id: 'o1' });
      return json(200, { ok: true });
    });
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  project = await realpath(await mkdtemp(join(tmpdir(), 'ss-cli-test-')));
  config = await realpath(await mkdtemp(join(tmpdir(), 'ss-cli-config-')));
  broken = await realpath(await mkdtemp(join(tmpdir(), 'ss-cli-broken-')));
  manifestText = [
    'version: 1',
    'name: Shop',
    'nodes:',
    '  api:',
    '    kind: service',
    '    health: { path: /health }',
    '    endpoints:',
    '      health: { method: GET, path: /health }',
    '      products: { method: GET, path: /products, response: { status: 200, schema: { type: object, required: [items] } } }',
    '      broken: { method: GET, path: /broken }',
    '      order: { method: POST, path: /orders }',
    'environments:',
    `  local: { kind: local, default: true, urls: { api: "${base}" } }`,
    `  shared: { kind: staging, urls: { api: "${base}" } }`,
    `  prod: { kind: production, urls: { api: "${base}" } }`,
    'tests:',
    '  up: { type: health, tags: [smoke, ci] }',
    '  smoke: { type: smoke, calls: [api.health, api.products], tags: [smoke, ci] }',
    '  contract: { type: contract, target: api.products, tags: [ci] }',
    '  broken: { type: smoke, calls: [api.broken], tags: [planted] }',
    '  order: { type: smoke, calls: [api.order], expect: { status: 201 } }',
    '',
  ].join('\n');
  await writeFile(join(project, 'systemscope.yaml'), manifestText);
  await writeFile(join(broken, 'systemscope.yaml'), 'version: 1\nname: Broken\nnodes: [oops\n');
});

afterAll(async () => {
  api.closeAllConnections();
  await new Promise((resolve) => api.close(resolve));
  for (const dir of [project, config, broken]) await rm(dir, { recursive: true, force: true });
});

function output() {
  const out = {
    text: '',
    color: false,
    write(text: string) {
      out.text += text;
    },
  };
  return out;
}

async function test(ids: string[], options: TestOptions = {}) {
  const out = output();
  const code = await testCommand(ids, { cwd: project, configDir: config, ...options }, out);
  return { code, text: out.text };
}

describe('systemscope test', () => {
  it('refuses to run before the workspace is trusted, saying how to trust it', async () => {
    const { code, text } = await test([]);
    expect(code).toBe(ExitCode.Blocked);
    expect(text).toContain('This workspace is not trusted yet');
    expect(text).toContain('`systemscope trust`');
    expect(text).toContain('--trust');
  });

  it('runs the tests and reports each one as it finishes', async () => {
    const { code, text } = await test([], { tag: ['ci'], trust: true });
    expect(code).toBe(ExitCode.Ok);
    expect(text).toContain('Testing Shop in local');
    expect(text).toMatch(/✔ up\s+2 passed|✔ up\s+1 passed/);
    expect(text).toMatch(/✔ smoke\s+2 passed/);
    expect(text).toMatch(/✔ contract\s+1 passed/);
    expect(text).toMatch(/✔ 3 passed in /);
  });

  it('exits 1 for a failing test, showing what failed', async () => {
    const { code, text } = await test(['up', 'broken'], { trust: true });
    expect(code).toBe(ExitCode.Failed);
    expect(text).toMatch(/✖ broken\s+1 of 1 did not pass/);
    expect(text).toContain('✖ GET /broken: status: expected "2xx", got 500');
    expect(text).toMatch(/✖ 1 failed, 1 passed in /);
  });

  it('asks for --yes before calls that change data', async () => {
    const asked = await test(['order'], { env: 'shared', trust: true });
    expect(asked.code).toBe(ExitCode.Blocked);
    expect(asked.text).toContain(
      'These tests make calls that can change data in shared: POST /orders. Run them?\nPass --yes to run them.',
    );
    expect((await test(['order'], { env: 'shared', trust: true, yes: true })).code).toBe(
      ExitCode.Ok,
    );
  });

  it('keeps locked environments locked unless --allow-env names them', async () => {
    const locked = await test(['up'], { env: 'prod', trust: true });
    expect(locked.code).toBe(ExitCode.Blocked);
    expect(locked.text).toContain('--allow-env prod');
    expect((await test(['up'], { env: 'prod', trust: true, allowEnv: ['prod'] })).code).toBe(
      ExitCode.Ok,
    );
  });

  it('prints JSON for machines, also when it cannot run', async () => {
    const ran = await test(['up', 'broken'], { trust: true, json: true });
    expect(ran.code).toBe(ExitCode.Failed);
    const parsed = JSON.parse(ran.text) as {
      ok: boolean;
      env: string;
      runs: { test: string; status: string }[];
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.env).toBe('local');
    expect(parsed.runs.map((r) => [r.test, r.status])).toEqual([
      ['up', 'passed'],
      ['broken', 'failed'],
    ]);
    const refused = await test(['up'], { json: true });
    expect(JSON.parse(refused.text)).toMatchObject({ ok: false, code: 'untrusted' });
  });

  it('writes a JUnit report, or prints only that with -', async () => {
    const written = await test(['up', 'broken'], { trust: true, junit: 'report.xml' });
    expect(written.text).toContain('JUnit report: report.xml');
    const xml = await readFile(join(project, 'report.xml'), 'utf8');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain(
      '<testsuites name="Shop (local)" tests="2" failures="1" errors="0" time=',
    );
    expect(xml).toContain(
      '<failure type="failed" message="status: expected &quot;2xx&quot;, got 500">',
    );
    const printed = await test(['up'], { trust: true, junit: '-' });
    expect(printed.text.startsWith('<?xml')).toBe(true);
    expect(printed.text).not.toContain('Testing Shop');
  });

  it('annotates GitHub pull requests on the line that defines the failing test', async () => {
    const { text } = await test(['broken'], { trust: true, format: 'github' });
    const line = manifestText.split('\n').findIndex((l) => l.startsWith('  broken:')) + 1;
    expect(text).toContain(
      `::error file=systemscope.yaml,line=${line},col=3,title=broken%3A GET /broken::status: expected "2xx", got 500`,
    );
  });

  it('explains manifests and options it cannot use, with exit code 2', async () => {
    const env = await test([], { env: 'nowhere', trust: true });
    expect(env).toEqual({
      code: ExitCode.Usage,
      text: 'There is no environment nowhere. Choose one of: local, shared, prod.\n',
    });
    expect(await test([], { tag: ['nightly'], trust: true })).toEqual({
      code: ExitCode.Usage,
      text: 'No tests match.\n',
    });
    const invalid = await test([], { manifest: broken, trust: true });
    expect(invalid.code).toBe(ExitCode.Usage);
    expect(invalid.text).toContain('Fix the problems in the manifest before running tests.');
  });

  it('reads repeatable, comma-separated options from the command line', async () => {
    vi.stubEnv('SYSTEMSCOPE_CONFIG_DIR', config);
    let printed = '';
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      printed += String(chunk);
      return true;
    });
    try {
      const code = await run([
        'node',
        'systemscope',
        'test',
        '--manifest',
        project,
        '--tag',
        'smoke,planted',
        '--type',
        'smoke',
        '--trust',
        '--json',
      ]);
      expect(code).toBe(ExitCode.Failed);
      const parsed = JSON.parse(printed) as { runs: { test: string }[] };
      expect(parsed.runs.map((r) => r.test)).toEqual(['smoke', 'broken']);
    } finally {
      write.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe('systemscope trust', () => {
  it('lists what the workspace may reach, trusts it, and can take it back', async () => {
    const out = output();
    expect(await trustCommand(undefined, { cwd: project, configDir: config, yes: true }, out)).toBe(
      ExitCode.Ok,
    );
    expect(out.text).toContain('Addresses it may call:');
    expect(out.text).toContain(`  ${new URL(base).host}`);
    expect(out.text).toContain('Trusted.');
    expect((await test(['up'])).code).toBe(ExitCode.Ok);

    const again = output();
    await trustCommand(undefined, { cwd: project, configDir: config }, again);
    expect(again.text).toContain('systemscope.yaml is already trusted.');

    const revoked = output();
    await trustCommand(undefined, { cwd: project, configDir: config, revoke: true }, revoked);
    expect(revoked.text).toBe('systemscope.yaml is no longer trusted.\n');
    expect((await test(['up'])).code).toBe(ExitCode.Blocked);
  });

  it('asks when it can, and trusts nothing without a yes', async () => {
    const out = output();
    const ask = vi.fn(async () => false);
    expect(await trustCommand(undefined, { cwd: project, configDir: config }, out, ask)).toBe(
      ExitCode.Blocked,
    );
    expect(ask).toHaveBeenCalledWith('Trust it? [y/N] ');
    expect(out.text).toContain('Not trusted. Run it again with --yes to trust it.');
  });
});

describe('pickEnvironment', () => {
  const manifest = (environments: Record<string, unknown>) =>
    Manifest.parse({ version: 1, name: 'x', nodes: {}, environments });

  it('takes the one asked for, the default, the only one, or local', () => {
    expect(pickEnvironment(manifest({ a: {}, b: {} }), 'b')).toEqual({ env: 'b' });
    expect(pickEnvironment(manifest({ a: {}, b: { default: true } }))).toEqual({ env: 'b' });
    expect(pickEnvironment(manifest({ only: {} }))).toEqual({ env: 'only' });
    expect(pickEnvironment(manifest({ staging: {}, local: {} }))).toEqual({ env: 'local' });
  });

  it('says what to do when it cannot choose', () => {
    expect(pickEnvironment(manifest({ a: {}, b: {} }))).toEqual({
      error: 'Say which environment to test in with --env: a, b.',
    });
    expect(pickEnvironment(manifest({}))).toMatchObject({
      error: expect.stringContaining('The manifest has no environments to test in.'),
    });
  });
});
