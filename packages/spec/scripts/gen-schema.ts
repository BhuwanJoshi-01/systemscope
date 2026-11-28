/**
 * Writes the JSON Schema files in /schema from the zod schemas.
 * Run with `pnpm gen`. CI fails when the committed files are out of date.
 */
import { writeFileSync } from 'node:fs';
import { fragmentJsonSchema, manifestJsonSchema } from '../src/json-schema.ts';
import { renderSchemaDocs } from '../src/schema-docs.ts';

const root = new URL('../../../schema/', import.meta.url);
const files: [string, Record<string, unknown>][] = [
  ['systemscope.schema.json', manifestJsonSchema()],
  ['systemscope.fragment.schema.json', fragmentJsonSchema()],
];
for (const [name, schema] of files) {
  writeFileSync(new URL(name, root), `${JSON.stringify(schema, null, 2)}\n`);
  console.log(`wrote schema/${name}`);
}

writeFileSync(
  new URL('../../../docs/manifest.md', import.meta.url),
  renderSchemaDocs(manifestJsonSchema()),
);
console.log('wrote docs/manifest.md');
