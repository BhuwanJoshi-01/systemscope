import { posix } from 'node:path';
import type { ScanModule, ScanRuntime, ScanTech } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Detector, ScannedFile } from './scan.ts';
import {
  CARGO,
  COMPOSER,
  GEMS,
  GO,
  IMAGES,
  MAVEN,
  MIX,
  NPM,
  NUGET,
  PUB,
  PYPI,
  TOOLS,
} from './tech-map.ts';

/** A version as written, when it is one: `^4.21.2` gives 4.21.2, `workspace:*` gives nothing. */
export function cleanVersion(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const text = raw.trim();
  const exact = /^[\^~=v]*\s*(\d+(?:\.\d+){0,3}(?:[-+][\w.]+)?)$/.exec(text);
  if (exact) return exact[1];
  // A range keeps its operators: >=5, <3.
  return /^[<>=!~^]+\s*\d/.test(text) ? text.replace(/\s+/g, '') : undefined;
}

/**
 * The strings in the TOML array whose `[` is at `open`, read to its matching `]`: brackets
 * inside strings (`"fastapi[standard]"`) and comments do not end it.
 */
function tomlStrings(text: string, open: number): string[] {
  const strings: string[] = [];
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") {
      // Basic strings ("…") have escapes; literal strings ('…') do not.
      let value = '';
      let j = i + 1;
      while (j < text.length && text.charAt(j) !== char && text.charAt(j) !== '\n') {
        const escaped = char === '"' && text.charAt(j) === '\\';
        value += text.charAt(escaped ? j + 1 : j);
        j += escaped ? 2 : 1;
      }
      strings.push(value);
      i = j;
    } else if (char === '#') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
    } else if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return strings;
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
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'Gemfile.lock',
  '.ruby-version',
  'composer.json',
  'Cargo.toml',
  'rust-toolchain',
  'rust-toolchain.toml',
  'pubspec.yaml',
  'mix.exs',
  'mix.lock',
]);

/** Dependency files that make a folder a module of its own. */
const MODULE_FILES = new Set([
  'package.json',
  'pyproject.toml',
  'Pipfile',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'composer.json',
  'Cargo.toml',
  'pubspec.yaml',
  'mix.exs',
]);

