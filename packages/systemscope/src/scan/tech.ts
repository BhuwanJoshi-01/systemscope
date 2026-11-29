import { posix } from 'node:path';
import type { ScanRuntime, ScanTech } from '@systemscope/spec';
import type { Detector, ScannedFile } from './scan.ts';
import { GO, IMAGES, NPM, PYPI, TOOLS } from './tech-map.ts';

/** A version as written, when it is one: `^4.21.2` gives 4.21.2, `workspace:*` gives nothing. */
export function cleanVersion(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const text = raw.trim();
  const exact = /^[\^~=v]*\s*(\d+(?:\.\d+){0,3}(?:[-+][\w.]+)?)$/.exec(text);
  if (exact) return exact[1];
  // A range keeps its operators: >=5, <3.
  return /^[<>=!~^]+\s*\d/.test(text) ? text.replace(/\s+/g, '') : undefined;
}

const DEPENDENCY_FILES = new Set([
  'package.json',
  'pyproject.toml',
  'Pipfile',
  'go.mod',
  '.nvmrc',
  '.node-version',
  '.python-version',
  '.tool-versions',
]);

const isRequirements = (name: string) => /^requirements([-_.][\w-]+)?\.txt$/i.test(name);
const isDockerfile = (name: string) =>
  /^(Dockerfile|Containerfile)(\..+)?$|\.(Dockerfile|dockerfile)$/.test(name);

/**
 * Reads dependency and version files (package.json, requirements, pyproject.toml, go.mod,
 * .nvmrc, .tool-versions, Dockerfiles) for the frameworks, datastores, queues and services a
 * project uses, and the runtimes it asks for.
 */
export class TechDetector implements Detector {
  /** By catalog id: each package that named it, with its versions, and the files. */
  readonly #tech = new Map<string, { packages: Map<string, Set<string>>; where: Set<string> }>();
  readonly #runtimes = new Map<string, { versions: Set<string>; where: Set<string> }>();

  wants(path: string): boolean {
    const name = posix.basename(path);
    return DEPENDENCY_FILES.has(name) || isRequirements(name) || isDockerfile(name);
  }

  file({ path, text }: ScannedFile): void {
    const name = posix.basename(path);
    if (name === 'package.json') this.#packageJson(path, text);
    else if (isRequirements(name) || name === 'Pipfile') this.#requirements(path, text);
    else if (name === 'pyproject.toml') this.#pyproject(path, text);
    else if (name === 'go.mod') this.#goMod(path, text);
    else if (name === '.nvmrc' || name === '.node-version') this.#runtime('node', text, path);
    else if (name === '.python-version') this.#runtime('python', text, path);
    else if (name === '.tool-versions') this.#toolVersions(path, text);
    else if (isDockerfile(name)) this.#dockerfile(path, text);
  }

