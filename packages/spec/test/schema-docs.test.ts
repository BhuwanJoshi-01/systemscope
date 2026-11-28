import { describe, expect, it } from 'vitest';
import { manifestJsonSchema } from '../src/json-schema.ts';
import { describeType, renderSchemaDocs } from '../src/schema-docs.ts';

describe('describeType', () => {
  const defs = {};
  it.each([
    [{ type: 'string' }, 'text'],
    [{ type: 'integer' }, 'whole number'],
    [{ type: 'array', items: { type: 'string' } }, 'list of text'],
    [{ $ref: '#/$defs/Node' }, '[Node](#node)'],
    [{ enum: ['a', 'b'] }, 'one of `a`, `b`'],
    [{ anyOf: [{ type: 'number' }, { type: 'string' }] }, 'number or text'],
    [
      {
        type: 'object',
        propertyNames: { $ref: '#/$defs/Id' },
        additionalProperties: { $ref: '#/$defs/Node' },
      },
      'map of [Node](#node) by Id',
    ],
  ])('%j -> %s', (schema, text) => {
    expect(describeType(schema, defs)).toBe(text);
  });
});

describe('renderSchemaDocs', () => {
  const doc = renderSchemaDocs(manifestJsonSchema());

  it('starts with the manifest and lists its required fields', () => {
    expect(doc.startsWith('# Manifest reference')).toBe(true);
    expect(doc).toContain('| `nodes` | map of [Node](#node) by Id | yes |');
  });

  it('documents nodes, endpoints, tests and primitives', () => {
    for (const heading of ['## Node', '## Endpoint', '## LoadTest', '## Duration', '## Budget']) {
      expect(doc).toContain(heading);
    }
  });

  it('skips the fragment schema', () => {
    expect(doc).not.toContain('## ManifestFragment');
  });
});
