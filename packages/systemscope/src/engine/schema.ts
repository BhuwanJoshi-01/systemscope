import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { type OutputUnit, type Schema, type SchemaDraft, Validator } from '@cfworker/json-schema';
import {
  type Expect,
  isRiskyPattern,
  JsonPointerError,
  parseJsonPointer,
  resolveJsonPointer,
} from '@systemscope/spec';
import { parse } from 'yaml';
import { isInside } from '../secrets/resolve.ts';

/** A schema as the manifest writes it: inline, "endpoint", or "openapi:<file>#/<pointer>". */
export type SchemaRef = NonNullable<Expect['schema']>;

/** The largest schema file read. OpenAPI documents can be big, but not this big. */
export const MAX_SCHEMA_FILE_BYTES = 10 * 1024 * 1024;
/** At most this many files are read for one schema, following `$ref`s between them. */
export const MAX_SCHEMA_FILES = 50;
/** Problems listed for one body; the rest are counted. */
export const MAX_SCHEMA_PROBLEMS = 5;

/** Where schema files live as far as `$ref`s are concerned; it never leaves this machine. */
const BASE = 'https://systemscope.invalid/';
const BASE_ORIGIN = new URL(BASE).origin;
const INLINE = 'manifest';

export class SchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaError';
  }
}

export interface SchemaContext {
  /** Files outside this folder are never read. */
  projectRoot: string;
  /** `openapi:` paths are relative to this folder, the manifest's. */
  manifestDir: string;
  /** Defaults to MAX_SCHEMA_FILE_BYTES. */
  maxFileBytes?: number;
}

/** Checks a parsed JSON body (`undefined` when the answer was not JSON); lists what is wrong. */
export type BodyCheck = (body: unknown) => string[];

interface SchemaDocument {
  /** Relative to the project, with forward slashes. */
  path: string;
  uri: string;
  document: unknown;
}

/**
 * Loads JSON Schemas for contract checks: written inline in the manifest, or taken from an
 * OpenAPI or JSON Schema file in the project with `openapi:<file>#/<pointer>`. Files are read
 * only from inside the project, `$ref`s between them are followed the same way, and remote
 * `$ref`s are never fetched. Schemas are interpreted, never turned into code, and regular
 * expressions that could hang are refused before anything is checked.
 */
export class SchemaChecker {
  readonly #ctx: SchemaContext;
  readonly #documents = new Map<string, Promise<SchemaDocument>>();
  #root: Promise<string> | undefined;

  constructor(ctx: SchemaContext) {
    this.#ctx = ctx;
  }

