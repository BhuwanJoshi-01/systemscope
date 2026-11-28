import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExitCode } from '../exit-codes.ts';
import { type Output, paint } from './output.ts';
import { type ServeOptions, serveCommand } from './serve.ts';

/**
 * The bundled demo manifest. A published package carries it in `dist/demo/` (copied there by
 * the build); from a clone of the repository it is `examples/demo-shop/`.
 */
export function resolveDemoManifest(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates = [
    env.SYSTEMSCOPE_DEMO_MANIFEST,
    fileURLToPath(new URL('./demo/systemscope.yaml', import.meta.url)),
    fileURLToPath(new URL('../../../../examples/demo-shop/systemscope.yaml', import.meta.url)),
  ].filter((file): file is string => Boolean(file));
  return candidates.find((file) => existsSync(file));
}

/** Copies the demo into a new folder of its own and returns that folder. */
export async function prepareDemo(source: string, parent: string = tmpdir()): Promise<string> {
  const dir = await mkdtemp(join(parent, 'systemscope-demo-'));
  await copyFile(source, join(dir, 'systemscope.yaml'));
  return dir;
}

/**
 * Removes a demo copy that was only looked at. A copy whose manifest was edited, or that holds
 * other files, stays where it is. Runtime data (`.systemscope/`) does not count as an edit.
 * Returns true when the folder was removed.
 */
export async function tidyDemo(dir: string, source: string): Promise<boolean> {
  const [copy, original, entries] = await Promise.all([
    readFile(join(dir, 'systemscope.yaml'), 'utf8').catch(() => undefined),
    readFile(source, 'utf8'),
    readdir(dir).catch(() => [] as string[]),
  ]);
  const others = entries.filter((name) => name !== 'systemscope.yaml' && name !== '.systemscope');
  if (copy !== original || others.length > 0) return false;
  await rm(dir, { recursive: true, force: true });
  return true;
}

export type DemoOptions = Pick<ServeOptions, 'port' | 'open'>;

/**
 * `systemscope demo`: opens the map of Demo Shop, a made-up system. It serves a fresh copy in a
 * temporary folder, so you can edit it while the map is open and nothing else is touched.
 */
export async function demoCommand(options: DemoOptions, out: Output): Promise<ExitCode> {
  const source = resolveDemoManifest();
  if (!source) {
    out.write(
      `${paint(out, 'red', '✖')} The demo files are missing from this installation. Reinstall SystemScope, or set SYSTEMSCOPE_DEMO_MANIFEST to a systemscope.yaml.\n`,
    );
    return ExitCode.Internal;
  }
  const dir = await prepareDemo(source);
  out.write(`\n  ${paint(out, 'dim', `A fresh copy of the demo is in ${dir}`)}\n`);
  out.write(
    `  ${paint(out, 'dim', 'Edit its systemscope.yaml while the map is open and watch the map follow.')}\n`,
  );
  const code = await serveCommand(dir, { ...options, cwd: dir }, out);
  if (!(await tidyDemo(dir, source))) out.write(`  Your edited copy of the demo stays in ${dir}\n`);
  return code;
}
