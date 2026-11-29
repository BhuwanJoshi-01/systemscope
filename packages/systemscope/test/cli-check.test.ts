import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type CheckOptions, checkCommand } from '../src/cli/check.ts';
import { globToRegExp } from '../src/drift/baseline.ts';
import { ExitCode } from '../src/exit-codes.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const CODE: Record<string, string> = {
  'api/src/app.ts': [
    "import express from 'express';",
    "import { users } from './users';",
    'const app = express();',
    "app.get('/health', (req, res) => res.send('ok'));",
    "app.use('/users', users);",
    'export default app;',
  ].join('\n'),
  'api/src/users.ts': [
    "import { Router } from 'express';",
    'export const users = Router();',
    "users.get('/', (req, res) => res.json([]));",
    "users.get('/:id', (req, res) => res.json({}));",
  ].join('\n'),
};

const MANIFEST = (endpoints: string[], extra = '') =>
  [
    'version: 1',
    'name: Shop',
    extra,
    'nodes:',
    '  api:',
    '    kind: service',
    '    tech: [typescript, express]',
    '    code: api',
    '    endpoints:',
    ...endpoints.map((e) => `      ${e}`),
    '',
  ]
    .filter((line) => line !== '')
    .join('\n');

const ALL = [
  'health: { method: GET, path: /health }',
  'users.list: { method: GET, path: /users }',
  'users.get: { method: GET, path: "/users/{id}" }',
];

