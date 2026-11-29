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

const docs = renderSchemaDocs(manifestJsonSchema());
writeFileSync(new URL('../../../docs/manifest.md', import.meta.url), docs);
console.log('wrote docs/manifest.md');

// The same reference ships with the agent skill, which must work without this repository, so
// its links to other documents point at the repository on GitHub.
const REPOSITORY = 'https://github.com/BhuwanJoshi-01/systemscope/blob/main/';
const forSkill = docs.replace(/\]\((?![a-z]+:|#)([^)\s]+)\)/gi, (_link, target: string) => {
  const absolute = new URL(target, `${REPOSITORY}docs/`).href;
  return `](${absolute})`;
});
writeFileSync(
  new URL('../../../skills/systemscope/references/manifest.md', import.meta.url),
  forSkill,
);
console.log('wrote skills/systemscope/references/manifest.md');
