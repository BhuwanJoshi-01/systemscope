import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SchemaChecker } from '../src/engine/schema.ts';

let dir = '';
let outside = '';

const OPENAPI = `openapi: 3.1.0
info: { title: Shop, version: "1" }
components:
  schemas:
    Item:
      type: object
      required: [id, name]
      properties:
        id: { type: integer }
        name: { type: string }
        price: { $ref: "../shared/common.yaml#/Price" }
      additionalProperties: false
    List:
      type: object
      required: [items]
      properties:
        items: { type: array, items: { $ref: "#/components/schemas/Item" } }
        next: { anyOf: [{ type: string }, { type: "null" }] }
    Tagged: { $ref: "./schemas/tag.json" }
    Remote: { $ref: "https://example.com/schemas/x.json" }
    Broken: { $ref: "#/components/schemas/Missing" }
paths:
  /products:
    get:
      responses:
        "200":
          content:
            application/json:
              schema: { $ref: "#/components/schemas/List" }
`;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ss-schema-'));
  outside = await mkdtemp(join(tmpdir(), 'ss-schema-outside-'));
  await mkdir(join(dir, 'api', 'schemas'), { recursive: true });
  await mkdir(join(dir, 'shared'));
  await writeFile(join(dir, 'api', 'openapi.yaml'), OPENAPI);
  await writeFile(join(dir, 'shared', 'common.yaml'), 'Price: { type: number, minimum: 0 }\n');
  await writeFile(
    join(dir, 'api', 'schemas', 'tag.json'),
    JSON.stringify({ type: 'object', required: ['tag'], properties: { tag: { type: 'string' } } }),
  );
  await writeFile(
    join(dir, 'api', 'legacy.yaml'),
    'openapi: 3.0.3\ncomponents:\n  schemas:\n    Maybe: { type: object, properties: { note: { type: string, nullable: true } } }\n',
  );
  await writeFile(
    join(dir, 'api', 'risky.yaml'),
    'openapi: 3.1.0\ncomponents:\n  schemas:\n    Code: { type: string, pattern: "(a+)+$" }\n',
  );
  await writeFile(
    join(dir, 'api', 'badregex.yaml'),
    'openapi: 3.1.0\ncomponents:\n  schemas:\n    Code: { type: string, pattern: "([a-z" }\n',
  );
  await writeFile(join(dir, 'api', 'notyaml.yaml'), 'key: [unclosed\n');
  await writeFile(
    join(dir, 'api', 'cycle.yaml'),
    'components:\n  schemas:\n    Loop: &loop\n      type: object\n      properties:\n        self: *loop\n',
  );
  await writeFile(join(outside, 'secret.yaml'), 'Secret: { type: string }\n');
  await symlink(join(outside, 'secret.yaml'), join(dir, 'api', 'escape.yaml'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const checker = (maxFileBytes?: number) =>
  new SchemaChecker({
    projectRoot: dir,
    manifestDir: dir,
    ...(maxFileBytes ? { maxFileBytes } : {}),
  });

describe('inline schemas', () => {
  it('checks bodies and says what is wrong in plain words', async () => {
    const check = await checker().compile({
      type: 'object',
      required: ['items'],
      properties: { items: { type: 'array' }, 'content-type': { type: 'string' } },
    });
    expect(check({ items: [] })).toEqual([]);
    expect(check({ items: 'x' })).toEqual(['$.items should be array, got string']);
    expect(check({})).toEqual(['the body is missing "items"']);
    expect(check({ items: [], 'content-type': 1 })).toEqual([
      "$['content-type'] should be string, got number",
    ]);
    expect(check('x')).toEqual(['the body should be object, got string']);
    expect(check(undefined)).toEqual(['the answer is not JSON']);
  });

  it('lists at most five problems and counts the rest', async () => {
    const check = await checker().compile({ type: 'array', items: { type: 'integer' } });
    const problems = check(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(problems).toHaveLength(6);
    expect(problems[0]).toBe('$[0] should be integer, got string');
    expect(problems[5]).toBe('and 3 more');
  });

  it('stands in for the endpoint schema with "endpoint"', async () => {
    const check = await checker().compile('endpoint', { type: 'integer' });
    expect(check(1)).toEqual([]);
    await expect(checker().compile('endpoint')).rejects.toThrow(
      'The endpoint declares no response schema.',
    );
  });

  it('refuses patterns that could hang', async () => {
    await expect(
      checker().compile({
        type: 'object',
        properties: { code: { type: 'string', pattern: '(a+)+' } },
      }),
    ).rejects.toThrow(
      'The inline schema at #/properties/code has the pattern "(a+)+", which repeats a repetition and can hang; simplify it.',
    );
  });
});

describe('OpenAPI files', () => {
  it('checks against a component, following $refs inside the file', async () => {
    const check = await checker().compile('openapi:api/openapi.yaml#/components/schemas/List');
    expect(check({ items: [{ id: 1, name: 'Lamp', price: 12.5 }], next: null })).toEqual([]);
    expect(check({ items: [{ id: 'x', name: 'a', extra: 1 }, { name: 2 }], next: 5 })).toEqual([
      '$.items[0].id should be integer, got string',
      '$.items[0] has "extra", which is not allowed',
      '$.items[1] is missing "id"',
      '$.items[1].name should be string, got number',
      '$.next matches none of the allowed shapes',
    ]);
  });

  it('follows pointers with escaped characters', async () => {
    const check = await checker().compile(
      'openapi:api/openapi.yaml#/paths/~1products/get/responses/200/content/application~1json/schema',
    );
    expect(check({ items: [] })).toEqual([]);
    expect(check({ items: 1 })).toEqual(['$.items should be array, got number']);
  });

  it('follows $refs into other files of the project', async () => {
    const list = await checker().compile('openapi:api/openapi.yaml#/components/schemas/List');
    expect(list({ items: [{ id: 1, name: 'Lamp', price: -1 }] })).toEqual([
      expect.stringMatching(/^\$\.items\[0\]\.price: /),
    ]);
    const tagged = await checker().compile('openapi:api/openapi.yaml#/components/schemas/Tagged');
    expect(tagged({})).toEqual(['the body is missing "tag"']);
  });

  it('never fetches remote $refs, and explains broken ones', async () => {
    const remote = await checker().compile('openapi:api/openapi.yaml#/components/schemas/Remote');
    expect(remote({})).toEqual([
      'the schema refers to https://example.com/schemas/x.json, which is not read: only files in this project are',
    ]);
    const broken = await checker().compile('openapi:api/openapi.yaml#/components/schemas/Broken');
    expect(broken({})).toEqual([
      'the schema refers to api/openapi.yaml#/components/schemas/Missing, which does not exist',
    ]);
  });

  it('reads OpenAPI 3.0 nullable as allowing null', async () => {
    const check = await checker().compile('openapi:api/legacy.yaml#/components/schemas/Maybe');
    expect(check({ note: null })).toEqual([]);
    expect(check({ note: 3 })).toEqual(['$.note should be string or null, got number']);
  });
});

describe('schemas that cannot be used', () => {
  it.each([
    ['openapi:api/nope.yaml#/x', 'api/nope.yaml does not exist.'],
    [
      'openapi:api/openapi.yaml#/components/schemas/Nope',
      'api/openapi.yaml has nothing at #/components/schemas/Nope.',
    ],
    [
      'openapi:api/openapi.yaml#components',
      '"#components" is not a JSON pointer such as #/components/schemas/Product.',
    ],
    ['openapi:../outside.yaml', '../outside.yaml is outside the project, so it is not read.'],
    ['openapi:api/escape.yaml', 'api/escape.yaml leads outside the project, so it is not read.'],
    [
      'openapi:api/risky.yaml#/components/schemas/Code',
      'api/risky.yaml at #/components/schemas/Code has the pattern "(a+)+$", which repeats a repetition and can hang; simplify it.',
    ],
    [
      'openapi:api/badregex.yaml#/components/schemas/Code',
      'api/badregex.yaml at #/components/schemas/Code has the pattern "([a-z", which is not a valid regular expression.',
    ],
    [
      'schemas/x.json',
      'A schema is written inline, as "endpoint", or as "openapi:<file>#/<pointer>", not "schemas/x.json".',
    ],
    ['openapi:', '"openapi:" names no file.'],
  ])('%s', async (ref, message) => {
    await expect(checker().compile(ref)).rejects.toThrow(message);
  });

  it('says when a file is not YAML or JSON, or too large', async () => {
    await expect(checker().compile('openapi:api/notyaml.yaml')).rejects.toThrow(
      /^api\/notyaml\.yaml is not valid YAML or JSON: /,
    );
    await expect(checker(100).compile('openapi:api/openapi.yaml#/components')).rejects.toThrow(
      'api/openapi.yaml is larger than 100 bytes, so it is not read.',
    );
  });

  it('survives a schema that contains itself', async () => {
    await expect(
      checker().compile('openapi:api/cycle.yaml#/components/schemas/Loop'),
    ).rejects.toThrow('The schema could not be read: the schema is nested too deeply to check');
  });
});