/** The name a dependency file gives its module, when it gives one. */
function moduleName(file: string, text: string): string | undefined {
  try {
    if (file === 'package.json' || file === 'composer.json') {
      const name = (JSON.parse(text) as { name?: unknown }).name;
      return typeof name === 'string' && name ? name : undefined;
    }
  } catch {
    return undefined;
  }
  const patterns: Record<string, RegExp> = {
    'go.mod': /^module\s+(\S+)/m,
    'pyproject.toml': /^[ \t]*name[ \t]*=[ \t]*["']([^"']+)["']/m,
    'Cargo.toml': /^[ \t]*name[ \t]*=[ \t]*"([^"]+)"/m,
    'pubspec.yaml': /^name:\s*(\S+)/m,
    'pom.xml': /<artifactId>([^<]+)<\/artifactId>/,
    'mix.exs': /\bapp:\s*:([a-z_][a-z0-9_]*)/,
  };
  if (file.endsWith('.csproj')) return file.replace(/\.csproj$/, '');
  return patterns[file]?.exec(text)?.[1];
}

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
  /** Folders with a dependency file: their files and the name they give themselves. */
  readonly #modules = new Map<string, { files: Set<string>; name?: string }>();

  wants(path: string): boolean {
    // Dependency files of tests and their fixtures name test tooling, not the system.
    if (isTestPath(path)) return false;
    const name = posix.basename(path);
    return (
      DEPENDENCY_FILES.has(name) ||
      isRequirements(name) ||
      isDockerfile(name) ||
      name.endsWith('.csproj')
    );
  }

  file({ path, text }: ScannedFile): void {
    const name = posix.basename(path);
    if (MODULE_FILES.has(name) || name.endsWith('.csproj') || isRequirements(name)) {
      this.#module(path, name, text);
    }
    if (name === 'package.json') this.#packageJson(path, text);
    else if (isRequirements(name) || name === 'Pipfile') this.#requirements(path, text);
    else if (name === 'pyproject.toml') this.#pyproject(path, text);
    else if (name === 'go.mod') this.#goMod(path, text);
    else if (name === '.nvmrc' || name === '.node-version') this.#runtime('node', text, path);
    else if (name === '.python-version') this.#runtime('python', text, path);
    else if (name === '.tool-versions') this.#toolVersions(path, text);
    else if (isDockerfile(name)) this.#dockerfile(path, text);
    else if (name === 'pom.xml') this.#pom(path, text);
    else if (name === 'build.gradle' || name === 'build.gradle.kts') this.#gradle(path, text);
    else if (name === 'Gemfile') this.#gemfile(path, text);
    else if (name === 'mix.exs') this.#mix(path, text);
    else if (name === 'mix.lock') this.#mixLock(path, text);
    else if (name === 'Gemfile.lock') this.#gemfileLock(path, text);
    else if (name === '.ruby-version') this.#runtime('ruby', text.replace(/^ruby-/, ''), path);
    else if (name === 'composer.json') this.#composer(path, text);
    else if (name.endsWith('.csproj')) this.#csproj(path, text);
    else if (name === 'Cargo.toml') this.#cargo(path, text);
    else if (name === 'rust-toolchain' || name === 'rust-toolchain.toml')
      this.#rustToolchain(path, text);
    else if (name === 'pubspec.yaml') this.#pubspec(path, text);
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

  modules(): ScanModule[] {
    return [...this.#modules.entries()]
      .map(([path, m]) => ({
        path,
        files: [...m.files].sort(),
        ...(m.name ? { name: m.name } : {}),
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Notes a folder with a dependency file, and the name it gives itself. */
  #module(path: string, file: string, text: string): void {
    const folder = posix.dirname(path);
    const entry = this.#modules.get(folder) ?? { files: new Set<string>() };
    entry.files.add(file);
    entry.name ??= moduleName(file, text);
    this.#modules.set(folder, entry);
  }

  runtimes(): ScanRuntime[] {
    return [...this.#runtimes.entries()]
      .map(([id, r]) => ({ id, versions: [...r.versions].sort(), where: [...r.where].sort() }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Notes tech another detector found, such as a database image a Compose file runs. */
  found(id: string, pkg: string, version: string | undefined, where: string): void {
    this.#found(id, pkg, version, where);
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
    // Of a range such as `<4.0.0,>=3.1`, the lower bound says most about the version in use.
    // An environment marker (`; sys_platform == "win32"`) is not part of it.
    const clauses = spec
      .replace(/;.*$/, '')
      .split(',')
      .map((clause) => clause.trim())
      .filter(Boolean);
    const clause = clauses.find((c) => /^(?:==|~=|>=|>)/.test(c)) ?? clauses[0] ?? '';
    const exact = /^==\s*([\w.+-]+)$/.exec(clause);
    this.#found(id, name, exact ? exact[1] : cleanVersion(clause), path);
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

  /** PEP 621 `dependencies = [...]` under `[project]`, and Poetry's `[tool.poetry.dependencies]`. */
  #pyproject(path: string, text: string): void {
    for (const list of text.matchAll(/^[ \t]*dependencies[ \t]*=[ \t]*\[/gm)) {
      // Only the project's own: tables such as hatch environments list tools, not the system.
      const headers = [...text.slice(0, list.index).matchAll(/^\[([^\]\n]+)\][ \t]*(?:#.*)?$/gm)];
      if (headers.at(-1)?.[1]?.trim() !== 'project') continue;
      for (const item of tomlStrings(text, list.index + list[0].length - 1)) {
        const match = /^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*([<>=!~^].*)?$/.exec(item.trim());
        if (match?.[1]) this.#python(match[1], match[2] ?? '', path);
      }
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
    const python = /^[ \t]*requires-python[ \t]*=[ \t]*["']([^"']+)["']/m.exec(text)?.[1];
    if (python) this.#runtime('python', python.replace(/\s+/g, ''), path);
  }

  /** `require github.com/gin-gonic/gin v1.10.0`, alone or in a block, and the `go` line. */
  #goMod(path: string, text: string): void {
    const go = /^go\s+(\d+(?:\.\d+)*)\s*$/m.exec(text)?.[1];
    if (go) this.#runtime('go', go, path);
    for (const match of text.matchAll(
      /^[ \t]*(?:require[ \t]+)?([\w.-]+\.[\w.-]+\/[^\s]+)[ \t]+v([\w.+-]+)(.*)$/gm,
    )) {
      // An indirect requirement is a dependency of a dependency, not something this module uses.
      if (/\/\/\s*indirect/.test(match[3] ?? '')) continue;
      const module = match[1]?.replace(/\/v\d+$/, '') ?? '';
      const id = GO[module];
      if (id) this.#found(id, match[1] ?? module, match[2], path);
    }
  }

  /** A Maven coordinate, by `group:artifact` or by its whole group. */
  #maven(group: string, artifact: string, version: string | undefined, path: string): void {
    const id = MAVEN[`${group}:${artifact}`] ?? MAVEN[`${group}:`];
    // Properties such as ${spring.version} are not versions.
    if (id)
      this.#found(
        id,
        `${group}:${artifact}`,
        version?.includes('${') ? undefined : cleanVersion(version),
        path,
      );
  }

  /** Dependencies, the Spring Boot parent, and the Java release. */
  #pom(path: string, text: string): void {
    const parent = /<parent>([\s\S]*?)<\/parent>/.exec(text)?.[1] ?? '';
    if (/<artifactId>spring-boot-starter-parent<\/artifactId>/.test(parent)) {
      const version = /<version>([^<]+)<\/version>/.exec(parent)?.[1];
      this.#found(
        'spring',
        'org.springframework.boot:spring-boot-starter-parent',
        cleanVersion(version),
        path,
      );
    }
    for (const block of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
      const body = block[1] ?? '';
      const group = /<groupId>([^<]+)<\/groupId>/.exec(body)?.[1]?.trim();
      const artifact = /<artifactId>([^<]+)<\/artifactId>/.exec(body)?.[1]?.trim();
      if (group && artifact)
        this.#maven(group, artifact, /<version>([^<]+)<\/version>/.exec(body)?.[1]?.trim(), path);
    }
    const java =
      /<(?:java\.version|maven\.compiler\.release|maven\.compiler\.source)>([^<]+)</.exec(
        text,
      )?.[1];
    if (java) this.#runtime('java', java, path);
  }

  /** `implementation("group:artifact:version")`, the Spring Boot plugin and the toolchain. */
  #gradle(path: string, text: string): void {
    for (const match of text.matchAll(
      /\b(?:implementation|api|compileOnly|runtimeOnly|annotationProcessor)\s*\(?\s*["']([\w.-]+):([\w.-]+)(?::([\w.+-]+))?["']/g,
    )) {
      this.#maven(match[1] ?? '', match[2] ?? '', match[3], path);
    }
    const boot =
      /id\s*\(?\s*["']org\.springframework\.boot["']\s*\)?\s*version\s*["']([^"']+)["']/.exec(
        text,
      )?.[1];
    if (boot) this.#found('spring', 'org.springframework.boot', cleanVersion(boot), path);
    const java =
      /JavaLanguageVersion\.of\(\s*(\d+)\s*\)/.exec(text)?.[1] ??
      /sourceCompatibility\s*=\s*(?:JavaVersion\.VERSION_)?["']?([\d_.]+)["']?/
        .exec(text)?.[1]
        ?.replace(/_/g, '.');
    if (java) this.#runtime('java', java, path);
  }

  /** `gem 'rails', '~> 7.1'` and `ruby '3.3.0'`. */
  #gemfile(path: string, text: string): void {
    for (const match of text.matchAll(
      /^[ \t]*gem[ \t]+["']([\w-]+)["'](?:[ \t]*,[ \t]*["']([^"']+)["'])?/gm,
    )) {
      const id = GEMS[match[1] ?? ''];
      if (id) this.#found(id, match[1] ?? '', cleanVersion(match[2]), path);
    }
    const ruby = /^[ \t]*ruby[ \t]+["']([^"']+)["']/m.exec(text)?.[1];
    if (ruby) this.#runtime('ruby', ruby, path);
  }

  /**
   * `mix.exs`: the packages its `deps` list (`{:phoenix, "~> 1.7.14"}`) and the Elixir version
   * the project asks for (`elixir: "~> 1.15"`).
   */
  #mix(path: string, text: string): void {
    const deps = text.slice(Math.max(0, text.search(/\bdefp?\s+deps\b/)));
    for (const match of deps.matchAll(/\{\s*:([a-z][a-z0-9_]*)\s*(?:,\s*"([^"]*)")?/g)) {
      const id = MIX[match[1] ?? ''];
      if (id) this.#found(id, match[1] ?? '', cleanVersion(match[2]), path);
    }
    const elixir = /\belixir:\s*"[~>=< ]*(\d+(?:\.\d+)*)/.exec(text)?.[1];
    if (elixir) this.#runtime('elixir', elixir, path);
  }

  /** The exact versions mix resolved: `"phoenix": {:hex, :phoenix, "1.7.14", …}`. */
  #mixLock(path: string, text: string): void {
    for (const match of text.matchAll(
      /"([a-z][a-z0-9_]*)":\s*\{:hex,\s*:[a-z0-9_]+,\s*"([^"]+)"/g,
    )) {
      const id = MIX[match[1] ?? ''];
      if (id) this.#found(id, match[1] ?? '', match[2], path);
    }
  }

  /** The exact versions bundler resolved: `    rails (7.1.3)`. */
  #gemfileLock(path: string, text: string): void {
    for (const match of text.matchAll(/^ {4}([\w-]+) \(([\d.]+[\w.]*)\)$/gm)) {
      const id = GEMS[match[1] ?? ''];
      if (id) this.#found(id, match[1] ?? '', match[2], path);
    }
  }

  /** `require` and `require-dev`, and the PHP version. */
  #composer(path: string, text: string): void {
    let json: { require?: Record<string, unknown>; 'require-dev'?: Record<string, unknown> };
    try {
      json = JSON.parse(text);
    } catch {
      return;
    }
    for (const group of [json?.require, json?.['require-dev']]) {
      if (!group || typeof group !== 'object') continue;
      for (const [pkg, range] of Object.entries(group)) {
        if (pkg === 'php' && typeof range === 'string')
          this.#runtime('php', range.replace(/\s+/g, ''), path);
        const id = COMPOSER[pkg];
        if (id)
          this.#found(id, pkg, typeof range === 'string' ? cleanVersion(range) : undefined, path);
      }
    }
  }

  /** The Web SDK, `PackageReference`s and the target framework. */
  #csproj(path: string, text: string): void {
    if (/<Project\s+Sdk="Microsoft\.NET\.Sdk\.Web"/.test(text))
      this.#found('aspnet', 'Microsoft.NET.Sdk.Web', undefined, path);
    for (const match of text.matchAll(
      /<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]+)")?/g,
    )) {
      const pkg = match[1] ?? '';
      const prefix = Object.keys(NUGET).find((key) => key.endsWith('.') && pkg.startsWith(key));
      const id = NUGET[pkg] ?? (prefix ? NUGET[prefix] : undefined);
      if (id) this.#found(id, pkg, cleanVersion(match[2]), path);
    }
    const target = /<TargetFrameworks?>\s*net(\d+\.\d+)/.exec(text)?.[1];
    if (target) this.#runtime('dotnet', target, path);
  }

  /** `[dependencies]` as `axum = "0.7"` or `{ version = "4" }`, and `rust-version`. */
  #cargo(path: string, text: string): void {
    const sections = text.matchAll(
      /^\[(?:workspace\.)?(?:dev-)?dependencies\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/gm,
    );
    for (const section of sections) {
      for (const line of (section[1] ?? '').split('\n')) {
        const match = /^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|\{[^}]*?version\s*=\s*"([^"]*)")/.exec(line);
        const id = match ? CARGO[match[1] ?? ''] : undefined;
        if (id && match) this.#found(id, match[1] ?? '', cleanVersion(match[2] ?? match[3]), path);
      }
    }
    const rust = /^[ \t]*rust-version[ \t]*=[ \t]*"([^"]+)"/m.exec(text)?.[1];
    if (rust) this.#runtime('rust', rust, path);
  }

  /** `channel = "1.78"`, or a plain version on the first line. */
  #rustToolchain(path: string, text: string): void {
    const channel = /channel\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? text.trim().split('\n')[0];
    if (channel) this.#runtime('rust', channel, path);
  }

  /** `dependencies:` (Flutter included) and the Dart SDK constraint. */
  #pubspec(path: string, text: string): void {
    const dependencies = /^(?:dev_)?dependencies:\s*$([\s\S]*?)(?=^\S|(?![\s\S]))/gm;
    for (const section of text.matchAll(dependencies)) {
      for (const match of (section[1] ?? '').matchAll(/^ {2}(\w+):\s*(\S[^\n]*)?$/gm)) {
        const id = PUB[match[1] ?? ''];
        if (id) this.#found(id, match[1] ?? '', cleanVersion(match[2]?.replace(/["']/g, '')), path);
      }
    }
    const sdk = /^[ \t]*sdk:[ \t]*["']?([^"'\n]+)["']?[ \t]*$/m.exec(
      /^environment:\s*$([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(text)?.[1] ?? '',
    )?.[1];
    if (sdk) this.#runtime('dart', sdk.replace(/\s+/g, ''), path);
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
      /^[ \t]*FROM[ \t]+(?:--platform=\S+[ \t]+)?([^\s:@]+)(?::([^\s@]+))?/gim,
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