  /**
   * A check for bodies against the schema `ref` names. `endpointSchema` is what `"endpoint"`
   * stands for: the endpoint's declared response schema. Throws SchemaError, saying why, when
   * the schema cannot be used.
   */
  async compile(ref: SchemaRef, endpointSchema?: SchemaRef): Promise<BodyCheck> {
    if (ref === 'endpoint') {
      if (endpointSchema === undefined || endpointSchema === 'endpoint') {
        throw new SchemaError('The endpoint declares no response schema.');
      }
      return this.compile(endpointSchema);
    }
    if (typeof ref !== 'string') {
      const schema = structuredClone(ref) as Schema;
      allowNull(schema);
      refuseRiskyPatterns(schema, 'The inline schema');
      schema.$id ??= `${BASE}${INLINE}`;
      return build(() => new Validator(schema, draftOf(schema), false));
    }
    if (!ref.startsWith('openapi:')) {
      throw new SchemaError(
        `A schema is written inline, as "endpoint", or as "openapi:<file>#/<pointer>", not "${ref}".`,
      );
    }
    const written = ref.slice('openapi:'.length);
    const hash = written.indexOf('#');
    const file = hash === -1 ? written : written.slice(0, hash);
    const pointer = hash === -1 ? '' : written.slice(hash + 1);
    if (!file) throw new SchemaError(`"${ref}" names no file.`);

    const absolute = resolve(this.#ctx.manifestDir, file);
    if (!isInside(this.#ctx.projectRoot, absolute) || absolute === this.#ctx.projectRoot) {
      throw new SchemaError(`${file} is outside the project, so it is not read.`);
    }
    const documents = await this.#tree(
      relative(this.#ctx.projectRoot, absolute).split(sep).join('/'),
    );
    const main = documents[0] as SchemaDocument;
    let tokens: string[];
    try {
      tokens = parseJsonPointer(pointer);
    } catch (error) {
      if (!(error instanceof JsonPointerError)) throw error;
      throw new SchemaError(
        `"#${pointer}" is not a JSON pointer such as #/components/schemas/Product.`,
      );
    }
    if (!resolveJsonPointer(main.document, pointer).found) {
      throw new SchemaError(`${main.path} has nothing at #${pointer}.`);
    }
    const fragment = tokens
      .map((token) => `/${encodeURI(token.replaceAll('~', '~0').replaceAll('/', '~1'))}`)
      .join('');
    return build(() => {
      const validator = new Validator(
        { $ref: `${main.uri}#${fragment}` },
        draftOf(main.document),
        false,
      );
      for (const doc of documents) validator.addSchema(doc.document as Schema, doc.uri);
      return validator;
    });
  }

  /** A file and every project file its `$ref`s lead to, the file itself first. */
  async #tree(path: string): Promise<SchemaDocument[]> {
    const loaded = new Map<string, SchemaDocument>();
    const queue = [path];
    while (queue.length > 0) {
      const next = queue.shift() as string;
      if (loaded.has(next)) continue;
      if (loaded.size === MAX_SCHEMA_FILES) {
        throw new SchemaError(`The schema leads to more than ${MAX_SCHEMA_FILES} files.`);
      }
      const doc = await this.#document(next);
      loaded.set(next, doc);
      walk(doc.document, (node) => {
        if (typeof node.$ref !== 'string' || node.$ref.startsWith('#')) return;
        const target = projectPathOf(node.$ref, doc.uri);
        if (target !== undefined && !loaded.has(target)) queue.push(target);
      });
    }
    return [...loaded.values()];
  }

  #document(path: string): Promise<SchemaDocument> {
    let cached = this.#documents.get(path);
    if (!cached) {
      cached = this.#read(path);
      this.#documents.set(path, cached);
    }
    return cached;
  }

  async #read(path: string): Promise<SchemaDocument> {
    this.#root ??= realpath(this.#ctx.projectRoot).catch(() => this.#ctx.projectRoot);
    const root = await this.#root;
    let real: string;
    try {
      real = await realpath(resolve(this.#ctx.projectRoot, path));
    } catch {
      throw new SchemaError(`${path} does not exist.`);
    }
    if (!isInside(root, real)) {
      throw new SchemaError(`${path} leads outside the project, so it is not read.`);
    }
    // O_NOFOLLOW refuses the file if it was swapped for a symlink after the check above.
    const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => {
      throw new SchemaError(`${path} could not be opened.`);
    });
    let text: string;
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) throw new SchemaError(`${path} is not a file.`);
      const limit = this.#ctx.maxFileBytes ?? MAX_SCHEMA_FILE_BYTES;
      if (stats.size > limit) {
        throw new SchemaError(`${path} is larger than ${formatBytes(limit)}, so it is not read.`);
      }
      text = await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
    let document: unknown;
    try {
      // YAML is a superset of JSON, so this reads both.
      document = parse(text);
    } catch (error) {
      const reason = (error as Error).message.split('\n')[0];
      throw new SchemaError(`${path} is not valid YAML or JSON: ${reason}`);
    }
    if (document === null || typeof document !== 'object' || Array.isArray(document)) {
      throw new SchemaError(`${path} does not hold a schema or an OpenAPI document.`);
    }
    allowNull(document);
    refuseRiskyPatterns(document, path);
    return { path, uri: `${BASE}${encodeURI(path)}`, document };
  }
}

/** Builds the validator, turning what it throws (such as a malformed schema) into a reason. */
function build(make: () => Validator): BodyCheck {
  let validator: Validator;
  try {
    validator = make();
  } catch (error) {
    throw new SchemaError(`The schema could not be read: ${explain(error)}`);
  }
  return (body) => {
    if (body === undefined) return ['the answer is not JSON'];
    try {
      const result = validator.validate(body);
      return result.valid ? [] : describe(result.errors);
    } catch (error) {
      return [explain(error)];
    }
  };
}

