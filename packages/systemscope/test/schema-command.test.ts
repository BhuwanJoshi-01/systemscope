import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEMA_URL } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import type { Output } from '../src/cli/output.ts';
import { schemaCommand } from '../src/cli/schema.ts';
import { ExitCode } from '../src/exit-codes.ts';

const capture = (): Output & { text: () => string } => {
  let buffer = '';
  return { write: (t) => (buffer += t), color: false, text: () => buffer };
};

describe('schemaCommand', () => {
  it('prints the manifest schema', async () => {
    const out = capture();
    expect(await schemaCommand({}, out)).toBe(ExitCode.Ok);
    const schema = JSON.parse(out.text());
    expect(schema.$id).toBe(SCHEMA_URL);
    expect(schema.$ref).toBe('#/$defs/Manifest');
  });

  it('prints the fragment schema', async () => {
    const out = capture();
    await schemaCommand({ fragment: true }, out);
    expect(JSON.parse(out.text()).$ref).toBe('#/$defs/ManifestFragment');
  });

  it('writes the schema to a file and explains the modeline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ss-schema-'));
    const out = capture();
    await schemaCommand({ out: 'systemscope.schema.json', cwd: dir }, out);
    expect(
      JSON.parse(readFileSync(join(dir, 'systemscope.schema.json'), 'utf8')).$defs.Node,
    ).toBeDefined();
    expect(out.text()).toContain('# yaml-language-server: $schema=systemscope.schema.json');
  });
});
