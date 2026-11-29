import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type DemoCredentials, demoCredentials } from '../demo/mock-api.ts';
import { startDemoServices } from '../demo/services.ts';
import { startDemoTraffic } from '../demo/traffic.ts';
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

/** The file the demo manifest's local environment reads its sign-in secrets from. */
export const DEMO_ENV_FILE = '.env.demo';

/**
 * Copies the demo into a new folder of its own and returns that folder. With credentials, it
 * also writes them to `.env.demo`, where the demo's sign-in profiles read them.
 */
export async function prepareDemo(
  source: string,
  parent: string = tmpdir(),
  credentials?: DemoCredentials,
): Promise<string> {
  const dir = await mkdtemp(join(parent, 'systemscope-demo-'));
  await copyFile(source, join(dir, 'systemscope.yaml'));
  if (credentials) {
    await writeFile(
      join(dir, DEMO_ENV_FILE),
      `# Made by systemscope demo for this run only.\nDEMO_PASSWORD=${credentials.password}\nDEMO_ADMIN_TOKEN=${credentials.adminToken}\n`,
      { mode: 0o600 },
    );
  }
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
  const ours = new Set(['systemscope.yaml', '.systemscope', DEMO_ENV_FILE]);
  const others = entries.filter((name) => !ours.has(name));
  if (copy !== original || others.length > 0) return false;
  await rm(dir, { recursive: true, force: true });
  return true;
}

export interface DemoOptions extends Pick<ServeOptions, 'port' | 'open' | 'otlpListen'> {
  /** Shoppers call the stand-ins now and then, so the map moves on its own. */
  live?: boolean;
}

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
  const credentials = demoCredentials();
  const dir = await prepareDemo(source, tmpdir(), credentials);
  out.write(`\n  ${paint(out, 'dim', `A fresh copy of the demo is in ${dir}`)}\n`);
  out.write(
    `  ${paint(out, 'dim', 'Edit its systemscope.yaml while the map is open and watch the map follow.')}\n`,
  );
  const services = await startDemoServices(credentials);
  for (const problem of services.problems) out.write(`  ${paint(out, 'yellow', problem)}\n`);
  let traffic: { stop(): void } | undefined;
  const { live, ...serve } = options;
  let code: ExitCode;
  try {
    // Demo Shop is made up: there is no code to compare its map with.
    code = await serveCommand(
      dir,
      {
        ...serve,
        cwd: dir,
        drift: false,
        // The stand-ins trace their work for live mode, sending spans to the runner.
        onRunning: ({ port }) => {
          services.tracer.start(`http://127.0.0.1:${port}/v1/traces`);
          if (live && services.ports.api) {
            traffic = startDemoTraffic({
              tracer: services.tracer,
              api: `http://127.0.0.1:${services.ports.api}`,
              credentials,
            });
            out.write(
              `  ${paint(out, 'dim', 'Shoppers are using the demo: watch the map move.')}\n`,
            );
          }
        },
      },
      out,
    );
  } finally {
    traffic?.stop();
    await services.close();
  }
  if (!(await tidyDemo(dir, source))) out.write(`  Your edited copy of the demo stays in ${dir}\n`);
  return code;
}
