import { posix } from 'node:path';
import { canonicalize, joinRoute, type ScanRoute } from '@systemscope/spec';
import { isTestPath } from './files.ts';
import type { Language } from './languages.ts';
import type { Detector, ScannedFile } from './scan.ts';

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']);
/** What `resources :photos` makes, and what `resource :profile` makes. */
const PLURAL: [string, string, string][] = [
  ['index', 'GET', ''],
  ['create', 'POST', ''],
  ['new', 'GET', '/new'],
  ['edit', 'GET', '/:id/edit'],
  ['show', 'GET', '/:id'],
  ['update', 'PATCH', '/:id'],
  ['update', 'PUT', '/:id'],
  ['destroy', 'DELETE', '/:id'],
];
const SINGULAR: [string, string, string][] = [
  ['create', 'POST', ''],
  ['new', 'GET', '/new'],
  ['edit', 'GET', '/edit'],
  ['show', 'GET', ''],
  ['update', 'PATCH', ''],
  ['update', 'PUT', ''],
  ['destroy', 'DELETE', ''],
];

/** A logical line of a routes file: continuations joined, comments gone. */
interface Statement {
  text: string;
  line: number;
  file: string;
}

/** Splits Ruby source into statements, joining lines while a call is still open. */
export function statementsOf(file: string, text: string): Statement[] {
  const statements: Statement[] = [];
  let pending = '';
  let start = 0;
  let depth = 0;
  for (const [index, raw] of text.split('\n').entries()) {
    // Comments: a `#` outside strings, to the end of the line.
    let line = '';
    let quote = '';
    for (let i = 0; i < raw.length; i++) {
      const char = raw.charAt(i);
      if (quote) {
        line += char;
        if (char === '\\') line += raw.charAt(++i);
        else if (char === quote) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
        line += char;
      } else if (char === '#') break;
      else {
        if ('([{'.includes(char)) depth += 1;
        if (')]}'.includes(char)) depth -= 1;
        line += char;
      }
    }
    if (!pending) start = index + 1;
    pending = pending ? `${pending} ${line.trim()}` : line.trim();
    if (depth > 0 || /[,\\]$/.test(pending)) continue;
    if (pending) statements.push({ text: pending.replace(/\\$/, ''), line: start, file });
    pending = '';
    depth = 0;
  }
  if (pending) statements.push({ text: pending, line: start, file });
  return statements;
}

/** A Ruby word, string or symbol as text: `'photos'`, `"photos"`, `:photos`. */
function word(expr: string | undefined): string | undefined {
  const text = (expr ?? '').trim();
  const match = /^(?:'([^']*)'|"([^"]*)"|:([A-Za-z_]\w*[?!]?))$/.exec(text);
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

/** Splits arguments at top-level commas. */
function args(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = text.slice(from).trim();
  if (last) parts.push(last);
  return parts;
}

/** A keyword option: `only: [:index, :show]`, `:path => 'images'`, `via: :all`. */
function option(parts: readonly string[], name: string): string | undefined {
  for (const part of parts) {
    const match = new RegExp(`^(?:${name}:|:${name}\\s*=>)\\s*([\\s\\S]+)$`).exec(part);
    if (match) return match[1]?.trim();
  }
  return undefined;
}

/** A list option as words: `[:index, :show]`, `%i[index show]`, `:index`. */
function words(expr: string | undefined): string[] | undefined {
  if (expr === undefined) return undefined;
  const text = expr.trim();
  const percent = /^%[iw][[(]([^\])]*)[\])]$/.exec(text);
  if (percent) return (percent[1] ?? '').split(/\s+/).filter(Boolean);
  const list = /^\[([\s\S]*)\]$/.exec(text);
  return (list ? args(list[1] ?? '') : [text]).map(word).filter((w): w is string => !!w);
}

/** `photos` → `photo`, `categories` → `category`: for the `:photo_id` of nested routes. */
function singular(name: string): string {
  if (/ies$/.test(name)) return `${name.slice(0, -3)}y`;
  if (/(ss|us)$/.test(name)) return name;
  if (/(ches|shes|xes|ses)$/.test(name)) return name.slice(0, -2);
  return name.replace(/s$/, '');
}