/** The project path a `$ref` leads to, or undefined for remote and unreadable ones. */
function projectPathOf(ref: string, base: string): string | undefined {
  let url: URL;
  try {
    url = new URL(ref, base);
  } catch {
    return undefined;
  }
  if (url.origin !== BASE_ORIGIN) return undefined;
  try {
    return decodeURIComponent(url.pathname.slice(1));
  } catch {
    return undefined;
  }
}

function explain(error: unknown): string {
  if (error instanceof RangeError) return 'the schema is nested too deeply to check';
  const message = error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error);
  const unresolved = /^Unresolved \$ref "([^"]*)"\.(?:\s+Absolute URI "([^"]*)"\.)?/.exec(message);
  if (unresolved) {
    const uri = unresolved[2] ?? unresolved[1] ?? '';
    if (!uri.startsWith(BASE)) {
      return `the schema refers to ${unresolved[1]}, which is not read: only files in this project are`;
    }
    const [path = '', fragment = ''] = uri.slice(BASE.length).split('#');
    const where = path === INLINE ? `#${fragment}` : `${decodeURI(path)}#${decodeURI(fragment)}`;
    return `the schema refers to ${where}, which does not exist`;
  }
  return message.replace(/\.$/, '');
}

/** Keywords whose own message only says that something inside them failed. */
const CONTAINERS = new Set([
  '$ref',
  '$recursiveRef',
  'properties',
  'patternProperties',
  'items',
  'prefixItems',
  'additionalItems',
  'contains',
  'allOf',
  'if',
  'then',
  'else',
  'dependentSchemas',
  'propertyNames',
  'false',
]);

/** Plain words for the validator's findings: the most specific ones, without repeats. */
function describe(errors: readonly OutputUnit[]): string[] {
  // A failed anyOf or oneOf says so once; what each choice disliked would only confuse.
  const choices = errors
    .filter((e) => e.keyword === 'anyOf' || e.keyword === 'oneOf')
    .map((e) => `${e.keywordLocation}/`);
  const forbidden = new Set(
    errors.filter((e) => e.keyword === 'false').map((e) => e.instanceLocation),
  );
  const messages: string[] = [];
  for (const unit of errors) {
    if (choices.some((prefix) => unit.keywordLocation.startsWith(prefix))) continue;
    const where = locate(unit.instanceLocation);
    if (unit.keyword === 'additionalProperties' || unit.keyword === 'unevaluatedProperties') {
      const name = /Property "(.*)" does not match/.exec(unit.error)?.[1];
      const child = `${unit.instanceLocation}/${encodeURI((name ?? '').replaceAll('~', '~0').replaceAll('/', '~1'))}`;
      if (name !== undefined && forbidden.has(child)) {
        messages.push(`${where} has "${name}", which is not allowed`);
      }
      continue;
    }
    if (CONTAINERS.has(unit.keyword)) continue;
    messages.push(phrase(unit, where));
  }
  const unique = [...new Set(messages)];
  if (unique.length <= MAX_SCHEMA_PROBLEMS) return unique;
  return [
    ...unique.slice(0, MAX_SCHEMA_PROBLEMS),
    `and ${unique.length - MAX_SCHEMA_PROBLEMS} more`,
  ];
}

