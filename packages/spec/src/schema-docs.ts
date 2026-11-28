/**
 * Renders the manifest JSON Schema as a Markdown reference. Pure: the
 * generator script writes the result to docs/manifest.md.
 */

type Json = Record<string, unknown>;

/** The order sections appear in; anything else follows alphabetically. */
const ORDER = [
  'Manifest',
  'Group',
  'Node',
  'HealthCheck',
  'Endpoint',
  'EndpointResponse',
  'Edge',
  'Environment',
  'AuthProfile',
  'BearerAuth',
  'ApiKeyAuth',
  'BasicAuth',
  'CookieAuth',
  'OAuth2Auth',
  'LoginAuth',
  'LoginStep',
  'Flow',
  'FlowStep',
  'CallStep',
  'HopStep',
  'WaitStep',
  'Test',
  'HealthTest',
  'SmokeTest',
  'ContractTest',
  'LatencyTest',
  'FlowTest',
  'LoadTest',
  'LoadProfile',
  'Issue',
  'Expect',
  'Until',
  'Matcher',
  'MatcherOps',
  'Budget',
  'Limits',
];

const SKIP = new Set(['ManifestFragment']);

function anchor(name: string): string {
  return name.toLowerCase();
}

function refName(ref: string): string {
  return ref.replace('#/$defs/', '');
}

/** A short, readable type for a schema: "text", "list of Id", "map of Node by Id". */
export function describeType(schema: Json | undefined, defs: Json): string {
  if (!schema) return 'any';
  if (typeof schema.$ref === 'string') {
    const name = refName(schema.$ref);
    return `[${name}](#${anchor(name)})`;
  }
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.map((v) => `\`${String(v)}\``);
    return values.length > 6
      ? `one of ${values.slice(0, 6).join(', ')}, …`
      : `one of ${values.join(', ')}`;
  }
  if ('const' in schema) return `\`${String(schema.const)}\``;
  const variants = (schema.anyOf ?? schema.oneOf) as Json[] | undefined;
  if (Array.isArray(variants)) return variants.map((v) => describeType(v, defs)).join(' or ');
  switch (schema.type) {
    case 'string':
      return schema.pattern ? 'text (pattern)' : 'text';
    case 'number':
      return 'number';
    case 'integer':
      return 'whole number';
    case 'boolean':
      return 'true or false';
    case 'null':
      return 'null';
    case 'array':
      return `list of ${describeType(schema.items as Json, defs)}`;
    case 'object': {
      if (schema.properties) return 'object';
      const values = schema.additionalProperties as Json | boolean | undefined;
      const keys = schema.propertyNames as Json | undefined;
      const by = keys?.$ref ? ` by ${refName(String(keys.$ref))}` : '';
      if (values && typeof values === 'object') return `map of ${describeType(values, defs)}${by}`;
      return 'object';
    }
    default:
      return 'any';
  }
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

/** Renders the whole reference. */
export function renderSchemaDocs(schema: Json): string {
  const defs = (schema.$defs ?? {}) as Record<string, Json>;
  const names = Object.keys(defs).filter((n) => !SKIP.has(n));
  const ordered = [
    ...ORDER.filter((n) => names.includes(n)),
    ...names.filter((n) => !ORDER.includes(n)).sort(),
  ];
  const out: string[] = [
    '# Manifest reference',
    '',
    '<!-- Generated from the schema by `pnpm gen`. Do not edit by hand. -->',
    '',
    'Every section and field of `systemscope.yaml`. For a guided introduction, start with the [example](../examples/demo-shop/systemscope.yaml); for problems reported by `systemscope validate`, see the [diagnostics reference](diagnostics.md).',
    '',
    '## Contents',
    '',
    ordered.map((n) => `[${n}](#${anchor(n)})`).join(' · '),
    '',
  ];
  for (const name of ordered) {
    const def = defs[name] as Json;
    out.push(`## ${name}`, '');
    if (typeof def.description === 'string') out.push(def.description, '');
    const properties = def.properties as Record<string, Json> | undefined;
    if (properties) {
      const required = new Set((def.required as string[] | undefined) ?? []);
      out.push('| field | type | required | description |', '|---|---|---|---|');
      for (const [field, prop] of Object.entries(properties)) {
        const description = typeof prop.description === 'string' ? prop.description : '';
        out.push(
          `| \`${field}\` | ${cell(describeType(prop, defs))} | ${required.has(field) ? 'yes' : ''} | ${cell(description)} |`,
        );
      }
      out.push('');
    } else {
      out.push(`Type: ${describeType(def, defs)}`, '');
    }
    if (Array.isArray(def.examples) && def.examples.length) {
      out.push(`Examples: ${def.examples.map((e) => `\`${JSON.stringify(e)}\``).join(', ')}`, '');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}
