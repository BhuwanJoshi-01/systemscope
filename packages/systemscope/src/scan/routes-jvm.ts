import { posix } from 'node:path';
import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { parse as parseYaml } from 'yaml';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import { UNREADABLE } from './routes-js.ts';
import type { Detector, ScannedFile } from './scan.ts';
import { skipBack } from './text.ts';

/** Words that may stand between an annotation and what it annotates. */
const JVM_MODIFIERS: ReadonlySet<string> = new Set([
  'public',
  'private',
  'protected',
  'static',
  'final',
  'abstract',
  'open',
  'data',
  'internal',
  'sealed',
  'override',
  'suspend',
  'inline',
  'operator',
]);

type Style = 'spring' | 'jax-rs' | 'micronaut';

const SPRING_VERBS: Record<string, string> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  PatchMapping: 'PATCH',
  DeleteMapping: 'DELETE',
};
const JAXRS_VERBS: Record<string, string> = {
  GET: 'GET',
  POST: 'POST',
  PUT: 'PUT',
  PATCH: 'PATCH',
  DELETE: 'DELETE',
  HEAD: 'HEAD',
  OPTIONS: 'OPTIONS',
};
const MICRONAUT_VERBS: Record<string, string> = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
  Head: 'HEAD',
  Options: 'OPTIONS',
  Trace: 'TRACE',
};
/** Interfaces that describe calls this code makes, not routes it serves. */
const CLIENTS = new Set(['FeignClient', 'RegisterRestClient', 'Client', 'HttpExchange']);
const DEFAULTED = "It uses a setting's default value, which the environment can change.";