  tech(): ScanTech[] {
    return [...this.#tech.entries()]
      .map(([id, t]) => ({
        id,
        packages: [...t.packages.entries()]
          .map(([name, versions]) => ({ name, versions: [...versions].sort() }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        where: [...t.where].sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  runtimes(): ScanRuntime[] {
    return [...this.#runtimes.entries()]
      .map(([id, r]) => ({ id, versions: [...r.versions].sort(), where: [...r.where].sort() }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  #found(id: string, pkg: string, version: string | undefined, where: string): void {
    const entry = this.#tech.get(id) ?? {
      packages: new Map<string, Set<string>>(),
      where: new Set<string>(),
    };
    const versions = entry.packages.get(pkg) ?? new Set<string>();
    if (version) versions.add(version);
    entry.packages.set(pkg, versions);
    entry.where.add(where);
    this.#tech.set(id, entry);
  }

  #runtime(id: string, raw: string, where: string): void {
    const version = raw
      .trim()
      .split(/\s+/)[0]
      ?.replace(/^v(?=\d)/, '');
    const entry = this.#runtimes.get(id) ?? { versions: new Set(), where: new Set() };
    if (version) entry.versions.add(version);
    entry.where.add(where);
    this.#runtimes.set(id, entry);
  }

  #packageJson(path: string, text: string): void {
    let json: {
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
      peerDependencies?: Record<string, unknown>;
      engines?: Record<string, unknown>;
    };
    try {
      json = JSON.parse(text);
    } catch {
      return;
    }
    if (json === null || typeof json !== 'object') return;
    for (const group of [json.dependencies, json.devDependencies, json.peerDependencies]) {
      if (!group || typeof group !== 'object') continue;
      for (const [pkg, range] of Object.entries(group)) {
        const scope = pkg.startsWith('@') ? `${pkg.slice(0, pkg.indexOf('/') + 1)}` : undefined;
        const id = NPM[pkg] ?? (scope ? NPM[scope] : undefined);
        if (id)
          this.#found(id, pkg, typeof range === 'string' ? cleanVersion(range) : undefined, path);
      }
    }
    const node = json.engines?.node;
    if (typeof node === 'string') this.#runtime('node', node.replace(/\s+/g, ''), path);
  }

  #python(pkg: string, spec: string, path: string): void {
    const name = pkg.toLowerCase().replace(/[_.]/g, '-');
    const id = PYPI[name];
    if (!id) return;
    const exact = /^==\s*([\w.+-]+)$/.exec(spec.trim());
    this.#found(id, name, exact ? exact[1] : cleanVersion(spec.replace(/,.*$/, '')), path);
  }

  /** `fastapi==0.110.0`, `celery[redis]>=5`, comments and options left out. */
  #requirements(path: string, text: string): void {
    for (const raw of text.split('\n')) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line || line.startsWith('-')) continue;
      const match = /^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*([<>=!~^].*)?$/.exec(line);
      if (match?.[1]) this.#python(match[1], match[2] ?? '', path);
    }
  }

  /** PEP 621 `dependencies = [...]` and Poetry's `[tool.poetry.dependencies]`. */
  #pyproject(path: string, text: string): void {
    const list = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(text)?.[1] ?? '';
    for (const item of list.matchAll(/["']([^"']+)["']/g)) {
      const match = /^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*([<>=!~^].*)?$/.exec(
        item[1]?.trim() ?? '',
      );
      if (match?.[1]) this.#python(match[1], match[2] ?? '', path);
    }
    const poetry =
      /^\[tool\.poetry\.(?:group\.\w+\.)?dependencies\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(
        text,
      )?.[1] ?? '';
    for (const line of poetry.split('\n')) {
      const match =
        /^\s*([A-Za-z0-9][\w.-]*)\s*=\s*(?:"([^"]*)"|\{[^}]*version\s*=\s*"([^"]*)")/.exec(line);
      if (!match?.[1] || match[1].toLowerCase() === 'python') continue;
      this.#python(match[1], (match[2] ?? match[3] ?? '').replace(/^\^/, '>='), path);
    }
    const python = /^\s*requires-python\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
    if (python) this.#runtime('python', python.replace(/\s+/g, ''), path);
  }

  /** `require github.com/gin-gonic/gin v1.10.0`, alone or in a block, and the `go` line. */
  #goMod(path: string, text: string): void {
    const go = /^go\s+(\d+(?:\.\d+)*)\s*$/m.exec(text)?.[1];
    if (go) this.#runtime('go', go, path);
    for (const match of text.matchAll(
      /^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/[^\s]+)\s+v([\w.+-]+)(.*)$/gm,
    )) {
      // An indirect requirement is a dependency of a dependency, not something this module uses.
      if (/\/\/\s*indirect/.test(match[3] ?? '')) continue;
      const module = match[1]?.replace(/\/v\d+$/, '') ?? '';
      const id = GO[module];
      if (id) this.#found(id, match[1] ?? module, match[2], path);
    }
  }

  /** asdf and mise: `nodejs 20.11.0`. */
  #toolVersions(path: string, text: string): void {
    for (const line of text.split('\n')) {
      const [tool, version] = line.replace(/#.*$/, '').trim().split(/\s+/);
      const id = tool ? TOOLS[tool] : undefined;
      if (id && version) this.#runtime(id, version, path);
    }
  }

  /** `FROM node:20-alpine AS build`: the runtime and the version in the tag. */
  #dockerfile(path: string, text: string): void {
    for (const match of text.matchAll(
      /^\s*FROM\s+(?:--platform=\S+\s+)?([^\s:@]+)(?::([^\s@]+))?/gim,
    )) {
      const image = (match[1] ?? '')
        .replace(/^docker\.io\/(library\/)?/, '')
        .replace(/^library\//, '');
      const id = IMAGES[image];
      if (!id) continue;
      const tag = match[2] ?? '';
      const version = /^\d+(?:\.\d+)*/.exec(tag)?.[0];
      this.#runtime(id, version ?? (tag || 'latest'), path);
    }
  }
}
