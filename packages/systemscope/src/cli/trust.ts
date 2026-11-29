import { realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Reach } from '@systemscope/spec';
import { configDir } from '../config/user-config.ts';
import { ExitCode } from '../exit-codes.ts';
import { loadManifest } from '../manifest/load.ts';
import { reachOf } from '../trust/reach.ts';
import { TrustStore } from '../trust/store.ts';
import { formatText, type Output, paint } from './output.ts';

export interface TrustOptions {
  /** Trust without asking. */
  yes?: boolean;
  /** Stop trusting the workspace. */
  revoke?: boolean;
  cwd?: string;
  /** SystemScope's settings folder; the user's by default. */
  configDir?: string;
}

/** Everything the workspace may reach, one list per kind, as the trust prompt in the UI shows. */
export function describeReach(reach: Reach): string {
  const lists: [string, string[]][] = [
    ['Addresses it may call', reach.hosts],
    ['Addresses only a placeholder reveals', reach.hiddenAddresses],
    ['Files it may read', reach.files],
    ['Environment variables it may read', reach.envVars],
  ];
  // Every file is read inside this folder, or from your own allowFiles.
  const lines: string[] = ['Project folder, where it reads files:', `  ${reach.projectRoot}`, ''];
  for (const [title, items] of lists) {
    if (items.length === 0) continue;
    lines.push(`${title}:`, ...items.map((item) => `  ${item}`), '');
  }
  return lines.join('\n');
}

/**
 * `systemscope trust [path]`: shows what a workspace may reach and trusts it, so calls and
 * tests may run. Trust is kept in your settings folder, never in the repository.
 */
export async function trustCommand(
  path: string | undefined,
  options: TrustOptions,
  out: Output,
  ask?: (question: string) => Promise<boolean>,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const loaded = await loadManifest(resolve(cwd, path ?? '.'));
  if (!loaded.manifest) {
    out.write(formatText(loaded.diagnostics, out, cwd));
    out.write('Fix the problems in the manifest before trusting it.\n');
    return ExitCode.Usage;
  }
  const name = relative(cwd, loaded.path) || loaded.path;
  const store = new TrustStore(join(options.configDir ?? configDir(), 'trust.json'));
  if (options.revoke) {
    const removed = await store.revoke(loaded.path);
    out.write(removed ? `${name} is no longer trusted.\n` : `${name} was not trusted.\n`);
    return ExitCode.Ok;
  }

  const reach = reachOf(
    loaded.manifest,
    await realpath(loaded.projectRoot).catch(() => loaded.projectRoot),
  );
  if (await store.isTrusted(loaded.path, reach)) {
    out.write(`${paint(out, 'green', '✔')} ${name} is already trusted.\n`);
    return ExitCode.Ok;
  }
  out.write(`Once trusted, ${name} may reach:\n\n${describeReach(reach)}\n`);
  const yes = options.yes === true || (ask ? await ask('Trust it? [y/N] ') : false);
  if (!yes) {
    out.write('Not trusted. Run it again with --yes to trust it.\n');
    return ExitCode.Blocked;
  }
  await store.trust(loaded.path, reach);
  out.write(
    `${paint(out, 'green', '✔')} Trusted. Calls and tests may now use what is listed above.\n`,
  );
  return ExitCode.Ok;
}