/** Java or Kotlin source with comments blanked out, keeping every offset and line break. */
export function neutralizeJvm(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    const next = text.charAt(i + 1);
    if (char === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (char === '"' || char === "'") {
      const end = literalEnd(text, i);
      out += text.slice(i, end + 1);
      i = end + 1;
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

/** The index of the quote that closes the string or character at `start`; text blocks included. */
function literalEnd(text: string, start: number): number {
  const quote = text.charAt(start);
  if (quote === '"' && text.startsWith('"""', start)) {
    const end = text.indexOf('"""', start + 3);
    return end === -1 ? text.length : end + 2;
  }
  let i = start + 1;
  while (i < text.length && text.charAt(i) !== quote && text.charAt(i) !== '\n') {
    i += text.charAt(i) === '\\' ? 2 : 1;
  }
  return i;
}

function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = literalEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

/** Splits at top-level commas, trimming each part. */
function split(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = literalEnd(text, i);
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = text.slice(from).trim();
  if (last) parts.push(last);
  return parts;
}

interface Annotation {
  name: string;
  /** Its arguments as the code writes them, without the parentheses. */
  args: string;
  start: number;
  end: number;
  line: number;
}

/** An annotation's value for one of `keys`, or its first positional argument. */
function attribute(annotation: Annotation, keys: readonly string[]): string | undefined {
  const parts = split(annotation.args);
  for (const part of parts) {
    const named = /^([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(part);
    if (named?.[1] && keys.includes(named[1])) return named[2]?.trim();
  }
  const positional = parts.find((part) => !/^[A-Za-z_]\w*\s*=(?!=)/.test(part));
  return keys.includes('value') ? positional : undefined;
}

interface JvmMethod {
  verbs: string[];
  /** The path expressions, as the code writes them; `""` when there is none. */
  paths: string[];
  line: number;
}

interface JvmClass {
  name: string;
  interface: boolean;
  client: boolean;
  /** A controller or resource: its routes are served. */
  served: boolean;
  implements: string[];
  paths: string[];
  methods: JvmMethod[];
}

export interface JvmFile {
  path: string;
  /** The folder before `src/main/java`, whose resources hold the settings. */
  module: string;
  style: Style | undefined;
  classes: JvmClass[];
  /** `static final String X = "…"`, `const val X = "…"`: by `Class.X` and by `X`. */
  constants: Map<string, string>;
  /** Unqualified names imported statically: `X` → `Paths.X`. */
  statics: Map<string, string>;
  /** `@ApplicationPath("/api")`. */
  applicationPath?: string;
}

/** Reads one Java or Kotlin file: its controllers, their mappings, and its string constants. */
export function summarizeJvm(path: string, raw: string): JvmFile {
  const text = neutralizeJvm(raw);
  const module = /^(.*?)(?:^|\/)src\/main\/(?:java|kotlin)\//.exec(path)?.[1] ?? '';
  const imports = [...text.matchAll(/^[ \t]*import[ \t]+(?:static[ \t]+)?([\w.]+(?:\.\*)?)/gm)].map(
    (m) => m[1] ?? '',
  );
  const from = (pkg: string) => imports.some((i) => i.startsWith(`${pkg}.`));
  const style: Style | undefined = from('org.springframework.web.bind.annotation')
    ? 'spring'
    : from('io.micronaut.http.annotation')
      ? 'micronaut'
      : from('jakarta.ws.rs') || from('javax.ws.rs')
        ? 'jax-rs'
        : undefined;
  const file: JvmFile = {
    path,
    module,
    style,
    classes: [],
    constants: new Map(),
    statics: new Map(),
  };
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = (index: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };

  // Static imports: `import static com.x.Paths.USERS;`, Kotlin `import com.x.Paths.USERS`.
  for (const match of text.matchAll(
    /^[ \t]*import[ \t]+(?:static[ \t]+)?[\w.]*\.([A-Z]\w*)\.([A-Za-z_]\w*)[ \t]*;?[ \t]*$/gm,
  )) {
    if (match[1] && match[2] && match[2] !== '*')
      file.statics.set(match[2], `${match[1]}.${match[2]}`);
  }

  // Every annotation, with its arguments.
  const annotations: Annotation[] = [];
  for (const match of text.matchAll(/@([A-Za-z_][\w.]*)/g)) {
    if (text.startsWith('@interface', match.index)) continue;
    const name = (match[1] ?? '').split('.').at(-1) ?? '';
    let end = match.index + match[0].length;
    let args = '';
    let at = end;
    while (text.charAt(at) === ' ') at += 1;
    if (text.charAt(at) === '(') {
      const close = closing(text, at);
      args = text.slice(at + 1, close);
      end = close + 1;
    }
    annotations.push({ name, args, start: match.index, end, line: lineOf(match.index) });
  }
  /** Annotations attached to the declaration at `index`: only modifiers and annotations between. */
  const attached = (index: number): Annotation[] => {
    const found: Annotation[] = [];
    let at = index;
    for (;;) {
      const before = text.slice(0, skipBack(text, at, JVM_MODIFIERS));
      const annotation = annotations.find((a) => a.end === before.length);
      if (!annotation) return found.reverse();
      found.push(annotation);
      at = annotation.start;
    }
  };

  // Classes, interfaces and Kotlin objects, with their bodies.
  const bodies: { start: number; end: number }[] = [];
  for (const match of text.matchAll(/\b(class|interface|object)\s+([A-Za-z_]\w*)/g)) {
    if (
      text.charAt(match.index - 1) === '@' ||
      /\b(?:enum|annotation)\s+$/.test(text.slice(0, match.index))
    )
      continue;
    // The header runs to the body's `{`: Java may put it on the next line, or continue with
    // `implements`; a Kotlin class without a body ends at the line break.
    let at = match.index + match[0].length;
    let header = '';
    let found = false;
    while (at < text.length) {
      const char = text.charAt(at);
      if (char === '{') {
        found = true;
        break;
      }
      if (char === ';') break;
      if (char === '(') {
        const close = closing(text, at);
        header += text.slice(at, close + 1);
        at = close + 1;
        continue;
      }
      if (char === '\n') {
        const rest = text.slice(at + 1).trimStart();
        const continues =
          /[,:]\s*$/.test(header) || /^(?:\{|:|,|extends\b|implements\b|where\b)/.test(rest);
        if (!continues) break;
      }
      header += char;
      at += 1;
    }
    if (!found) continue;
    const end = closing(text, at);
    bodies.push({ start: at, end });
    const own = attached(match.index);
    const names = new Set(own.map((a) => a.name));
    const kind = match[1];
    const paths = own.find(
      (a) =>
        a.name === 'RequestMapping' ||
        a.name === 'Path' ||
        (a.name === 'Controller' && style === 'micronaut'),
    );
    const implemented =
      /\bimplements\s+([^{]+)/.exec(header)?.[1] ?? /:\s*([^{]+)$/.exec(header)?.[1] ?? '';
    file.classes.push({
      name: match[2] ?? '',
      interface: kind === 'interface',
      client: [...names].some((n) => CLIENTS.has(n)),
      served:
        names.has('RestController') ||
        (names.has('Controller') && style !== undefined) ||
        (style === 'jax-rs' && names.has('Path')),
      implements: implemented
        .split(',')
        .map((s) => s.replace(/<[^>]*>|\([^)]*\)/g, '').trim())
        .filter(Boolean),
      paths: paths ? [attribute(paths, ['value', 'path', 'uri']) ?? '""'] : ['""'],
      methods: [],
    });
    const application = own.find((a) => a.name === 'ApplicationPath');
    if (application) file.applicationPath = attribute(application, ['value']);
    // Constants, in this class: Java fields and Kotlin `const val`.
    const body = text.slice(at, end);
    for (const constant of body.matchAll(
      /(?:\bString\s+|\bconst\s+val\s+)([A-Za-z_]\w*)\s*(?::\s*String\s*)?=\s*([^;\n]+)/g,
    )) {
      file.constants.set(`${match[2]}.${constant[1]}`, (constant[2] ?? '').trim());
      if (!file.constants.has(constant[1] ?? ''))
        file.constants.set(constant[1] ?? '', (constant[2] ?? '').trim());
    }
  }
  // Kotlin top-level `const val`.
  for (const constant of text.matchAll(
    /^const\s+val\s+([A-Za-z_]\w*)\s*(?::\s*String\s*)?=\s*(.+)$/gm,
  )) {
    file.constants.set(constant[1] ?? '', (constant[2] ?? '').trim());
  }

  // Each class's methods: the annotations that sit on one declaration, in its own body.
  for (const [index, cls] of file.classes.entries()) {
    const body = bodies[index];
    if (!body) continue;
    const inner = bodies.filter((b) => b.start > body.start && b.end < body.end);
    const own = annotations.filter(
      (a) =>
        a.start > body.start &&
        a.end < body.end &&
        !inner.some((b) => a.start > b.start && a.end < b.end),
    );
    // Annotations next to each other belong to one method.
    const groups: Annotation[][] = [];
    for (const annotation of own) {
      const last = groups.at(-1)?.at(-1);
      const between = last ? text.slice(last.end, annotation.start) : 'x';
      if (
        last &&
        /^(?:\s|\b(?:public|private|protected|static|final|abstract|open|override|suspend)\b)*$/.test(
          between,
        )
      ) {
        groups.at(-1)?.push(annotation);
      } else groups.push([annotation]);
    }
    for (const group of groups) {
      const method = methodOf(group, style);
      if (method) cls.methods.push(method);
    }
  }
  return file;
}

/** The mapping one method's annotations make, in the style of its framework. */
function methodOf(group: Annotation[], style: Style | undefined): JvmMethod | undefined {
  if (style === 'spring') {
    for (const annotation of group) {
      const verb = SPRING_VERBS[annotation.name];
      const mapping = annotation.name === 'RequestMapping';
      if (!verb && !mapping) continue;
      const methods = mapping ? attribute(annotation, ['method']) : undefined;
      const verbs = verb
        ? [verb]
        : methods
          ? [...methods.matchAll(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)\b/g)].map(
              (m) => m[1] ?? '',
            )
          : ['ALL'];
      return {
        verbs,
        paths: [attribute(annotation, ['value', 'path']) ?? '""'],
        line: annotation.line,
      };
    }
    return undefined;
  }
  const verbs = style === 'micronaut' ? MICRONAUT_VERBS : JAXRS_VERBS;
  const designator = group.find((a) => verbs[a.name]);
  if (!designator) return undefined;
  const pathed = style === 'jax-rs' ? group.find((a) => a.name === 'Path') : designator;
  const keys = style === 'micronaut' ? ['value', 'uri', 'uris'] : ['value'];
  return {
    verbs: [verbs[designator.name] ?? 'GET'],
    paths: [pathed ? (attribute(pathed, keys) ?? '""') : '""'],
    line: designator.line,
  };
}

/** A module's settings, flattened to dotted keys: `server.servlet.context-path`. */
export function settingsOf(name: string, text: string): Map<string, string> {
  const settings = new Map<string, string>();
  if (name.endsWith('.properties')) {
    for (const line of text.split('\n')) {
      // Captured to the end of the line, then trimmed: a lazy capture before `\s*$` would try
      // every split of a long run of spaces.
      // `.` stops at a Windows line end, so it goes first.
      const match = /^\s*([\w.-]+)\s*[=:]\s*(.*)$/.exec(line.replace(/\r$/, ''));
      if (match?.[1] && !line.trimStart().startsWith('#'))
        settings.set(match[1], (match[2] ?? '').trimEnd());
    }
    return settings;
  }
  const flatten = (value: unknown, prefix: string) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, inner] of Object.entries(value))
        flatten(inner, prefix ? `${prefix}.${key}` : key);
    } else if (value !== null && value !== undefined && typeof value !== 'object') {
      settings.set(prefix, String(value));
    }
  };
  try {
    for (const document of text.split(/^---\s*$/m).slice(0, 1)) flatten(parseYaml(document), '');
  } catch {
    // Not valid YAML: no settings.
  }
  return settings;
}

/** Joins every controller's routes: context path, application path, class path, method path. */
export function resolveJvmRoutes(
  files: readonly JvmFile[],
  settings: ReadonlyMap<string, Map<string, string>>,
  quarkus: ReadonlySet<string>,
): ScanRoute[] {
  const constants = new Map<string, string>();
  const unqualified = new Map<string, string[]>();
  for (const file of files) {
    for (const [key, value] of file.constants) {
      if (key.includes('.')) constants.set(key, value);
      else unqualified.set(key, [...(unqualified.get(key) ?? []), value]);
    }
  }
  const interfaces = new Map<string, JvmClass>();
  for (const file of files) {
    for (const cls of file.classes) if (cls.interface && !cls.client) interfaces.set(cls.name, cls);
  }

  /** A path expression's text: literals, constants, `+`, and `${setting:default}`. */
  const read = (
    file: JvmFile,
    expr: string,
    reading: { defaulted: boolean },
    depth = 0,
  ): string | undefined => {
    const text = expr.trim();
    if (depth > 6) return undefined;
    const literal = /^"((?:[^"\\]|\\.)*)"$/.exec(text);
    if (literal && file.path.endsWith('.kt')) {
      // Kotlin: `${Paths.BASE}` and `$BASE` are templates of constants; `\${…}` is a setting.
      let readable = true;
      const filled = (literal[1] ?? '').replace(
        /\\\$\{([^}]*)\}|\$\{([^}]+)\}|\$([A-Za-z_]\w*)/g,
        (_all, setting?: string, expr?: string, name?: string) => {
          if (setting !== undefined) return `$\{${setting}}`;
          const value = read(file, expr ?? name ?? '', reading, depth + 1);
          if (value === undefined) readable = false;
          return value ?? '';
        },
      );
      return readable ? placeholders(file, filled, reading) : undefined;
    }
    if (literal) return placeholders(file, literal[1] ?? '', reading);
    const terms = text.split(/\s*\+\s*/);
    if (terms.length > 1) {
      const parts = terms.map((t) => read(file, t, reading, depth + 1));
      return parts.every((p) => p !== undefined) ? parts.join('') : undefined;
    }
    // This file's own constant, then one named or imported by class, then a name only one has.
    const own = file.constants.get(text);
    if (own !== undefined) return read(file, own, reading, depth + 1);
    const imported = constants.get(text) ?? constants.get(file.statics.get(text) ?? '');
    if (imported !== undefined) return read(file, imported, reading, depth + 1);
    const candidates = unqualified.get(text) ?? [];
    return candidates.length === 1
      ? read(file, candidates[0] ?? '', reading, depth + 1)
      : undefined;
  };
  /** `${api.prefix:/api}`: the setting, or its default. */
  const placeholders = (file: JvmFile, text: string, reading: { defaulted: boolean }) => {
    let readable = true;
    const value = text.replace(
      /\$\{([^}:]+)(?::([^}]*))?\}/g,
      (_all, key: string, fallback?: string) => {
        const set = settings.get(file.module)?.get(key);
        if (set !== undefined && !set.includes('${')) return set;
        if (fallback !== undefined) {
          reading.defaulted = true;
          return fallback;
        }
        readable = false;
        return '';
      },
    );
    return readable ? value : undefined;
  };
  /** One or more paths: `"/x"`, `{"/a", "/b"}`, `["/a"]`, `arrayOf("/a")`. */
  const paths = (file: JvmFile, expr: string, reading: { defaulted: boolean }) => {
    const text = expr.trim();
    const list = /^(?:arrayOf\s*\(([\s\S]*)\)|\{([\s\S]*)\}|\[([\s\S]*)\])$/.exec(text);
    const items = list ? split(list[1] ?? list[2] ?? list[3] ?? '') : [text];
    const values = items.map((item) => read(file, item, reading));
    return values.every((v) => v !== undefined) ? (values.length > 0 ? values : ['']) : undefined;
  };

  const found: ScanRoute[] = [];
  for (const file of files) {
    if (!file.style) continue;
    const module = settings.get(file.module);
    const framework =
      file.style === 'jax-rs' && quarkus.has(file.module)
        ? 'quarkus'
        : file.style === 'jax-rs'
          ? 'jax-rs'
          : file.style;
    const context =
      file.style === 'spring'
        ? [
            module?.get('server.servlet.context-path'),
            module?.get('spring.mvc.servlet.path') ?? module?.get('spring.webflux.base-path'),
          ]
        : file.style === 'micronaut'
          ? [module?.get('micronaut.server.context-path')]
          : [
              module?.get('quarkus.http.root-path'),
              module?.get('quarkus.rest.path') ??
                module?.get('quarkus.resteasy-reactive.path') ??
                module?.get('quarkus.resteasy.path'),
            ];
    const applicationPath = files.find(
      (f) => f.module === file.module && f.applicationPath,
    )?.applicationPath;
    for (const cls of file.classes) {
      if (cls.interface || cls.client) continue;
      const inherited = cls.implements.flatMap((name) => {
        const api = interfaces.get(name);
        return api ? api.methods.map((method) => ({ method, owner: api })) : [];
      });
      // A JAX-RS resource can be an interface with `@Path`, implemented by a plain class.
      if (!cls.served && !(file.style === 'jax-rs' && inherited.length > 0)) continue;
      const own = cls.methods.map((method) => ({ method, owner: cls }));
      for (const { method, owner } of [...own, ...inherited]) {
        const reading = { defaulted: false };
        const ownerFile = files.find((f) => f.classes.includes(owner)) ?? file;
        const app = applicationPath === undefined ? [''] : paths(file, applicationPath, reading);
        const classPaths = paths(file, cls.paths[0] ?? '""', reading);
        const apiPaths = owner === cls ? [''] : paths(ownerFile, owner.paths[0] ?? '""', reading);
        const methodPaths = paths(ownerFile, method.paths[0] ?? '""', reading);
        const prefixes = context.map((c) =>
          c === undefined ? '' : placeholders(file, c, reading),
        );
        const unreadable =
          !app || !classPaths || !apiPaths || prefixes.some((p) => p === undefined);
        if (!methodPaths) continue;
        for (const a of app ?? ['']) {
          for (const c of classPaths ?? ['']) {
            for (const i of apiPaths ?? ['']) {
              for (const m of methodPaths) {
                const raw = joinRoute(...prefixes.map((p) => p ?? ''), a, c, i, m);
                const path = raw
                  .replace(/\{([A-Za-z_]\w*)\s*:(?:[^{}]|\{[^{}]*\})*\}/g, '{$1}')
                  .replace(/\/\*\*$/, '/{*}')
                  .replace(/\{\*([A-Za-z_]\w*)\}/g, '{*$1}');
                const note = unreadable ? UNREADABLE : reading.defaulted ? DEFAULTED : undefined;
                for (const verb of method.verbs) {
                  found.push({
                    method: verb,
                    path,
                    canonical: canonicalize(path, 'openapi'),
                    framework,
                    evidence: `${ownerFile.path}:${method.line}`,
                    confidence: note ? 'inferred' : 'confirmed',
                    ...(note ? { note } : {}),
                  });
                }
              }
            }
          }
        }
      }
    }
  }
  const unique = new Map<string, ScanRoute>();
  for (const route of found)
    unique.set(`${route.method} ${route.canonical} ${route.evidence}`, route);
  return [...unique.values()].sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) ||
      a.method.localeCompare(b.method) ||
      a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
  );
}

