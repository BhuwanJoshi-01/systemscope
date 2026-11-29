import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { type FileSource, resolveJsonPointer, type SecretSource } from '@systemscope/spec';
import type { TotpLedger } from './totp-ledger.ts';
import { parseTotpSecret, TotpSecretError } from './totp-secret.ts';

export type SecretErrorCode =
  | 'untrusted'
  | 'env-missing'
  | 'file-outside'
  | 'file-missing'
  | 'file-too-large'
  | 'file-not-json'
  | 'pointer-missing'
  | 'pointer-not-a-value'
  | 'totp-invalid';

/** A secret that could not be read. Messages name where it should come from, never its value. */
export class SecretError extends Error {
  readonly code: SecretErrorCode;
  constructor(code: SecretErrorCode, message: string) {
    super(message);
    this.name = 'SecretError';
    this.code = code;
  }
}

export interface SecretContext {
  /**
   * The manifest's own folder, as a real path. Secret files are read only inside it, or when
   * your own allowFiles lists them. Never the manifest's `project.root`: that is chosen by the
   * manifest, and could take in any folder at all, such as `/proc/self`.
   */
  fileRoot: string;
  /** Environment variables: the shell's, merged with the environment's dotenv files. */
  env: Readonly<Record<string, string | undefined>>;
  /**
   * Real paths of files, or folders, outside the project that `${file:}` may read. They come
   * only from the user's own config, never from a manifest.
   */
  allowFiles: readonly string[];
  ledger: TotpLedger;
  /** Untrusted workspaces resolve no secrets at all. */
  trusted: boolean;
  /** Called with every value resolved, so it can be hidden from logs, events and the UI. */
  track?: (value: string) => void;
  signal?: AbortSignal;
  /** For `~` in file paths; the current user's home folder by default. */
  homeDir?: string;
}

/** Secret files are small; refusing big ones avoids reading a disk image by mistake. */
export const MAX_SECRET_FILE_BYTES = 1024 * 1024;

const describe = (source: SecretSource): string => {
  switch (source.kind) {
    case 'env':
      return `env:${source.name}`;
    case 'file':
      return `file:${source.path}${source.pointer ? `#${source.pointer}` : ''}`;
    case 'totp':
      return `totp:${describe(source.secret)}`;
  }
};

/** True when `target` is `root` or inside it. */
export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function readEnv(name: string, ctx: SecretContext): string {
  const value = ctx.env[name];
  if (value === undefined || value === '') {
    throw new SecretError(
      'env-missing',
      `The environment variable ${name} is not set. Set it in your shell, or in a dotenv file listed for this environment.`,
    );
  }
  return value;
}

async function readFileSecret(source: FileSource, ctx: SecretContext): Promise<string> {
  const written = source.path;
  const home = ctx.homeDir ?? homedir();
  const expanded = written === '~' || written.startsWith('~/') ? home + written.slice(1) : written;
  let real: string;
  try {
    // Real paths follow every symlink, so a link inside the project cannot point outside it.
    real = await realpath(resolve(ctx.fileRoot, expanded));
  } catch {
    throw new SecretError('file-missing', `The file ${written} does not exist.`);
  }
  const allowed =
    isInside(ctx.fileRoot, real) || ctx.allowFiles.some((entry) => isInside(entry, real));
  if (!allowed) {
    throw new SecretError(
      'file-outside',
      `${written} is outside the manifest's folder, so it is not read. To allow it, add it to "allowFiles" in ~/.config/systemscope/config.json.`,
    );
  }

  let text: string;
  // O_NOFOLLOW refuses the file if it was swapped for a symlink after the check above.
  const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => {
    throw new SecretError('file-missing', `The file ${written} could not be opened.`);
  });
  try {
    const { size } = await handle.stat();
    if (size > MAX_SECRET_FILE_BYTES) {
      throw new SecretError(
        'file-too-large',
        `${written} is larger than 1 MB, which is too big for a secret file.`,
      );
    }
    text = await handle.readFile('utf8');
  } finally {
    await handle.close();
  }

  if (!source.pointer) return text.replace(/\r?\n$/, '');
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new SecretError(
      'file-not-json',
      `${written} is not valid JSON, so #${source.pointer} cannot be read from it.`,
    );
  }
  const found = resolveJsonPointer(document, source.pointer);
  if (!found.found) {
    throw new SecretError('pointer-missing', `${written} has nothing at ${found.missing}.`);
  }
  const { value } = found;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw new SecretError(
    'pointer-not-a-value',
    `${written}#${source.pointer} points at ${value === null ? 'null' : 'a list or an object'}; point at a single value instead.`,
  );
}

async function resolveSource(source: SecretSource, ctx: SecretContext): Promise<string> {
  switch (source.kind) {
    case 'env':
      return readEnv(source.name, ctx);
    case 'file':
      return readFileSecret(source, ctx);
    case 'totp': {
      const raw = await resolveSource(source.secret, ctx);
      ctx.track?.(raw);
      let secret: ReturnType<typeof parseTotpSecret>;
      try {
        secret = parseTotpSecret(raw);
      } catch (error) {
        const reason = error instanceof TotpSecretError ? error.message : 'It could not be read.';
        throw new SecretError('totp-invalid', `${describe(source)}: ${reason}`);
      }
      const options = ctx.signal ? { signal: ctx.signal } : {};
      return (await ctx.ledger.next(describe(source.secret), secret, options)).code;
    }
  }
}

/**
 * Resolves `${env:…}`, `${file:…}` and `${totp:…}` to their values. Only the runner calls
 * this; values go out in requests to the environment's own hosts and nowhere else.
 */
export async function resolveSecret(source: SecretSource, ctx: SecretContext): Promise<string> {
  if (!ctx.trusted) {
    throw new SecretError(
      'untrusted',
      `This workspace is not trusted yet, so ${describe(source)} was not read. Trust it first; SystemScope shows which hosts and files it would use.`,
    );
  }
  const value = await resolveSource(source, ctx);
  ctx.track?.(value);
  return value;
}