interface Frame {
  /** The path this block's routes sit under. */
  prefix: string;
  /** Inside `resources`: verbs nest under `/:photo_id` unless on a member or collection. */
  resource?: { path: string; member: string; nested: string };
  /** `member` or `collection` block. */
  on?: 'member' | 'collection';
}

/**
 * Reads Rails routes from `config/routes.rb`: verbs, `root`, `resources` and `resource` with
 * `only`, `except`, `path` and `param`, nesting, `member` and `collection`, `namespace`,
 * `scope`, `concern`, `mount`, and `draw` of `config/routes/*.rb`.
 */
export function railsRoutes(
  file: string,
  text: string,
  drawn: ReadonlyMap<string, string>,
  apiOnly: boolean,
): ScanRoute[] {
  const found: ScanRoute[] = [];
  const concerns = new Map<string, Statement[]>();
  const emit = (method: string, path: string, statement: Statement) => {
    // Optional parts, such as `(.:format)` or `(/:locale)`, are left out.
    const plain = path.replace(/\([^()]*\)/g, '') || '/';
    const shown = plain.replace(/:([A-Za-z_]\w*)/g, '{$1}').replace(/\*([A-Za-z_]\w*)/g, '{*$1}');
    found.push({
      method,
      path: shown,
      // Rails's own dialect: `*path` is the rest of the path, a catch-all.
      canonical: canonicalize(plain, 'rails'),
      framework: 'rails',
      evidence: `${statement.file}:${statement.line}`,
      confidence: 'confirmed',
    });
  };

  const run = (statements: readonly Statement[], outer: Frame[]) => {
    const stack = [...outer];
    for (let index = 0; index < statements.length; index++) {
      const statement = statements[index] as Statement;
      const frame = stack.at(-1) ?? { prefix: '' };
      if (/^end\b/.test(statement.text)) {
        if (stack.length > outer.length) stack.pop();
        continue;
      }
      const match = /^([a-z_]+)\b\s*\(?\s*([\s\S]*?)\s*\)?\s*(\bdo\b(?:\s*\|[^|]*\|)?)?\s*$/.exec(
        statement.text,
      );
      if (!match?.[1]) continue;
      const keyword = match[1];
      // if / unless / case… open a block that `end` closes, and add no path.
      if (/^(?:if|unless|case|begin|while|until|for)$/.test(keyword)) {
        stack.push(frame);
        continue;
      }
      const opens = Boolean(match[3]);
      const parts = args(match[2] ?? '');
      const push = (next: Frame) => {
        if (opens) stack.push(next);
      };

      if (keyword === 'concern' && opens) {
        // A concern's routes are replayed where `concerns:` names it.
        const name = word(parts[0]) ?? '';
        const body: Statement[] = [];
        let depth = 1;
        while (++index < statements.length) {
          const inner = statements[index] as Statement;
          if (/\bdo\b(?:\s*\|[^|]*\|)?\s*$/.test(inner.text)) depth += 1;
          if (/^end\b/.test(inner.text) && --depth === 0) break;
          body.push(inner);
        }
        concerns.set(name, body);
        continue;
      }
      if (keyword === 'draw') {
        const name = word(parts[0]);
        const included = name ? drawn.get(name) : undefined;
        if (included)
          run(
            statementsOf(posix.join(posix.dirname(file), 'routes', `${name}.rb`), included),
            stack,
          );
        continue;
      }
      if (VERBS.has(keyword) || keyword === 'match') {
        // get 'path', to: 'c#a'; get 'path' => 'c#a'; get :preview, on: :member; match … via:
        const first = (parts[0] ?? '').replace(/\s*=>[\s\S]*$/, '');
        const path = word(first) ?? '';
        const on = word(option(parts, 'on')) ?? frame.on;
        const base = frame.resource
          ? on === 'member'
            ? frame.resource.member
            : on === 'collection'
              ? frame.resource.path
              : frame.resource.nested
          : frame.prefix;
        const methods =
          keyword === 'match'
            ? (words(option(parts, 'via')) ?? ['all']).map((v) =>
                v === 'all' ? 'ALL' : v.toUpperCase(),
              )
            : [keyword.toUpperCase()];
        for (const method of methods) emit(method, joinRoute(base, path), statement);
        continue;
      }
      if (keyword === 'root') {
        emit('GET', frame.resource?.path ?? (frame.prefix || '/'), statement);
        continue;
      }
      if (keyword === 'mount') {
        const at = /=>\s*(['"][^'"]*['"])/.exec(match[2] ?? '')?.[1] ?? option(parts, 'at');
        const path = word(at);
        if (path !== undefined) emit('ALL', joinRoute(frame.prefix, path), statement);
        continue;
      }
      if (keyword === 'namespace') {
        const name = word(parts[0]) ?? '';
        push({
          prefix: joinRoute(
            frame.resource?.nested ?? frame.prefix,
            word(option(parts, 'path')) ?? name,
          ),
        });
        continue;
      }
      if (keyword === 'scope') {
        const path = word(parts[0]) ?? word(option(parts, 'path')) ?? '';
        push({ prefix: joinRoute(frame.resource?.nested ?? frame.prefix, path) });
        continue;
      }
      if (keyword === 'member' || keyword === 'collection') {
        push({ ...frame, on: keyword });
        continue;
      }
      if (keyword === 'resources' || keyword === 'resource') {
        const plural = keyword === 'resources';
        const names = parts
          .map(word)
          .filter((w, i): w is string => !!w && !/:\s|=>/.test(parts[i] ?? ''));
        const only = words(option(parts, 'only'));
        const except = words(option(parts, 'except')) ?? [];
        const param = word(option(parts, 'param')) ?? 'id';
        const base = frame.resource?.nested ?? frame.prefix;
        for (const name of names) {
          const path = joinRoute(base, word(option(parts, 'path')) ?? name);
          for (const [action, method, suffix] of plural ? PLURAL : SINGULAR) {
            if (only && !only.includes(action)) continue;
            if (except.includes(action)) continue;
            if (apiOnly && (action === 'new' || action === 'edit')) continue;
            emit(method, path + suffix.replace(':id', `:${param}`), statement);
          }
          const resource = plural
            ? { path, member: `${path}/:${param}`, nested: `${path}/:${singular(name)}_${param}` }
            : { path, member: path, nested: path };
          for (const concern of words(option(parts, 'concerns')) ?? []) {
            run(concerns.get(concern) ?? [], [...stack, { prefix: resource.nested, resource }]);
          }
          if (names.length === 1) push({ prefix: resource.nested, resource });
        }
        if (names.length !== 1 && opens) stack.push(frame);
        continue;
      }
      // constraints, defaults, controller, with_options, devise_scope…: blocks that add no path.
      if (opens) stack.push(frame);
    }
  };
  run(statementsOf(file, text), []);
  return found;
}

