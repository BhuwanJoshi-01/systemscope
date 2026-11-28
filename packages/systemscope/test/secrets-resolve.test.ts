import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretSource } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { base32Encode } from '../src/secrets/base32.ts';
import {
  isInside,
  resolveSecret,
  type SecretContext,
  SecretError,
} from '../src/secrets/resolve.ts';
import { totp } from '../src/secrets/totp.ts';
import { type Clock, TotpLedger } from '../src/secrets/totp-ledger.ts';

let base: string;
let project: string;
let outside: string;
const SEED = new TextEncoder().encode('12345678901234567890');

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'ss-secrets-')));
  project = join(base, 'project');
  outside = join(base, 'outside');
  await mkdir(join(project, 'secrets'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(project, 'secrets', 'token.txt'), 'tok-123\n');
  await writeFile(
    join(project, 'secrets', 'admin.json'),
    JSON.stringify({ email: 'admin@example.com', pin: 1234, nested: { a: 1 }, none: null }),
  );
  await writeFile(join(project, 'secrets', 'broken.json'), '{ not json');
  await writeFile(join(project, 'secrets', 'big.txt'), 'x'.repeat(1024 * 1024 + 1));
  await writeFile(join(outside, 'id_rsa'), 'PRIVATE KEY');
  await writeFile(join(outside, 'allowed.json'), JSON.stringify({ password: 'from-home' }));
  // A link inside the project that points outside it.
  await symlink(join(outside, 'id_rsa'), join(project, 'secrets', 'sneaky.txt'));
});
afterAll(() => rm(base, { recursive: true, force: true }));

function clockAt(start: number): Clock {
  let now = start;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  };
}

function context(overrides: Partial<SecretContext> = {}): SecretContext & { tracked: string[] } {
  const tracked: string[] = [];
  return {
    projectRoot: project,
    env: { API_TOKEN: 'env-token', EMPTY: '', TOTP_SEED: base32Encode(SEED) },
    allowFiles: [],
    ledger: new TotpLedger(clockAt(1_000)),
    trusted: true,
    homeDir: outside,
    track: (value) => tracked.push(value),
    tracked,
    ...overrides,
  };
}

const env = (name: string): SecretSource => ({ kind: 'env', name });
const file = (path: string, pointer?: string): SecretSource =>
  pointer ? { kind: 'file', path, pointer } : { kind: 'file', path };

async function failure(source: SecretSource, ctx = context()): Promise<SecretError> {
  try {
    await resolveSecret(source, ctx);
  } catch (error) {
    if (error instanceof SecretError) return error;
    throw error;
  }
  throw new Error('expected the secret to be refused');
}

describe('resolveSecret: environment variables', () => {
  it('reads a variable and tracks its value', async () => {
    const ctx = context();
    expect(await resolveSecret(env('API_TOKEN'), ctx)).toBe('env-token');
    expect(ctx.tracked).toEqual(['env-token']);
  });

  it('treats missing and empty variables as not set', async () => {
    for (const name of ['NOPE', 'EMPTY']) {
      const error = await failure(env(name));
      expect(error.code).toBe('env-missing');
      expect(error.message).toContain(`The environment variable ${name} is not set`);
    }
  });
});

describe('resolveSecret: files', () => {
  it('reads a whole file without its trailing newline', async () => {
    expect(await resolveSecret(file('secrets/token.txt'), context())).toBe('tok-123');
  });

  it('reads one value of a JSON file', async () => {
    expect(await resolveSecret(file('secrets/admin.json', '/email'), context())).toBe(
      'admin@example.com',
    );
    expect(await resolveSecret(file('secrets/admin.json', '/pin'), context())).toBe('1234');
  });

  it.each([
    [file('secrets/admin.json', '/password'), 'pointer-missing', 'has nothing at /password'],
    [file('secrets/admin.json', '/nested'), 'pointer-not-a-value', 'a list or an object'],
    [file('secrets/admin.json', '/none'), 'pointer-not-a-value', 'points at null'],
    [file('secrets/broken.json', '/a'), 'file-not-json', 'is not valid JSON'],
    [file('secrets/nope.txt'), 'file-missing', 'does not exist'],
    [file('secrets/big.txt'), 'file-too-large', 'larger than 1 MB'],
  ])('refuses %j (%s)', async (source, code, message) => {
    const error = await failure(source);
    expect(error.code).toBe(code);
    expect(error.message).toContain(message);
  });
});

describe('resolveSecret: the project folder is a boundary', () => {
  it.each([
    ['a path that climbs out', '../outside/id_rsa'],
    ['an absolute path', '__OUTSIDE__/id_rsa'],
    ['the home folder', '~/id_rsa'],
    ['a symlink inside the project that points outside', 'secrets/sneaky.txt'],
  ])('refuses %s', async (_name, path) => {
    const error = await failure(file(path.replace('__OUTSIDE__', outside)));
    expect(error.code).toBe('file-outside');
    expect(error.message).toContain('allowFiles');
    expect(error.message).not.toContain('PRIVATE KEY');
  });

  it('reads outside files only when the user allows them', async () => {
    const ctx = context({ allowFiles: [join(outside, 'allowed.json')] });
    expect(await resolveSecret(file('~/allowed.json', '/password'), ctx)).toBe('from-home');
    expect((await failure(file('~/id_rsa'), ctx)).code).toBe('file-outside');
    // A folder in allowFiles allows the files inside it.
    const folder = context({ allowFiles: [outside] });
    expect(await resolveSecret(file('~/id_rsa'), folder)).toBe('PRIVATE KEY');
  });
});

describe('resolveSecret: TOTP', () => {
  it('makes a code from a base32 secret and tracks both', async () => {
    const ctx = context();
    const code = await resolveSecret(
      { kind: 'totp', secret: { kind: 'env', name: 'TOTP_SEED' } },
      ctx,
    );
    expect(code).toBe(totp(SEED, 1_000));
    expect(ctx.tracked).toEqual([base32Encode(SEED), code]);
  });

  it('never hands out the same code twice', async () => {
    const ctx = context();
    const source: SecretSource = { kind: 'totp', secret: { kind: 'env', name: 'TOTP_SEED' } };
    const first = await resolveSecret(source, ctx);
    const second = await resolveSecret(source, ctx);
    expect(second).not.toBe(first);
  });

  it('explains an unreadable TOTP secret without quoting it', async () => {
    const ctx = context({ env: { BAD: 'not-base32-1!' } });
    const error = await failure({ kind: 'totp', secret: { kind: 'env', name: 'BAD' } }, ctx);
    expect(error.code).toBe('totp-invalid');
    expect(error.message).toContain('totp:env:BAD');
    expect(error.message).not.toContain('not-base32');
  });
});

describe('resolveSecret: trust', () => {
  it('reads nothing in an untrusted workspace', async () => {
    const ctx = context({ trusted: false });
    for (const source of [env('API_TOKEN'), file('secrets/token.txt')]) {
      const error = await failure(source, ctx);
      expect(error.code).toBe('untrusted');
    }
    expect(ctx.tracked).toEqual([]);
  });
});

describe('isInside', () => {
  it('compares whole path segments', () => {
    expect(isInside('/a/project', '/a/project')).toBe(true);
    expect(isInside('/a/project', '/a/project/x/y')).toBe(true);
    expect(isInside('/a/project', '/a/project-other/x')).toBe(false);
    expect(isInside('/a/project', '/a')).toBe(false);
    expect(isInside('/a/project', '/a/project/..file')).toBe(true);
  });
});
