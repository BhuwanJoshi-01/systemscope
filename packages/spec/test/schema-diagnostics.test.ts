import { describe, expect, it } from 'vitest';
import { FlowStep, Manifest, Test } from '../src/index.ts';
import { parseWithDiagnostics, suggestKey } from '../src/schema-diagnostics.ts';

const base = { version: 1, name: 'shop', nodes: { api: { kind: 'service' } } };

function first(input: unknown, schema: Parameters<typeof parseWithDiagnostics>[0] = Manifest) {
  const { diagnostics } = parseWithDiagnostics(schema, input);
  expect(diagnostics.length).toBeGreaterThan(0);
  return diagnostics[0];
}

describe('suggestKey', () => {
  it.each([
    ['lable', 'label'],
    ['enviroments', 'environments'],
    ['endpionts', 'endpoints'],
    ['Nodes', 'nodes'],
  ])('%s -> %s', (typo, expected) => {
    expect(suggestKey(typo)).toBe(expected);
  });
  it('gives nothing for unrelated words', () => {
    expect(suggestKey('banana')).toBeUndefined();
  });
});

describe('parseWithDiagnostics', () => {
  it('returns data and no diagnostics for a valid manifest', () => {
    const result = parseWithDiagnostics(Manifest, base);
    expect(result.diagnostics).toEqual([]);
    expect(result.data?.name).toBe('shop');
  });

  it('reports unknown keys with a suggestion', () => {
    expect(first({ ...base, enviroments: {} })).toMatchObject({
      code: 'SS101',
      path: ['enviroments'],
      message: 'Unknown key "enviroments".',
      hint: 'Did you mean "environments"?',
    });
  });

  it('explains the comma trap for keys with no value', () => {
    const d = first({
      ...base,
      nodes: {
        api: {
          kind: 'service',
          uses: [{ to: 'db', protocol: 'sql', label: 'orders', users: null }],
        },
        db: { kind: 'database' },
      },
    });
    expect(d).toMatchObject({ code: 'SS101', path: ['nodes', 'api', 'uses', 0, 'users'] });
    expect(d?.hint).toContain('commas split { … } maps');
    expect(d?.hint).toContain('Otherwise, did you mean "uses"?');
  });

  it('reports missing keys', () => {
    expect(first({ version: 1, nodes: {} })).toMatchObject({
      code: 'SS103',
      path: ['name'],
      message: '"name" is required.',
    });
  });

  it('reports wrong types in plain words', () => {
    const d = first({ ...base, nodes: { api: { kind: 'service', tech: 'typescript' } } });
    expect(d).toMatchObject({ code: 'SS104', path: ['nodes', 'api', 'tech'] });
    expect(d?.message).toBe('Expected a list, got the text "typescript".');
  });

  it('lists the allowed values for enums', () => {
    const d = first({ ...base, nodes: { api: { kind: 'microservice' } } });
    expect(d?.code).toBe('SS102');
    expect(d?.message).toContain('"microservice" is not allowed here. Use one of: "frontend"');
  });

  it('explains regex rules in plain words', () => {
    const d = first({ ...base, nodes: { api: { kind: 'service', group: 'Core Services' } } });
    expect(d?.message).toBe(
      '"Core Services" is not valid: it must be a short id: lowercase letters, digits, "-" and "_", starting with a letter.',
    );
  });

  it('explains bad record keys', () => {
    const d = first({ ...base, nodes: { 'My API': { kind: 'service' } } });
    expect(d).toMatchObject({ code: 'SS102', path: ['nodes', 'My API'] });
    expect(d?.hint).toContain('short id');
  });

  it('names the allowed discriminator values', () => {
    const d = first({ type: 'unit' }, Test);
    expect(d?.message).toBe(
      '"unit" is not a known type. Use one of: "health", "smoke", "contract", "latency", "flow", "load".',
    );
  });

  it('picks the closest union branch', () => {
    const d = first({ call: 'api.orders.get', hop: 'api -> db' }, FlowStep);
    expect(d?.code).toBe('SS101');
  });

  it('reports refinements and empty values', () => {
    expect(first({ ...base, name: '' })?.message).toBe('Cannot be empty.');
    const d = first({
      ...base,
      nodes: { api: { kind: 'service', endpoints: { x: { method: 'GET' } } } },
    });
    expect(d?.message).toContain('An endpoint needs "method" and "path"');
  });
});