const ROUTES = /^(.*?)(?:^|\/)config\/routes\.rb$/;
const DRAWN = /^(.*?)(?:^|\/)config\/routes\/([\w-]+)\.rb$/;
const APPLICATION = /^(.*?)(?:^|\/)config\/application\.rb$/;

/** Finds Rails routes from each app's `config/routes.rb`, and the files it draws. */
export class RailsRoutesDetector implements Detector {
  readonly #routes: { app: string; path: string; text: string }[] = [];
  readonly #drawn = new Map<string, Map<string, string>>();
  readonly #apiOnly = new Set<string>();

  wants(path: string, _language: Language | undefined): boolean {
    return !isTestPath(path) && (ROUTES.test(path) || DRAWN.test(path) || APPLICATION.test(path));
  }

  file({ path, text }: ScannedFile): void {
    const routes = ROUTES.exec(path);
    if (routes) {
      this.#routes.push({ app: routes[1] ?? '', path, text });
      return;
    }
    const drawn = DRAWN.exec(path);
    if (drawn) {
      const files = this.#drawn.get(drawn[1] ?? '') ?? new Map<string, string>();
      files.set(drawn[2] ?? '', text);
      this.#drawn.set(drawn[1] ?? '', files);
      return;
    }
    const application = APPLICATION.exec(path);
    if (application && /^[ \t]*config\.api_only[ \t]*=[ \t]*true\b/m.test(text))
      this.#apiOnly.add(application[1] ?? '');
  }

  routes(): ScanRoute[] {
    const found = this.#routes.flatMap(({ app, path, text }) =>
      railsRoutes(path, text, this.#drawn.get(app) ?? new Map(), this.#apiOnly.has(app)),
    );
    return found.sort(
      (a, b) =>
        a.canonical.localeCompare(b.canonical) ||
        a.method.localeCompare(b.method) ||
        a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
    );
  }
}