function phrase(unit: OutputUnit, where: string): string {
  const { keyword, error } = unit;
  if (keyword === 'required') {
    const name = /required property "(.*)"/.exec(error)?.[1];
    if (name !== undefined) return `${where} is missing "${name}"`;
  }
  if (keyword === 'type') {
    const found = /Instance type "([^"]*)" is invalid\. Expected (.*)\.$/.exec(error);
    if (found) {
      const expected = (found[2] ?? '').replaceAll('"', '').split(/,\s*/).join(' or ');
      return `${where} should be ${expected}, got ${found[1]}`;
    }
  }
  if (keyword === 'anyOf') return `${where} matches none of the allowed shapes`;
  if (keyword === 'oneOf') {
    const count = /\((\d+) matches\)/.exec(error)?.[1];
    return count === undefined || count === '0'
      ? `${where} matches none of the allowed shapes`
      : `${where} matches ${count} of the allowed shapes; it should match exactly one`;
  }
  if (keyword === 'enum') {
    const options = /does not match any of (.*)\.$/.exec(error)?.[1];
    if (options !== undefined) return `${where} should be one of ${options}`;
  }
  if (keyword === 'const') {
    const value = /does not match (.*)\.$/.exec(error)?.[1];
    if (value !== undefined) return `${where} should be ${value}`;
  }
  const text = error.replace(/\.$/, '');
  return `${where}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** `#/items/0/id` as `$.items[0].id`; the whole body as "the body". */
function locate(instanceLocation: string): string {
  const tokens = instanceLocation.replace(/^#/, '').split('/').slice(1);
  if (tokens.length === 0) return 'the body';
  let path = '$';
  for (const raw of tokens) {
    let token: string;
    try {
      token = decodeURI(raw);
    } catch {
      token = raw;
    }
    token = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (/^(0|[1-9]\d*)$/.test(token)) path += `[${token}]`;
    else if (/^[A-Za-z_$][\w$]*$/.test(token)) path += `.${token}`;
    else path += `['${token.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}']`;
  }
  return path;
}

/** OpenAPI 3.0 writes `nullable: true` where JSON Schema lists "null" among the types. */
function allowNull(document: unknown): void {
  walk(document, (node) => {
    if (node.nullable === true && typeof node.type === 'string') node.type = [node.type, 'null'];
  });
}

/** Refuses regular expressions that could hang the check, or that are not valid at all. */
function refuseRiskyPatterns(document: unknown, where: string): void {
  walk(document, (node, at) => {
    const patterns = [
      ...(typeof node.pattern === 'string' ? [node.pattern] : []),
      ...(node.patternProperties !== null && typeof node.patternProperties === 'object'
        ? Object.keys(node.patternProperties)
        : []),
    ];
    const place = at ? `${where} at #${at}` : where;
    for (const pattern of patterns) {
      if (isRiskyPattern(pattern)) {
        throw new SchemaError(
          `${place} has the pattern "${pattern}", which repeats a repetition and can hang; simplify it.`,
        );
      }
      try {
        new RegExp(pattern, 'u');
      } catch {
        throw new SchemaError(
          `${place} has the pattern "${pattern}", which is not a valid regular expression.`,
        );
      }
    }
  });
}

/**
 * Visits every object in a document once, with its JSON pointer. YAML aliases can make the
 * same object appear twice, or inside itself, so each is visited only the first time.
 */
function walk(root: unknown, visit: (node: Record<string, unknown>, at: string) => void): void {
  const seen = new Set<object>();
  const stack: [unknown, string][] = [[root, '']];
  while (stack.length > 0) {
    const [node, at] = stack.pop() as [unknown, string];
    if (node === null || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        stack.push([item, `${at}/${i}`]);
      });
      continue;
    }
    const record = node as Record<string, unknown>;
    visit(record, at);
    for (const [key, value] of Object.entries(record)) {
      stack.push([value, `${at}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`]);
    }
  }
}

/** The draft a document is written for: from its OpenAPI version or `$schema`. */
function draftOf(document: unknown): SchemaDraft {
  const doc = document as { openapi?: unknown; swagger?: unknown; $schema?: unknown };
  if (typeof doc.openapi === 'string') return doc.openapi.startsWith('3.0') ? '4' : '2020-12';
  if (doc.swagger !== undefined) return '4';
  const declared = typeof doc.$schema === 'string' ? doc.$schema : '';
  if (declared.includes('draft-04')) return '4';
  if (declared.includes('draft-06') || declared.includes('draft-07')) return '7';
  if (declared.includes('2019-09')) return '2019-09';
  return '2020-12';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  return bytes < 1024 * 1024
    ? `${Math.round(bytes / 1024)} KB`
    : `${Math.round(bytes / 1024 / 1024)} MB`;
}
