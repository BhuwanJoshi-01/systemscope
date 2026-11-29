import { describe, expect, it } from 'vitest';
import { fragmentJsonSchema, manifestJsonSchema, SCHEMA_URL } from '../src/json-schema.ts';

// biome-ignore lint/suspicious/noExplicitAny: walking a generated JSON Schema, any shape goes.
type Json = Record<string, any>;

describe('manifestJsonSchema', () => {
  const schema = manifestJsonSchema() as Json;
  const defs = schema.$defs as Json;

  it('is a draft 2020-12 schema with a stable id', () => {
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.$id).toBe(SCHEMA_URL);
    expect(schema.$ref).toBe('#/$defs/Manifest');
  });

  it('names the main building blocks so editors can show them', () => {
    for (const name of [
      'Manifest',
      'Node',
      'Endpoint',
      'Edge',
      'Environment',
      'AuthProfile',
      'Flow',
      'Test',
    ]) {
      expect(defs[name], name).toBeDefined();
    }
  });

  it('keeps the manifest strict and lists its required sections', () => {
    expect(defs.Manifest.additionalProperties).toBe(false);
    expect(defs.Manifest.required).toEqual(['version', 'name', 'nodes']);
    expect(defs.Node.additionalProperties).toBe(false);
  });

  it('carries the plain-language descriptions', () => {
    expect(defs.Duration.description).toMatch(/milliseconds/);
  });
});

describe('fragmentJsonSchema', () => {
  it('makes every section optional', () => {
    const defs = (fragmentJsonSchema() as Json).$defs as Json;
    expect(defs.ManifestFragment.required ?? []).toEqual([]);
  });
});