const SETTINGS = /(?:^|\/)src\/main\/resources\/application\.(?:properties|ya?ml)$/;
const BUILD = /(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/;

/** Finds routes in Java and Kotlin: Spring, JAX-RS (Jersey, RESTEasy, Quarkus) and Micronaut. */
export class JvmRoutesDetector implements Detector {
  readonly #files: JvmFile[] = [];
  readonly #settings = new Map<string, Map<string, string>>();
  readonly #quarkus = new Set<string>();

  wants(path: string, language: Language | undefined): boolean {
    if (SETTINGS.test(path) || BUILD.test(path)) return !isTestPath(path);
    return (language?.id === 'java' || language?.id === 'kotlin') && !isTestPath(path);
  }

  file({ path, text }: ScannedFile): void {
    if (SETTINGS.test(path)) {
      const module = /^(.*?)(?:^|\/)src\/main\/resources\//.exec(path)?.[1] ?? '';
      const merged = this.#settings.get(module) ?? new Map<string, string>();
      for (const [key, value] of settingsOf(path, text))
        if (!merged.has(key)) merged.set(key, value);
      this.#settings.set(module, merged);
      return;
    }
    if (BUILD.test(path)) {
      if (/io\.quarkus/.test(text))
        this.#quarkus.add(posix.dirname(path) === '.' ? '' : posix.dirname(path));
      return;
    }
    // Every file: a class with no annotations can still serve the routes of an interface it implements.
    this.#files.push(summarizeJvm(path, text));
  }

  routes(): ScanRoute[] {
    return resolveJvmRoutes(this.#files, this.#settings, this.#quarkus);
  }
}
