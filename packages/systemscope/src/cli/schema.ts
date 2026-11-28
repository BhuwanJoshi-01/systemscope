import { writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fragmentJsonSchema, manifestJsonSchema } from '@systemscope/spec';
import { ExitCode } from '../exit-codes.ts';
import { type Output, paint } from './output.ts';

export interface SchemaOptions {
  out?: string;
  fragment?: boolean;
  cwd?: string;
}

/** `systemscope schema`: prints or writes the manifest JSON Schema. */
export async function schemaCommand(options: SchemaOptions, out: Output): Promise<ExitCode> {
  const schema = options.fragment ? fragmentJsonSchema() : manifestJsonSchema();
  const text = `${JSON.stringify(schema, null, 2)}\n`;
  if (!options.out) {
    out.write(text);
    return ExitCode.Ok;
  }
  const cwd = options.cwd ?? process.cwd();
  const path = resolve(cwd, options.out);
  await writeFile(path, text);
  const shown = relative(cwd, path) || path;
  out.write(`${paint(out, 'green', '✔')} Wrote ${shown}.\n`);
  out.write(`  Point your manifest at it with:  # yaml-language-server: $schema=${shown}\n`);
  return ExitCode.Ok;
}
