import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnostic } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { formatGithub, formatText, type Output, summarize } from '../src/cli/output.ts';
import { validateCommand } from '../src/cli/validate.ts';
import { ExitCode } from '../src/exit-codes.ts';

function capture(): Output & { text: () => string } {
  let buffer = '';
  return { write: (t) => (buffer += t), color: false, text: () => buffer };
}

function project(yaml: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-validate-'));
  writeFileSync(join(dir, 'systemscope.yaml'), yaml);
  return dir;
}

const good =
  'version: 1\nname: shop\nnodes:\n  web: { kind: frontend, uses: [{ to: api, protocol: http }] }\n  api: { kind: service }\n';

describe('validateCommand', () => {
  it('prints a summary and exits 0 for a valid manifest', async () => {
    const dir = project(good);
    const out = capture();
    expect(await validateCommand(undefined, { cwd: dir }, out)).toBe(ExitCode.Ok);
    expect(out.text()).toBe(
      '✔ systemscope.yaml is valid: 2 nodes, 1 edges, 0 endpoints, 0 flows, 0 tests.\n',
    );
  });

  it('prints problems with positions and hints, and exits 2', async () => {
    const dir = project(good.replace('to: api', 'to: apii'));
    const out = capture();
    expect(await validateCommand(dir, { cwd: dir }, out)).toBe(ExitCode.Usage);
    expect(out.text()).toContain(
      'systemscope.yaml:4:39  error   SS200  Edge target "apii" is not a node',
    );
    expect(out.text()).toContain('hint: Did you mean "api"?');
    expect(out.text()).toContain('✖ systemscope.yaml: 1 error, 0 warnings');
  });

  it('exits 1 for warnings only with --strict', async () => {
    const dir = project(
      'version: 1\nname: shop\nnodes:\n  api: { kind: service, uses: [{ to: api, protocol: http }] }\n',
    );
    expect(await validateCommand(dir, { cwd: dir }, capture())).toBe(ExitCode.Ok);
    expect(await validateCommand(dir, { cwd: dir, strict: true }, capture())).toBe(ExitCode.Failed);
  });

  it('prints machine-readable JSON', async () => {
    const dir = project(good.replace('kind: service', 'kind: servce'));
    const out = capture();
    await validateCommand(dir, { cwd: dir, json: true }, out);
    const report = JSON.parse(out.text());
    expect(report.ok).toBe(false);
    expect(report.diagnostics[0]).toMatchObject({ code: 'SS102', line: 5 });
  });
});

describe('formatters', () => {
  const d = {
    ...diagnostic('SS101', ['nodes', 'api', 'lable'], 'Unknown key "lable".', {
      hint: 'Did you mean "label"?',
    }),
    file: '/p/api.yaml',
    line: 4,
    column: 5,
  };

  it('formats GitHub annotations with escaped properties', () => {
    expect(formatGithub([d], '/p')).toBe(
      '::error file=api.yaml,line=4,col=5,title=SS101::Unknown key "lable". Did you mean "label"?\n',
    );
  });

  it('aligns text output', () => {
    expect(formatText([d], { write: () => {}, color: false }, '/p')).toBe(
      'api.yaml:4:5  error   SS101  Unknown key "lable".\n                             hint: Did you mean "label"?\n',
    );
  });

  it('summarizes counts with plurals', () => {
    expect(summarize([d])).toBe('1 error, 0 warnings');
  });
});
