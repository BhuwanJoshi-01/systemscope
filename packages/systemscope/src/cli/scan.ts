import { stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { techName } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { scanProject } from '../scan/scan.ts';
import { displayPath, type Output, paint } from './output.ts';

export interface ScanCommandOptions {
  json?: boolean;
  /** Also write the JSON here. */
  out?: string;
  cwd?: string;
}

const number = (n: number) => n.toLocaleString('en-US');
/** Routes listed in the plain report; --json has them all. */
const ROUTES_SHOWN = 40;

/** `systemscope scan [path]`: looks through a project and reports what it is made of. */
export async function scanCommand(
  path: string | undefined,
  options: ScanCommandOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const root = resolve(cwd, path ?? '.');
  if (!(await stat(root).catch(() => undefined))?.isDirectory()) {
    out.write(`${displayPath(cwd, root)} is not a folder.\n`);
    return ExitCode.Usage;
  }
  const result = await scanProject(root);
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (options.out) await writeFile(resolve(cwd, options.out), json);
  if (options.json) {
    out.write(json);
    return ExitCode.Ok;
  }

  const { files } = result;
  out.write(
    `Scanned ${basename(root)}: ${number(files.listed)} files listed by ${result.source === 'git' ? 'git' : 'walking the folder'}, ${number(files.read)} read.\n`,
  );
  const skips = [
    [files.skipped.vendored, 'in dependency folders'],
    [files.skipped.generated, 'generated'],
    [files.skipped.binary, 'binary'],
    [files.skipped.tooLarge, 'too large'],
    [files.skipped.symlink, 'links, never followed'],
  ] as const;
  const said = skips.filter(([n]) => n > 0).map(([n, why]) => `${number(n)} ${why}`);
  if (said.length > 0) out.write(paint(out, 'dim', `Left unread: ${said.join(', ')}.\n`));
  if (result.languages.length > 0) {
    out.write('\n');
    const width = Math.max(...result.languages.map((l) => l.name.length));
    for (const language of result.languages) {
      const share = `${(language.share * 100).toFixed(1)}%`.padStart(6);
      out.write(
        `  ${language.name.padEnd(width)}  ${share}  ${number(language.lines).padStart(9)} lines  ${number(language.files).padStart(6)} files\n`,
      );
    }
  } else {
    out.write('No code in a language SystemScope knows was found.\n');
  }
  if (result.tech.length > 0) {
    out.write('\nBuilt with:\n');
    const width = Math.max(...result.tech.map((t) => techName(t.id).length));
    for (const t of result.tech) {
      // A version belongs to its package: `pg 8.13.0` is the client, not PostgreSQL itself.
      const packages = t.packages
        .map((p) => (p.versions.length ? `${p.name} ${p.versions.join(', ')}` : p.name))
        .join('; ');
      out.write(
        `  ${techName(t.id).padEnd(width)}  ${packages}  ${paint(out, 'dim', t.where.join(', '))}\n`,
      );
    }
  }
  if (result.runtimes.length > 0) {
    out.write('\nRuntimes:\n');
    for (const r of result.runtimes) {
      out.write(`  ${r.id} ${r.versions.join(', ')}  ${paint(out, 'dim', r.where.join(', '))}\n`);
    }
  }
  if (result.routes.length > 0) {
    const inferred = result.routes.filter((r) => r.confidence === 'inferred').length;
    out.write(
      `\nRoutes: ${number(result.routes.length)}${inferred ? `, ${number(inferred)} inferred` : ''}\n`,
    );
    const shown = result.routes.slice(0, ROUTES_SHOWN);
    const width = Math.max(...shown.map((r) => r.path.length));
    for (const route of shown) {
      const mark = route.confidence === 'inferred' ? paint(out, 'yellow', ' ?') : '';
      out.write(
        `  ${route.method.padEnd(7)} ${route.path.padEnd(width)}  ${paint(out, 'dim', route.evidence)}${mark}\n`,
      );
    }
    if (result.routes.length > shown.length) {
      out.write(
        `  …and ${number(result.routes.length - shown.length)} more; --json lists them all.\n`,
      );
    }
    if (inferred) {
      out.write(
        paint(
          out,
          'dim',
          '  ? inferred: the scan could not follow every mount; --json says why.\n',
        ),
      );
    }
  }
  if (result.calls.length > 0) {
    const inferred = result.calls.filter((c) => c.confidence === 'inferred').length;
    out.write(
      `\nCalls to APIs: ${number(result.calls.length)}${inferred ? `, ${number(inferred)} inferred` : ''}\n`,
    );
    const shown = result.calls.slice(0, ROUTES_SHOWN);
    const width = Math.max(...shown.map((c) => c.path.length));
    for (const call of shown) {
      const mark = call.confidence === 'inferred' ? paint(out, 'yellow', ' ?') : '';
      const base = call.base ? `${call.base} ` : '';
      out.write(
        `  ${call.method.padEnd(7)} ${call.path.padEnd(width)}  ${paint(out, 'dim', `${base}${call.client} ${call.evidence}`)}${mark}\n`,
      );
    }
    if (result.calls.length > shown.length) {
      out.write(
        `  …and ${number(result.calls.length - shown.length)} more; --json lists them all.\n`,
      );
    }
    if (inferred) {
      out.write(paint(out, 'dim', '  ? inferred: a client or part of a path is a guess.\n'));
    }
  }
  if (options.out) out.write(`\nSaved to ${displayPath(cwd, resolve(cwd, options.out))}\n`);
  return ExitCode.Ok;
}