async function project(manifest: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-check-'));
  made.push(dir);
  for (const [path, content] of Object.entries({ ...CODE, 'systemscope.yaml': `${manifest}\n` })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

async function check(dir: string, options: CheckOptions = {}) {
  let text = '';
  const out = {
    write: (t: string) => {
      text += t;
    },
    color: false,
  };
  const code = await checkCommand(undefined, { cwd: dir, ...options }, out);
  return { code, text };
}

describe('systemscope check', () => {
  it('passes when the map matches the code, saying what it compared', async () => {
    const dir = await project(MANIFEST(ALL));
    expect(await check(dir)).toEqual({
      code: ExitCode.Ok,
      text: '✔ The map matches the code: 1 part and 3 routes compared.\n',
    });
  });

  it('fails with a GitHub annotation on the line of a route deleted from the map', async () => {
    const dir = await project(MANIFEST(ALL.slice(0, 2)));
    const { code, text } = await check(dir, { format: 'github' });
    expect(code).toBe(ExitCode.Failed);
    expect(text).toContain(
      '::error file=api/src/users.ts,line=4,title=Not on the map::GET /users/{id} is in api\'s code but not on the map.%0AAdd under nodes.api.endpoints in systemscope.yaml:%0Ausers.get: { method: GET, path: "/users/{id}", evidence: "api/src/users.ts:4", confidence: confirmed }',
    );
    expect(text).toContain('1 error: 1 part and 3 routes compared.');
  });

  it('explains drift in plain text, with the YAML to add', async () => {
    const dir = await project(
      MANIFEST([...ALL.slice(0, 2), 'orders: { method: POST, path: /orders }']),
    );
    const { code, text } = await check(dir);
    expect(code).toBe(ExitCode.Failed);
    expect(text).toContain(
      "✖ GET /users/{id} is in api's code but not on the map.  api/src/users.ts:4",
    );
    expect(text).toContain('    add under nodes.api.endpoints in systemscope.yaml:');
    expect(text).toContain(
      "✖ POST /orders is on the map but not in api's code.  systemscope.yaml:11:7",
    );
    expect(text).toMatch(/✖ 2 errors: 1 part and 3 routes compared\.\n$/);
  });

  it('fails on warnings only when strict', async () => {
    const dir = await project(
      MANIFEST([...ALL, 'maybe: { method: GET, path: /maybe, confidence: inferred }']),
    );
    expect((await check(dir)).code).toBe(ExitCode.Ok);
    expect((await check(dir, { strict: true })).code).toBe(ExitCode.Failed);
  });

  it('skips drift the manifest ignores, by fingerprint or by code path', async () => {
    const byPath = await project(
      MANIFEST(ALL.slice(0, 2), 'drift: { ignore: ["api/src/users.ts"] }'),
    );
    expect(await check(byPath)).toMatchObject({ code: ExitCode.Ok });
    const json = JSON.parse((await check(byPath, { json: true })).text);
    expect(json).toMatchObject({ ok: true, ignored: 1, counts: { error: 0 } });
    // A fingerprint works too: take it from the drift the check reports without ignores.
    const plain = await project(MANIFEST(ALL.slice(0, 2)));
    const [item] = JSON.parse((await check(plain, { json: true })).text).items;
    const byFingerprint = await project(
      MANIFEST(ALL.slice(0, 2), `drift: { ignore: ["${item.fingerprint}"] }`),
    );
    expect((await check(byFingerprint)).code).toBe(ExitCode.Ok);
  });

  it('adopts a repository gradually with a baseline, failing again on new drift', async () => {
    const dir = await project(MANIFEST(ALL.slice(0, 2)));
    expect(await check(dir, { updateBaseline: true })).toEqual({
      code: ExitCode.Ok,
      text: 'Saved 1 known drift item to systemscope.baseline.json. check passes until something new drifts.\n',
    });
    const saved = JSON.parse(await readFile(join(dir, 'systemscope.baseline.json'), 'utf8'));
    expect(saved).toEqual({ version: 1, fingerprints: [expect.stringMatching(/^[0-9a-f]{12}$/)] });
    expect(await check(dir)).toEqual({
      code: ExitCode.Ok,
      text: '✔ The map matches the code: 1 part and 3 routes compared; 1 known in the baseline.\n',
    });
    await writeFile(join(dir, 'systemscope.yaml'), `${MANIFEST(ALL.slice(0, 1))}\n`);
    expect((await check(dir)).code).toBe(ExitCode.Failed);
  });

  it('never writes or reads the baseline through a link, and says what is wrong with it', async () => {
    const dir = await project(MANIFEST(ALL.slice(0, 2)));
    await writeFile(join(dir, 'theirs.txt'), 'keep me');
    await symlink(join(dir, 'theirs.txt'), join(dir, 'systemscope.baseline.json'));
    const written = await check(dir, { updateBaseline: true });
    expect(written.code).toBe(ExitCode.Usage);
    expect(written.text).toContain('is a link');
    const read = await check(dir);
    expect(read.code).toBe(ExitCode.Usage);
    expect(read.text).toContain('is a link');
    expect(await readFile(join(dir, 'theirs.txt'), 'utf8')).toBe('keep me');

    await rm(join(dir, 'systemscope.baseline.json'));
    await writeFile(join(dir, 'systemscope.baseline.json'), '{ not json');
    const broken = await check(dir);
    expect(broken.code).toBe(ExitCode.Usage);
    expect(broken.text).toContain('is not valid JSON');
  });

  it('writes a table and the YAML to add for a pull request comment', async () => {
    const dir = await project(MANIFEST(ALL.slice(0, 2)));
    const { text } = await check(dir, { format: 'markdown' });
    expect(text).toContain('### SystemScope check');
    expect(text).toContain(
      "| ❌ | GET /users/{id} is in api's code but not on the map. | `api/src/users.ts:4` |",
    );
    expect(text).toContain('```yaml\n# under nodes.api.endpoints in systemscope.yaml\nusers.get:');
  });

  it('exits 2 for a manifest with errors, before scanning anything', async () => {
    const dir = await project('version: 1\nname: Shop\nnodes: [oops');
    const { code, text } = await check(dir);
    expect(code).toBe(ExitCode.Usage);
    expect(text).toContain('Fix the problems in the manifest before checking it against the code.');
  });
});

describe('globToRegExp', () => {
  it.each([
    ['api/**', 'api/src/users.ts', true],
    ['**/users.ts', 'api/src/users.ts', true],
    ['**/users.ts', 'users.ts', true],
    ['api/*.ts', 'api/src/users.ts', false],
    ['api/*/users.ts', 'api/src/users.ts', true],
    ['a1b2c3d4e5f6', 'a1b2c3d4e5f6', true],
    ['a1b2*', 'a1b2c3d4e5f6', true],
    ['file?.ts', 'file1.ts', true],
    ['x.ts', 'xxts', false],
  ])('%s matches %s: %s', (glob, path, expected) => {
    expect(globToRegExp(glob).test(path)).toBe(expected);
  });
});
