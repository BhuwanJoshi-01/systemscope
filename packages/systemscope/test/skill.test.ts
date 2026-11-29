import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { resolveSkillDir, skillInstallCommand } from '../src/cli/skill.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { loadManifest } from '../src/manifest/load.ts';

const SKILL = resolveSkillDir() ?? '';
const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function skillText() {
  const text = await readFile(join(SKILL, 'SKILL.md'), 'utf8');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error('SKILL.md has no frontmatter');
  return { frontmatter: parse(match[1] ?? '') as Record<string, unknown>, body: match[2] ?? '' };
}

describe('the agent skill', () => {
  it('follows the Agent Skills rules for its frontmatter', async () => {
    const { frontmatter } = await skillText();
    expect(frontmatter.name).toBe(basename(SKILL));
    expect(frontmatter.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(String(frontmatter.name).length).toBeLessThanOrEqual(64);
    const description = String(frontmatter.description);
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).not.toMatch(/[<>]/);
    expect(frontmatter.license).toBe('Apache-2.0');
    expect(String(frontmatter.compatibility).length).toBeLessThanOrEqual(500);
    const metadata = frontmatter.metadata as Record<string, unknown>;
    expect(Object.values(metadata).every((value) => typeof value === 'string')).toBe(true);
  });

  it('keeps its instructions short enough to load whole', async () => {
    const { body } = await skillText();
    expect(body.split('\n').length).toBeLessThan(500);
  });

  it('links only to files that exist', async () => {
    const files = [
      join(SKILL, 'SKILL.md'),
      ...(await readdir(join(SKILL, 'references'))).map((f) => join(SKILL, 'references', f)),
    ];
    const broken: string[] = [];
    for (const file of files.filter((f) => f.endsWith('.md'))) {
      const text = await readFile(file, 'utf8');
      for (const [, target] of text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        if (!target || /^[a-z]+:/i.test(target)) continue;
        if (!existsSync(resolve(dirname(file), target)))
          broken.push(`${basename(file)} -> ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('has a cheat sheet and examples that validate', async () => {
    const { body } = await skillText();
    const sheet = /## The manifest in 30 lines\n\n```yaml\n([\s\S]*?)```/.exec(body)?.[1];
    expect(sheet).toBeDefined();
    expect((sheet ?? '').trimEnd().split('\n').length).toBeLessThanOrEqual(30);
    const dir = await mkdtemp(join(tmpdir(), 'ss-skill-'));
    made.push(dir);
    await writeFile(join(dir, 'systemscope.yaml'), sheet ?? '');
    const manifests = [
      join(dir, 'systemscope.yaml'),
      ...(await readdir(join(SKILL, 'examples'))).map((f) => join(SKILL, 'examples', f)),
    ];
    for (const manifest of manifests) {
      const loaded = await loadManifest(manifest);
      expect({
        manifest: basename(manifest),
        errors: loaded.diagnostics.filter((d) => d.severity === 'error'),
      }).toEqual({
        manifest: basename(manifest),
        errors: [],
      });
    }
  });
});

describe('systemscope skill install', () => {
  const output = () => {
    const out = {
      text: '',
      color: false,
      write(t: string) {
        out.text += t;
      },
    };
    return out;
  };

  it("copies the skill into the project's .claude/skills, and replaces it only when asked", async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'ss-skill-install-'));
    made.push(cwd);
    const first = output();
    expect(await skillInstallCommand({ cwd }, first)).toBe(ExitCode.Ok);
    expect(first.text).toContain('Installed the SystemScope skill in .claude/skills/systemscope.');
    const target = join(cwd, '.claude', 'skills', 'systemscope');
    expect(existsSync(join(target, 'SKILL.md'))).toBe(true);
    expect(existsSync(join(target, 'references', 'manifest.md'))).toBe(true);
    expect(existsSync(join(target, 'examples', 'fullstack.yaml'))).toBe(true);

    const again = output();
    expect(await skillInstallCommand({ cwd }, again)).toBe(ExitCode.Usage);
    expect(again.text).toContain('already exists. Use --force to replace it with this version.');
    expect(await skillInstallCommand({ cwd, force: true }, output())).toBe(ExitCode.Ok);
  });

  it("installs for the user, or into another agent's folder", async () => {
    const home = await mkdtemp(join(tmpdir(), 'ss-skill-home-'));
    made.push(home);
    expect(await skillInstallCommand({ scope: 'user', home, cwd: home }, output())).toBe(
      ExitCode.Ok,
    );
    expect(existsSync(join(home, '.claude', 'skills', 'systemscope', 'SKILL.md'))).toBe(true);
    expect(await skillInstallCommand({ dir: 'agents/skills', cwd: home }, output())).toBe(
      ExitCode.Ok,
    );
    expect(existsSync(join(home, 'agents', 'skills', 'systemscope', 'SKILL.md'))).toBe(true);
  });
});

describe('installing into a project with links', () => {
  const output = () => {
    const out = {
      text: '',
      color: false,
      write(t: string) {
        out.text += t;
      },
    };
    return out;
  };

  it('refuses a .claude or .claude/skills that is a link, and touches nothing it leads to', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-skill-links-'));
    // Your own folder named like the skill, which --force would otherwise delete.
    await mkdir(join(dir, 'home', 'systemscope'), { recursive: true });
    await writeFile(join(dir, 'home', 'systemscope', 'precious.txt'), 'keep me');
    const repo = join(dir, 'repo');
    await mkdir(join(repo, '.claude'), { recursive: true });
    await symlink(join(dir, 'home'), join(repo, '.claude', 'skills'));
    for (const force of [false, true]) {
      const out = output();
      expect(await skillInstallCommand({ cwd: repo, force }, out)).toBe(ExitCode.Usage);
      expect(out.text).toContain('is a link');
    }
    expect(await readFile(join(dir, 'home', 'systemscope', 'precious.txt'), 'utf8')).toBe(
      'keep me',
    );
    expect(await readdir(join(dir, 'home', 'systemscope'))).toEqual(['precious.txt']);

    // The same for .claude itself.
    const other = join(dir, 'other');
    await mkdir(other);
    await symlink(join(dir, 'home'), join(other, '.claude'));
    expect(await skillInstallCommand({ cwd: other, force: true }, output())).toBe(ExitCode.Usage);
    expect(await readdir(join(dir, 'home'))).toEqual(['systemscope']);
    await rm(dir, { recursive: true, force: true });
  });
});
